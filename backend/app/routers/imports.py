"""CSV imports: locations (PRD §4.10) and the agent roster (REQ-USR-07).

Upload → job with a row-by-row preview (Ready / Error) → commit imports Ready rows. Commits run as a
background task so large files (≤ 10,000 rows) never hold a request open; the client polls GET /imports/{id}.
Idempotent: re-uploading the same file returns the same job, and existing account+location pairs are skipped."""
from __future__ import annotations

import csv
import hashlib
import io
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, File, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import SessionLocal, get_db
from ..deps import Ctx, admin_only, audit, idempotency_key, remember, replay
from ..domain.rules import valid_email
from ..errors import bad_request, conflict, not_found
from ..models import Account, Credential, ImportJob, Location, PdaFormat, Region, Team, User
from ..services import goals as G

router = APIRouter(tags=["imports"])
MAX_ROWS = 10_000
ACCOUNT_TYPES = {"School District", "Union", "Business", "Other"}
LOC_HEADERS = ["Account Name", "Account Type", "Location Name", "Region"]
USER_HEADERS = ["Name", "Email", "Team", "Role"]


def _read_csv(raw: bytes) -> list[dict]:
    text = raw.decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    rows = [{(k or "").strip(): (v or "").strip() for k, v in r.items()} for r in reader]
    rows = [r for r in rows if any(r.values())]
    if len(rows) > MAX_ROWS:
        raise bad_request(f"Files can have up to {MAX_ROWS:,} rows.", "TOO_MANY_ROWS")
    return rows


def preview_locations(db: Session, rows: list[dict]) -> list[dict]:
    regions = list(db.scalars(select(Region).where(Region.deleted_at.is_(None))))
    by_key = {r.name.lower(): r for r in regions} | {r.code.lower(): r for r in regions}
    accounts = {a.name.lower(): a for a in db.scalars(select(Account).where(Account.deleted_at.is_(None)))}
    existing = {(l.account_id, l.name.lower()) for l in db.scalars(select(Location).where(Location.deleted_at.is_(None)))}
    names = {r.id: r.name for r in regions}
    new_account_region: dict = {}   # first region given for an account the file creates
    seen: set = set()
    out = []
    for i, r in enumerate(rows, start=2):
        acc, typ, loc, reg = (r.get(h, "") for h in LOC_HEADERS)
        region = by_key.get(reg.lower())
        a = accounts.get(acc.lower()) if acc else None
        # Region > Account > Location: a location must be in its account's region.
        want = a.region_id if a else new_account_region.get(acc.lower())
        status, error = "Ready", None
        if not acc:
            status, error = "Error", "missing account name"
        elif typ not in ACCOUNT_TYPES:
            status, error = "Error", "invalid account type"
        elif not loc:
            status, error = "Error", "missing location name"
        elif not region:
            status, error = "Error", "unknown region"
        elif want is not None and region.id != want:
            status, error = "Error", f"region must match the account's region ({names.get(want, 'unknown')})"
        else:
            if not a:
                new_account_region.setdefault(acc.lower(), region.id)
            key = (a.id if a else acc.lower(), loc.lower())
            if (a and key in existing) or key in seen:
                status, error = "Skipped", "already exists"
            seen.add(key)
        out.append({"row": i, "accountName": acc, "accountType": typ, "locationName": loc,
                    "region": region.name if region else reg, "regionId": str(region.id) if region else None,
                    "status": status, "error": error})
    return out


def preview_users(db: Session, rows: list[dict]) -> list[dict]:
    teams = {t.name.lower(): t for t in db.scalars(select(Team).where(Team.deleted_at.is_(None)))}
    emails = {e.lower() for e in db.scalars(select(User.email).where(User.deleted_at.is_(None)))}
    seen: set = set()
    out = []
    for i, r in enumerate(rows, start=2):
        name, email, team, role = (r.get(h, "") for h in USER_HEADERS)
        t = teams.get(team.lower())
        role_key = {"agent": "agent", "team leader": "team_leader"}.get(role.lower())
        status, error = "Ready", None
        if not name:
            status, error = "Error", "missing name"
        elif not email:
            status, error = "Error", "missing email"
        elif not valid_email(email):
            status, error = "Error", "invalid email"
        elif email.lower() in emails or email.lower() in seen:
            status, error = "Error", "duplicate email"
        elif not t:
            status, error = "Error", "unknown team"
        elif not role_key:
            status, error = "Error", "role must be Agent or Team Leader"
        seen.add(email.lower())
        out.append({"row": i, "name": name, "email": email, "team": team, "teamId": str(t.id) if t else None,
                    "role": role, "roleKey": role_key, "status": status, "error": error})
    return out


def job_payload(j: ImportJob, with_rows: bool = True) -> dict:
    d = {"id": str(j.id), "kind": j.kind, "status": j.status, "filename": j.filename, "totalRows": j.total_rows,
         "readyRows": j.ready_rows, "importedRows": j.imported_rows, "skippedRows": j.skipped_rows, "error": j.error,
         "createdAt": j.created_at.isoformat() if j.created_at else None,
         "committedAt": j.committed_at.isoformat() if j.committed_at else None}
    if with_rows:
        d["rows"] = j.rows
    return d


async def _upload(kind: str, file: UploadFile, db: Session, ctx: Ctx) -> dict:
    raw = await file.read()
    if len(raw) > 5 * 1024 * 1024:
        raise bad_request("Files can be up to 5 MB.", "FILE_TOO_LARGE")
    digest = hashlib.sha256(raw).hexdigest()
    prior = db.scalar(select(ImportJob).where(ImportJob.kind == kind, ImportJob.file_sha256 == digest,
                                              ImportJob.status.in_(("committing", "committed")))
                      .order_by(ImportJob.created_at.desc()))
    if prior:  # REQ-IMP-04: the same file again creates no duplicates
        return {**job_payload(prior), "duplicateOf": str(prior.id)}
    rows = _read_csv(raw)
    preview = preview_locations(db, rows) if kind == "locations" else preview_users(db, rows)
    j = ImportJob(kind=kind, status="previewed", filename=(file.filename or "upload.csv")[:255], file_sha256=digest,
                  total_rows=len(preview), ready_rows=sum(1 for p in preview if p["status"] == "Ready"),
                  rows=preview, created_by=ctx.id, updated_by=ctx.id)
    db.add(j)
    db.flush()
    db.refresh(j)
    return job_payload(j)


@router.post("/imports/locations", status_code=201)
async def upload_locations(file: UploadFile = File(...), ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    return await _upload("locations", file, db, ctx)


@router.post("/users/import", status_code=201)
async def upload_users(file: UploadFile = File(...), ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    return await _upload("users", file, db, ctx)


@router.get("/imports")
def list_jobs(kind: str = "locations", ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    rows = db.scalars(select(ImportJob).where(ImportJob.kind == kind).order_by(ImportJob.created_at.desc()).limit(20))
    return {"items": [job_payload(j, with_rows=False) for j in rows], "nextCursor": None}


@router.get("/imports/{jid}")
def get_job(jid: uuid.UUID, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    j = db.get(ImportJob, jid)
    if not j:
        raise not_found("Import")
    return job_payload(j)


@router.get("/imports/{jid}/errors.csv")
def error_report(jid: uuid.UUID, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    j = db.get(ImportJob, jid)
    if not j:
        raise not_found("Import")
    headers = (["Row"] + (LOC_HEADERS if j.kind == "locations" else USER_HEADERS) + ["Status", "Problem"])
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(headers)
    for r in j.rows:
        if r["status"] in ("Ready", "Imported"):
            continue
        vals = ([r["accountName"], r["accountType"], r["locationName"], r["region"]] if j.kind == "locations"
                else [r["name"], r["email"], r["team"], r["role"]])
        w.writerow([r["row"], *vals, r["status"], r.get("error") or ""])
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="import-{j.id}-errors.csv"'})


def run_commit(job_id: uuid.UUID, actor_id: uuid.UUID) -> None:
    """Background task: imports Ready rows in one transaction."""
    with SessionLocal() as db:
        j = db.get(ImportJob, job_id)
        try:
            imported = 0
            if j.kind == "locations":
                generic = db.scalar(select(PdaFormat).where(PdaFormat.code == "Generic"))
                accounts = {a.name.lower(): a for a in db.scalars(select(Account).where(Account.deleted_at.is_(None)))}
                existing = {(l.account_id, l.name.lower()) for l in db.scalars(select(Location).where(Location.deleted_at.is_(None)))}
                for r in j.rows:
                    if r["status"] != "Ready":
                        continue
                    a = accounts.get(r["accountName"].lower())
                    if not a:  # REQ-IMP-03: new accounts default to PDA format Generic
                        a = Account(name=r["accountName"], type=r["accountType"], region_id=uuid.UUID(r["regionId"]),
                                    pda_format_id=generic.id, status="Active", created_by=actor_id, updated_by=actor_id)
                        db.add(a)
                        db.flush()
                        accounts[a.name.lower()] = a
                    if (a.id, r["locationName"].lower()) in existing:
                        r["status"], r["error"] = "Skipped", "already exists"
                        continue
                    db.add(Location(account_id=a.id, name=r["locationName"], region_id=a.region_id,
                                    status="Active", created_by=actor_id, updated_by=actor_id))
                    existing.add((a.id, r["locationName"].lower()))
                    r["status"] = "Imported"
                    imported += 1
            else:
                emails = {e.lower() for e in db.scalars(select(User.email).where(User.deleted_at.is_(None)))}
                n_before, joined = G.field_user_count(db), 0
                for r in j.rows:
                    if r["status"] != "Ready":
                        continue
                    if r["email"].lower() in emails:
                        r["status"], r["error"] = "Skipped", "duplicate email"
                        continue
                    u = User(name=r["name"], email=r["email"], role=r["roleKey"], team_id=uuid.UUID(r["teamId"]),
                             status="Active", start_date=clock.today(), created_by=actor_id, updated_by=actor_id)
                    db.add(u)
                    db.flush()
                    db.add(Credential(user_id=u.id, password_status="default", created_by=actor_id))
                    emails.add(r["email"].lower())
                    r["status"] = "Imported"
                    imported += 1
                    joined += int(G.is_field(u))
                G.adjust_for_change(db, n_before, joined, actor_id)
            j.rows = list(j.rows)  # mark JSONB dirty
            j.imported_rows = imported
            j.skipped_rows = j.total_rows - imported
            j.status, j.committed_at = "committed", clock.now()
            from ..models import AuditLog
            db.add(AuditLog(actor_id=actor_id, action="import", entity=f"import_{j.kind}", entity_id=str(j.id),
                            after={"imported": imported, "skipped": j.skipped_rows}, created_by=actor_id))
            db.commit()
        except Exception as exc:  # pragma: no cover - defensive
            db.rollback()
            j = db.get(ImportJob, job_id)
            j.status, j.error = "failed", str(exc)[:500]
            db.commit()


@router.post("/imports/{jid}/commit", status_code=202)
def commit_job(jid: uuid.UUID, background: BackgroundTasks, key: str | None = Depends(idempotency_key),
               ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    prior = replay(db, ctx, f"POST /imports/{jid}/commit", key)
    if prior is not None:
        return prior
    j = db.get(ImportJob, jid)
    if not j:
        raise not_found("Import")
    if j.status in ("committing", "committed"):
        return job_payload(j)   # idempotent
    if j.status != "previewed":
        raise conflict("This import can't be committed.", "IMPORT_STATE")
    if not j.ready_rows:
        raise bad_request("There are no Ready rows to import.", "NOTHING_TO_IMPORT")
    j.status = "committing"
    j.version += 1
    db.flush()
    body = job_payload(j, with_rows=False)
    remember(db, ctx, f"POST /imports/{jid}/commit", key, body, 202)
    db.commit()
    background.add_task(run_commit, j.id, ctx.id)
    return body
