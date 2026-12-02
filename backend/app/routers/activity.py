"""Log Activity, follow-ups, referrals and group prospects (PRD §4.4, 4.5).

Log Activity follows Requirement_v1 "Agent Activity Entry": one form for every account and location, whatever the
account's PDA format. AP = deduction amount × pay periods per year."""
from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import (Ctx, audit, bump, check_version, config_value, current, etag, field_only, if_match, page,
                    slice_page)
from ..domain import rules as R
from ..errors import ApiError, bad_request, forbidden, not_found
from ..models import Account, ActivityEntry, DeductionFrequency, FollowUp, Location, Prospect, Referral, User
from ..services import assignments as A
from ..services import serialize as S

router = APIRouter(tags=["activity"])
CARRIERS = ("Aflac", "Chubb", "Colonial", "Other")


def _periods(db: Session) -> dict[str, int]:
    return {f.code: f.periods_per_year for f in db.scalars(select(DeductionFrequency))}


# ---------------- Options for the Log Activity form ----------------
@router.get("/activity/options")
def activity_options(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-ACT-01: only accounts where the user has an assigned location; only their assigned locations."""
    las = A.for_agent(db, ctx.id)
    locs = [db.get(Location, la.location_id) for la in las]
    locs = [l for l in locs if l and l.deleted_at is None and l.status == "Active" and l.account.status == "Active"]
    accounts: dict[uuid.UUID, dict] = {}
    for l in sorted(locs, key=lambda x: x.name.lower()):
        a = accounts.setdefault(l.account_id, {**S.account(l.account), "pda": S.pda_format(l.account.pda_format),
                                               "locations": []})
        la = next(x for x in las if x.location_id == l.id)
        a["locations"].append({"id": str(l.id), "name": l.name, "startDate": la.start_date.isoformat(),
                               "endDate": la.end_date.isoformat()})
    freqs = [{"code": f.code, "label": f.label, "periodsPerYear": f.periods_per_year}
             for f in db.scalars(select(DeductionFrequency).order_by(DeductionFrequency.sort_order))]
    return {"accounts": sorted(accounts.values(), key=lambda a: a["name"].lower()), "frequencies": freqs,
            "carriers": list(CARRIERS), "agentNumber": ctx.user.employee_code or str(ctx.id)[-6:].upper(),
            "today": clock.today().isoformat()}


# ---------------- Entries ----------------
class PdaIn(BaseModel):
    employeeExtId: str | None = Field(default=None, max_length=40)
    ssnLast4: str | None = None
    employerGroupNumber: str | None = Field(default=None, max_length=40)
    pdaRegion: Literal["North", "Central", "South"] | None = None
    deductionStartDate: date | None = None


class ProductIn(BaseModel):
    productId: uuid.UUID
    currentDeduction: Decimal = Decimal("0")
    changeDeduction: Decimal = Decimal("0")


class ReferralIn(BaseModel):
    type: Literal["Individual", "Group"]
    name: str = Field(max_length=200)
    contact: str | None = Field(default=None, max_length=254)


class EntryIn(BaseModel):
    date: date
    accountId: uuid.UUID
    locationId: uuid.UUID
    accountKind: Literal["New", "Existing"] = "Existing"
    meetingMode: Literal["In-Person", "Virtual"] = "In-Person"
    employeeName: str = Field(max_length=150)
    employeeDob: date | None = None
    employeeEmail: str | None = Field(default=None, max_length=254)
    employeeCell: str | None = Field(default=None, max_length=20)
    status: Literal["Enrolled", "Waived", "Follow-Up"]
    carrier: str | None = None
    deductionFrequency: str | None = None
    deductionAmount: Decimal | None = None
    totalAp: Decimal | None = None          # ignored: the server always recomputes (REQ-ACT-06)
    pda: PdaIn | None = None
    products: list[ProductIn] = []
    referrals: list[ReferralIn] = []
    referralCount: int | None = Field(default=None, ge=0, le=99)  # Number of Referrals; defaults to len(referrals)
    notes: str | None = None


def _referral_count(body: EntryIn) -> int:
    return body.referralCount if body.referralCount is not None else len(body.referrals)


def validate_entry(db: Session, ctx: Ctx, body: EntryIn) -> Location:
    today = clock.today()
    if body.date > today:
        raise bad_request("The meeting date can't be in the future.", "FUTURE_DATE")
    loc = db.get(Location, body.locationId)
    if not loc or loc.deleted_at is not None or loc.account_id != body.accountId:
        raise bad_request("Choose one of your assigned locations for this account.", "BAD_LOCATION")
    if loc.status != "Active" or loc.account.status != "Active":
        raise bad_request("This location is disabled.", "LOCATION_DISABLED")
    if not A.for_agent(db, ctx.id):
        raise bad_request("You have no assigned locations. Contact your manager.", "NO_ASSIGNED_LOCATIONS")
    if not A.assigned_on(db, loc.id, ctx.id, body.date):
        raise forbidden(f"{loc.name} isn't assigned to you on {R.us_date(body.date)}.", "NOT_ASSIGNED_ON_DATE")
    if not body.employeeName.strip():
        raise bad_request("Enter the employee's name.")
    # Not on the Requirement_v1 form; still checked if an API client sends them.
    email = (body.employeeEmail or "").strip()
    if email and not R.valid_email(email):
        raise bad_request("The email address doesn't look right.", "BAD_EMAIL")
    if (body.employeeCell or "").strip() and len(R.digits(body.employeeCell)) != 10:
        raise bad_request("Enter a 10-digit cell phone number.", "BAD_CELL")
    for r in body.referrals:
        if not r.name.strip():
            raise bad_request("Each referral needs a name.", "BAD_REFERRAL")
    if _referral_count(body) < len(body.referrals):
        raise bad_request("The number of referrals can't be less than the referrals you named.", "BAD_REFERRAL_COUNT")
    if body.status == "Enrolled":
        if body.deductionFrequency not in _periods(db):
            raise bad_request("Choose a deduction frequency.", "BAD_FREQUENCY")
        if not (body.deductionAmount and body.deductionAmount > 0):
            raise bad_request("Enter the deduction amount.", "AMOUNT_REQUIRED")
        if body.carrier not in CARRIERS:
            raise bad_request("Choose a carrier.", "BAD_CARRIER")
    return loc


def apply_entry(db: Session, ctx: Ctx, e: ActivityEntry, body: EntryIn, loc: Location) -> None:
    enrolled = body.status == "Enrolled"
    e.entry_date, e.agent_id, e.account_id, e.location_id = body.date, ctx.id, loc.account_id, loc.id
    e.pda_format_id = loc.account.pda_format_id   # kept for reporting; it no longer changes the form
    e.account_kind, e.meeting_mode, e.status = body.accountKind, body.meetingMode, body.status
    e.employee_name = body.employeeName.strip()
    e.employee_dob = body.employeeDob
    e.employee_email = (body.employeeEmail or "").strip() or None
    e.employee_cell = R.digits(body.employeeCell) or None
    e.notes = (body.notes or "").strip() or None
    e.carrier = body.carrier if enrolled else None
    e.deduction_frequency = body.deductionFrequency if enrolled else None
    e.deduction_amount = body.deductionAmount if enrolled else None
    e.total_ap = R.annualized_premium(body.status, True, e.deduction_frequency, e.deduction_amount, (), _periods(db))
    e.product_lines.clear()
    e.details = None
    # Referrals
    for r in e.referrals:
        r.deleted_at = clock.now()
    e.referrals[:] = [Referral(agent_id=ctx.id, type=r.type, name=r.name.strip(), contact=(r.contact or "").strip() or None,
                               created_by=ctx.id) for r in body.referrals]
    e.referral_count = _referral_count(body)


def _sync_follow_up(db: Session, ctx: Ctx, e: ActivityEntry) -> None:
    """REQ-ACT-09: saving a Follow-Up creates an Open follow-up record."""
    fu = db.scalar(select(FollowUp).where(FollowUp.entry_id == e.id, FollowUp.deleted_at.is_(None)))
    if e.status == "Follow-Up":
        if not fu:
            db.add(FollowUp(entry_id=e.id, agent_id=e.agent_id, employee_name=e.employee_name,
                            location_id=e.location_id, status="Open", notes=e.notes, created_by=ctx.id))
        else:
            fu.employee_name, fu.location_id = e.employee_name, e.location_id
    elif fu and fu.status == "Open":
        fu.deleted_at = clock.now()


def _users(db: Session, ids) -> dict:
    ids = {i for i in ids if i}
    return {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}


@router.post("/activity-entries", status_code=201)
def create_entry(body: EntryIn, response: Response, ctx: Ctx = Depends(field_only), db: Session = Depends(get_db)):
    loc = validate_entry(db, ctx, body)
    e = ActivityEntry(created_by=ctx.id, updated_by=ctx.id, source="app")
    apply_entry(db, ctx, e, body, loc)
    db.add(e)
    db.flush()
    _sync_follow_up(db, ctx, e)
    db.flush()
    db.refresh(e)
    etag(response, e)
    return S.entry(e, ctx.user.name)


def _scope_entries(q, ctx: Ctx):
    if ctx.is_admin:
        return q
    if ctx.is_leader:
        return q.where(User.team_id == ctx.team_id)
    return q.where(ActivityEntry.agent_id == ctx.id)


def _edit_window_days(db: Session) -> int:
    return int(config_value(db, "ACTIVITY_EDIT_WINDOW_DAYS", 7) or 7)


def _can_change(ctx: Ctx, e: ActivityEntry, days: int) -> bool:
    """What _editable allows, as a flag for the client: the caller's own live entry, inside the edit window."""
    return (not ctx.is_admin and e.agent_id == ctx.id and e.deleted_at is None
            and (clock.today() - e.entry_date).days <= days)


def _entry_out(ctx: Ctx, e: ActivityEntry, agent_name: str | None, days: int) -> dict:
    return {**S.entry(e, agent_name), "canChange": _can_change(ctx, e, days)}


@router.get("/activity-entries")
def list_entries(agentId: uuid.UUID | None = None, locationId: uuid.UUID | None = None,
                 start: date | None = None, end: date | None = None, status: str | None = None,
                 q: str | None = Query(default=None, max_length=100), includeCancelled: bool = False,
                 cursor: str | None = None, limit: int = 50,
                 ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Newest first. `q` searches the employee, location, account, carrier and notes. `includeCancelled` also lists
    entries cancelled from My Activity (with their reason); `status=Cancelled` lists only those."""
    if agentId and not ctx.is_admin:
        target = db.get(User, agentId)
        if agentId != ctx.id and not (ctx.is_leader and target and target.team_id == ctx.team_id):
            raise forbidden("You can only see your own activity.")
    live = ActivityEntry.deleted_at.is_(None)
    cancelled = ActivityEntry.cancelled_at.is_not(None)
    qry = (select(ActivityEntry).join(User, User.id == ActivityEntry.agent_id)
           .where(or_(live, cancelled) if includeCancelled or status == "Cancelled" else live))
    qry = _scope_entries(qry, ctx)
    if agentId:
        qry = qry.where(ActivityEntry.agent_id == agentId)
    if locationId:
        qry = qry.where(ActivityEntry.location_id == locationId)
    if start:
        qry = qry.where(ActivityEntry.entry_date >= start)
    if end:
        qry = qry.where(ActivityEntry.entry_date <= end)
    if status == "Cancelled":
        qry = qry.where(cancelled)
    elif status:
        qry = qry.where(ActivityEntry.status == status, live)
    text = (q or "").strip().lower()
    if text:
        like = "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        loc, acc = Location.__table__.alias("q_loc"), Account.__table__.alias("q_acc")
        qry = (qry.join(loc, loc.c.id == ActivityEntry.location_id).join(acc, acc.c.id == loc.c.account_id)
               .where(or_(*(func.lower(c).like(like, escape="\\") for c in (
                   ActivityEntry.employee_name, ActivityEntry.notes, ActivityEntry.carrier, ActivityEntry.status,
                   ActivityEntry.cancel_reason, loc.c.name, acc.c.name)))))
    pg = page(cursor, limit)
    rows = list(db.scalars(qry.order_by(ActivityEntry.entry_date.desc(), ActivityEntry.created_at.desc())
                           .offset(pg.offset).limit(pg.limit + 1)))
    names = _users(db, [r.agent_id for r in rows])
    days = _edit_window_days(db)
    from ..deps import paged
    out = paged([_entry_out(ctx, r, getattr(names.get(r.agent_id), "name", None), days) for r in rows[: pg.limit]],
                pg, len(rows) > pg.limit)
    out["editWindowDays"] = days
    return out


def _entry(db: Session, ctx: Ctx, eid: uuid.UUID) -> ActivityEntry:
    e = db.get(ActivityEntry, eid)
    if not e or e.deleted_at is not None:
        raise not_found("Entry")
    if ctx.is_admin or e.agent_id == ctx.id:
        return e
    owner = db.get(User, e.agent_id)
    if ctx.is_leader and owner and owner.team_id == ctx.team_id:
        return e
    raise forbidden()


def _editable(db: Session, ctx: Ctx, e: ActivityEntry) -> None:
    """REQ-ACT-11: users edit or delete their own entries within a configurable window (default 7 days)."""
    if e.agent_id != ctx.id:
        raise forbidden("You can only change entries you logged.", "NOT_OWNER")
    days = _edit_window_days(db)
    if (clock.today() - e.entry_date).days > days:
        raise forbidden(f"Entries can only be changed within {days} days.", "EDIT_WINDOW_CLOSED")


@router.get("/activity-entries/{eid}")
def get_entry(eid: uuid.UUID, response: Response, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    e = _entry(db, ctx, eid)
    etag(response, e)
    return _entry_out(ctx, e, getattr(db.get(User, e.agent_id), "name", None), _edit_window_days(db))


class CancelIn(BaseModel):
    reason: str = Field(max_length=500)


@router.post("/activity-entries/{eid}/cancel")
def cancel_entry(eid: uuid.UUID, body: CancelIn, version: int | None = Depends(if_match),
                 ctx: Ctx = Depends(field_only), db: Session = Depends(get_db)):
    """My Activity: the agent cancels their own entry with a reason, inside the edit window. The entry leaves every
    KPI and report (it is soft-deleted, like a delete) but stays on My Activity marked Cancelled, with the reason."""
    reason = body.reason.strip()
    if len(reason) < 3:
        raise bad_request("Enter a reason for cancelling this entry.", "REASON_REQUIRED")
    e = _entry(db, ctx, eid)
    _editable(db, ctx, e)
    check_version(e, version)
    now = clock.now()
    e.deleted_at = e.cancelled_at = now
    e.cancelled_by, e.cancel_reason = ctx.id, reason
    bump(e, ctx.id)
    for fu in db.scalars(select(FollowUp).where(FollowUp.entry_id == e.id, FollowUp.deleted_at.is_(None))):
        fu.deleted_at = now
    for r in e.referrals:
        if r.deleted_at is None:
            r.deleted_at = now
    audit(db, ctx, "cancel", "activity_entry", e.id, after={"reason": reason})
    db.flush()
    db.refresh(e)
    return _entry_out(ctx, e, ctx.user.name, _edit_window_days(db))


@router.patch("/activity-entries/{eid}")
def patch_entry(eid: uuid.UUID, body: EntryIn, response: Response, version: int | None = Depends(if_match),
                ctx: Ctx = Depends(field_only), db: Session = Depends(get_db)):
    e = _entry(db, ctx, eid)
    _editable(db, ctx, e)
    check_version(e, version)
    loc = validate_entry(db, ctx, body)
    apply_entry(db, ctx, e, body, loc)
    bump(e, ctx.id)
    db.flush()
    _sync_follow_up(db, ctx, e)
    audit(db, ctx, "update", "activity_entry", e.id)
    db.flush()
    db.refresh(e)
    etag(response, e)
    return _entry_out(ctx, e, ctx.user.name, _edit_window_days(db))


@router.delete("/activity-entries/{eid}")
def delete_entry(eid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(field_only),
                 db: Session = Depends(get_db)):
    e = _entry(db, ctx, eid)
    _editable(db, ctx, e)
    check_version(e, version)
    now = clock.now()
    e.deleted_at = now
    bump(e, ctx.id)
    for fu in db.scalars(select(FollowUp).where(FollowUp.entry_id == e.id)):
        fu.deleted_at = now
    for r in e.referrals:
        r.deleted_at = now
    audit(db, ctx, "delete", "activity_entry", e.id)
    return {"ok": True}


# ---------------- Follow-ups and referrals ----------------
def _scoped_owner_query(model, ctx: Ctx, agentId: uuid.UUID | None, db: Session):
    q = select(model).join(User, User.id == model.agent_id).where(model.deleted_at.is_(None))
    if ctx.role == "agent":
        if agentId and agentId != ctx.id:
            raise forbidden()
        q = q.where(model.agent_id == ctx.id)
    elif ctx.is_leader:
        if agentId:
            u = db.get(User, agentId)
            if not u or u.team_id != ctx.team_id:
                raise forbidden()
        q = q.where(User.team_id == ctx.team_id)
    if agentId:
        q = q.where(model.agent_id == agentId)
    return q


@router.get("/follow-ups")
def list_follow_ups(status: Literal["Open", "Resolved"] | None = None, agentId: uuid.UUID | None = None,
                    cursor: str | None = None, limit: int = 50, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    q = _scoped_owner_query(FollowUp, ctx, agentId, db)
    if status:
        q = q.where(FollowUp.status == status)
    rows = list(db.execute(q.add_columns(ActivityEntry.entry_date).join(ActivityEntry, ActivityEntry.id == FollowUp.entry_id)
                           .order_by(ActivityEntry.entry_date.desc())))
    return slice_page(rows, page(cursor, limit), lambda r: S.follow_up(r[0], r[1]))


class FollowUpPatch(BaseModel):
    status: Literal["Open", "Resolved"] | None = None
    notes: str | None = None


@router.patch("/follow-ups/{fid}")
def patch_follow_up(fid: uuid.UUID, body: FollowUpPatch, version: int | None = Depends(if_match),
                    ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    f = db.get(FollowUp, fid)
    if not f or f.deleted_at is not None:
        raise not_found("Follow-up")
    owner = db.get(User, f.agent_id)
    if not (ctx.is_admin or f.agent_id == ctx.id or (ctx.is_leader and owner.team_id == ctx.team_id)):
        raise forbidden()
    check_version(f, version)
    if body.status:
        f.status = body.status
        f.resolved_at = clock.now() if body.status == "Resolved" else None
    if body.notes is not None:
        f.notes = body.notes.strip() or None
    bump(f, ctx.id)
    db.flush()
    return S.follow_up(f)


@router.get("/referrals")
def list_referrals(agentId: uuid.UUID | None = None, cursor: str | None = None, limit: int = 50,
                   ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    q = _scoped_owner_query(Referral, ctx, agentId, db).order_by(Referral.created_at.desc())
    return slice_page(list(db.scalars(q)), page(cursor, limit), S.referral)


class ReferralPatch(BaseModel):
    status: Literal["New", "Contacted", "Converted"]


@router.patch("/referrals/{rid}")
def patch_referral(rid: uuid.UUID, body: ReferralPatch, version: int | None = Depends(if_match),
                   ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    r = db.get(Referral, rid)
    if not r or r.deleted_at is not None:
        raise not_found("Referral")
    owner = db.get(User, r.agent_id)
    if not (ctx.is_admin or r.agent_id == ctx.id or (ctx.is_leader and owner.team_id == ctx.team_id)):
        raise forbidden()
    check_version(r, version)
    r.status = body.status
    bump(r, ctx.id)
    return S.referral(r)


# ---------------- Group prospects ----------------
class ProspectIn(BaseModel):
    business: str = Field(max_length=200)
    employees: int | None = Field(default=None, ge=1)
    contactName: str = Field(max_length=150)
    contactTitle: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(default=None, max_length=40)
    email: str | None = Field(default=None, max_length=254)
    location: str | None = Field(default=None, max_length=300)
    paymentMethod: Literal["Payroll", "Direct Bank Draft"] = "Payroll"
    status: Literal["Contacted", "Appointment Set", "Appointment Follow-up", "Enrollment Scheduled",
                    "Enrollment Completed"] = "Contacted"
    notes: str | None = None


def _validate_prospect(body: ProspectIn) -> None:
    if not body.business.strip():
        raise bad_request("Enter the business name.")
    if not body.contactName.strip():
        raise bad_request("Enter the point of contact.")
    if not (body.phone or "").strip() and not (body.email or "").strip():
        raise bad_request("Enter a phone number or an email address.", "CONTACT_REQUIRED")
    if (body.email or "").strip() and not R.valid_email(body.email):
        raise bad_request("That email address doesn't look right.", "BAD_EMAIL")


def _apply_prospect(p: Prospect, body: ProspectIn) -> None:
    clean = lambda s: (s or "").strip() or None
    p.business, p.employees, p.contact_name = body.business.strip(), body.employees, body.contactName.strip()
    p.contact_title, p.phone, p.email, p.location = clean(body.contactTitle), clean(body.phone), clean(body.email), clean(body.location)
    p.payment_method, p.status, p.notes = body.paymentMethod, body.status, clean(body.notes)


@router.get("/prospects")
def list_prospects(scope: Literal["mine", "team"] = "mine", ctx: Ctx = Depends(field_only), db: Session = Depends(get_db)):
    """Agents see their own; team leaders can also view their team's (D10: no admin view yet)."""
    q = select(Prospect).join(User, User.id == Prospect.agent_id).where(Prospect.deleted_at.is_(None))
    if scope == "team":
        if not ctx.is_leader:
            raise forbidden("Only team leaders can view the team's prospects.")
        q = q.where(User.team_id == ctx.team_id)
    else:
        q = q.where(Prospect.agent_id == ctx.id)
    rows = list(db.scalars(q.order_by(Prospect.updated_at.desc())))
    owners = _users(db, [p.agent_id for p in rows])
    mine = db.scalar(select(func.count(Prospect.id)).where(Prospect.agent_id == ctx.id, Prospect.deleted_at.is_(None)))
    return {"items": [S.prospect(p, owners.get(p.agent_id)) for p in rows], "nextCursor": None, "mineCount": mine}


@router.post("/prospects", status_code=201)
def create_prospect(body: ProspectIn, ctx: Ctx = Depends(field_only), db: Session = Depends(get_db)):
    _validate_prospect(body)
    p = Prospect(agent_id=ctx.id, created_by=ctx.id, updated_by=ctx.id)
    _apply_prospect(p, body)
    db.add(p)
    db.flush()
    db.refresh(p)
    return S.prospect(p, ctx.user)


@router.patch("/prospects/{pid}")
def patch_prospect(pid: uuid.UUID, body: ProspectIn, response: Response, version: int | None = Depends(if_match),
                   ctx: Ctx = Depends(field_only), db: Session = Depends(get_db)):
    p = db.get(Prospect, pid)
    if not p or p.deleted_at is not None:
        raise not_found("Prospect")
    if p.agent_id != ctx.id:
        raise forbidden("You can only edit your own prospects.")
    check_version(p, version)
    _validate_prospect(body)
    _apply_prospect(p, body)
    bump(p, ctx.id)
    db.flush()
    db.refresh(p)
    etag(response, p)
    return S.prospect(p, ctx.user)
