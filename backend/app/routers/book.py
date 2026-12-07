"""Book of business: PDA formats, Accounts, Locations and Location Assignment (PRD §4.7-4.9, 4.5)."""
from __future__ import annotations

import re
import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import (Ctx, admin_only, audit, bump, check_version, config_value, current, etag, idempotency_key,
                    if_match, page, remember, replay, slice_page, snapshot)
from ..errors import bad_request, conflict, forbidden, not_found
from ..models import (Account, ActivityEntry, Location, LocationAssignment, PdaFormat, Region, User)
from ..services import assignments as A
from ..services import locstats as LS
from ..services import serialize as S

router = APIRouter(tags=["book"])
ACCOUNT_TYPES = ("School District", "Union", "Business", "Other")
LOCATION_STATUSES = ("Not Started", "Scheduled", "Contacted", "Follow Up", "No Vendor")


@router.get("/pda-formats")
def pda_formats(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    rows = db.scalars(select(PdaFormat).order_by(PdaFormat.sort_order))
    from ..models import DeductionFrequency
    freqs = db.scalars(select(DeductionFrequency).order_by(DeductionFrequency.sort_order))
    return {"items": [S.pda_format(f) for f in rows],
            "frequencies": [{"code": f.code, "label": f.label, "periodsPerYear": f.periods_per_year} for f in freqs]}


# ============================== Accounts ==============================
def _account(db: Session, aid: uuid.UUID) -> Account:
    a = db.get(Account, aid)
    if not a or a.deleted_at is not None:
        raise not_found("Account")
    return a


def _locations_of(db: Session, aid: uuid.UUID) -> list[Location]:
    return list(db.scalars(select(Location).where(Location.account_id == aid, Location.deleted_at.is_(None))))


def _has_activity(db: Session, location_ids: list[uuid.UUID]) -> bool:
    if not location_ids:
        return False
    return db.scalar(select(ActivityEntry.id).where(ActivityEntry.location_id.in_(location_ids),
                                                    ActivityEntry.deleted_at.is_(None)).limit(1)) is not None


@router.get("/accounts")
def list_accounts(search: str | None = None, type: str | None = None, regionId: uuid.UUID | None = None,
                  status: Literal["Active", "Disabled"] | None = None, cursor: str | None = None, limit: int = 200,
                  ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    q = select(Account).where(Account.deleted_at.is_(None))
    if search:
        q = q.where(func.lower(Account.name).like(f"%{search.lower()}%"))
    if type:
        q = q.where(Account.type == type)
    if regionId:
        q = q.where(Account.region_id == regionId)
    if status:
        q = q.where(Account.status == status)
    rows = list(db.scalars(q.order_by(func.lower(Account.name))))
    counts = dict(db.execute(select(Location.account_id, func.count(Location.id))
                             .where(Location.deleted_at.is_(None)).group_by(Location.account_id)).all())
    return slice_page(rows, page(cursor, limit), lambda a: S.account(a, counts.get(a.id, 0)))


@router.get("/accounts/summary")
def accounts_summary(ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    acc = dict(db.execute(select(Account.status, func.count()).where(Account.deleted_at.is_(None)).group_by(Account.status)).all())
    locs = dict(db.execute(select(Location.status, func.count()).where(Location.deleted_at.is_(None)).group_by(Location.status)).all())
    assigned = db.scalar(select(func.count()).select_from(LocationAssignment).join(Location, Location.id == LocationAssignment.location_id)
                         .where(LocationAssignment.is_current.is_(True), Location.deleted_at.is_(None)))
    return {"accounts": sum(acc.values()), "activeAccounts": acc.get("Active", 0), "disabledAccounts": acc.get("Disabled", 0),
            "locations": sum(locs.values()), "activeLocations": locs.get("Active", 0),
            "disabledLocations": locs.get("Disabled", 0),
            "unassignedLocations": max(0, locs.get("Active", 0) - (assigned or 0))}


class AccountIn(BaseModel):
    name: str
    type: Literal["School District", "Union", "Business", "Other"]
    regionId: uuid.UUID
    pdaFormatId: uuid.UUID | None = None


class AccountPatch(BaseModel):
    name: str | None = None
    type: Literal["School District", "Union", "Business", "Other"] | None = None
    regionId: uuid.UUID | None = None
    pdaFormatId: uuid.UUID | None = None


def _check_account_name(db: Session, name: str, exclude: uuid.UUID | None = None) -> str:
    name = name.strip()
    if not name:
        raise bad_request("Account name is required.")
    q = select(Account.id).where(func.lower(Account.name) == name.lower(), Account.deleted_at.is_(None))
    if exclude:
        q = q.where(Account.id != exclude)
    if db.scalar(q):
        raise conflict("An account with this name already exists.", "ACCOUNT_NAME_TAKEN")
    return name


def _generic_format(db: Session) -> PdaFormat:
    return db.scalar(select(PdaFormat).where(PdaFormat.code == "Generic"))


def _region_ok(db: Session, rid: uuid.UUID) -> Region:
    r = db.get(Region, rid)
    if not r or r.deleted_at is not None:
        raise bad_request("Choose a region.", "REGION_REQUIRED")
    return r


@router.post("/accounts", status_code=201)
def create_account(body: AccountIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    if not db.scalar(select(func.count(Region.id)).where(Region.deleted_at.is_(None))):
        raise bad_request("Add a region on Accounts & Assignment › Regions first.", "NO_REGIONS")
    _region_ok(db, body.regionId)
    fmt = db.get(PdaFormat, body.pdaFormatId) if body.pdaFormatId else _generic_format(db)
    if not fmt:
        raise bad_request("Choose a PDA format.")
    a = Account(name=_check_account_name(db, body.name), type=body.type, region_id=body.regionId,
                pda_format_id=fmt.id, status="Active", created_by=ctx.id, updated_by=ctx.id)
    db.add(a)
    db.flush()
    db.refresh(a)
    audit(db, ctx, "create", "account", a.id, after=snapshot(a, ("name", "type", "region_id", "pda_format_id")))
    return S.account(a, 0)


@router.patch("/accounts/{aid}")
def patch_account(aid: uuid.UUID, body: AccountPatch, response: Response, version: int | None = Depends(if_match),
                  ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    a = _account(db, aid)
    check_version(a, version)
    fields = ("name", "type", "region_id", "pda_format_id")
    before = snapshot(a, fields)
    if body.name is not None:
        a.name = _check_account_name(db, body.name, exclude=a.id)
    if body.type is not None:
        a.type = body.type
    moved = 0
    if body.regionId is not None and body.regionId != a.region_id:
        # Region > Account > Location: the account's locations move with it (the DB trigger enforces this too).
        a.region_id = _region_ok(db, body.regionId).id
        for loc in db.scalars(select(Location).where(Location.account_id == a.id)):
            loc.region_id = a.region_id
            moved += 1
    if body.pdaFormatId is not None:
        if not db.get(PdaFormat, body.pdaFormatId):
            raise bad_request("Unknown PDA format.")
        a.pda_format_id = body.pdaFormatId
    bump(a, ctx.id)
    after = snapshot(a, fields)
    if moved:
        after["locations_moved"] = moved
    audit(db, ctx, "update", "account", a.id, before, after)
    db.flush()
    db.refresh(a)
    etag(response, a)
    return S.account(a, len(_locations_of(db, a.id)))


@router.post("/accounts/{aid}/disable")
def disable_account(aid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                    db: Session = Depends(get_db)):
    """REQ-ACC-03: disabling an account disables all its locations and clears their assignments."""
    a = _account(db, aid)
    check_version(a, version)
    locs = _locations_of(db, a.id)
    unassigned = 0
    for loc in locs:
        la = A.current_of(db, loc.id)
        if la:
            A.end(db, la, "account_disabled", ctx.id)
            unassigned += 1
        if loc.status != "Disabled":
            loc.status = "Disabled"
            bump(loc, ctx.id)
    a.status = "Disabled"
    bump(a, ctx.id)
    audit(db, ctx, "disable", "account", a.id, after={"locations": len(locs), "unassigned": unassigned})
    db.flush()
    return {**S.account(a, len(locs)), "unassigned": unassigned}


@router.post("/accounts/{aid}/enable")
def enable_account(aid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                   db: Session = Depends(get_db)):
    a = _account(db, aid)
    check_version(a, version)
    locs = _locations_of(db, a.id)
    for loc in locs:
        if loc.status != "Active":
            loc.status = "Active"
            bump(loc, ctx.id)
    a.status = "Active"
    bump(a, ctx.id)
    audit(db, ctx, "enable", "account", a.id)
    db.flush()
    return S.account(a, len(locs))


@router.delete("/accounts/{aid}")
def delete_account(aid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                   db: Session = Depends(get_db)):
    a = _account(db, aid)
    check_version(a, version)
    locs = _locations_of(db, a.id)
    if _has_activity(db, [l.id for l in locs]):  # REQ-ACC-04
        raise conflict(f"{a.name} has locations with logged activity history. Disable it instead to preserve reporting data.",
                       "HAS_ACTIVITY")
    now = clock.now()
    for loc in locs:
        la = A.current_of(db, loc.id)
        if la:
            A.end(db, la, "deleted", ctx.id)
        loc.deleted_at = now
    a.deleted_at = now
    bump(a, ctx.id)
    audit(db, ctx, "delete", "account", a.id, before={"name": a.name, "locations": len(locs)})
    return {"ok": True}


# ============================== Locations ==============================
def _location(db: Session, lid: uuid.UUID) -> Location:
    l = db.get(Location, lid)
    if not l or l.deleted_at is not None:
        raise not_found("Location")
    return l


def _users_by_id(db: Session, ids) -> dict:
    ids = {i for i in ids if i}
    return {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}


@router.get("/locations")
def list_locations(search: str | None = None, accountId: uuid.UUID | None = None, regionId: uuid.UUID | None = None,
                   status: Literal["Active", "Disabled"] | None = None, cursor: str | None = None, limit: int = 200,
                   ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Admins see every location. Team leaders may list locations in their team's regions (to assign work)."""
    q = select(Location).join(Account, Account.id == Location.account_id).where(Location.deleted_at.is_(None))
    if not ctx.is_admin:
        if not ctx.is_leader:
            raise forbidden()
        q = q.where(Location.region_id.in_(ctx.user.region_ids), Location.status == "Active")
    if search:
        like = f"%{search.lower()}%"
        q = q.where(or_(func.lower(Location.name).like(like), func.lower(Account.name).like(like)))
    if accountId:
        q = q.where(Location.account_id == accountId)
    if regionId:
        q = q.where(Location.region_id == regionId)
    if status:
        q = q.where(Location.status == status)
    rows = list(db.scalars(q.order_by(func.lower(Location.name))))
    pg = page(cursor, limit)
    window = rows[pg.offset: pg.offset + pg.limit + 1]
    cur = A.current_for(db, [l.id for l in window])
    users = _users_by_id(db, [x for a in cur.values() for x in (a.primary_agent_id, a.secondary_agent_id)])
    from ..deps import paged
    return paged([S.location(l, cur.get(l.id), users) for l in window[: pg.limit]], pg, len(window) > pg.limit)


@router.get("/locations/mine")
def my_locations(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-LOC-01: each location the caller is primary or secondary on, with role, window, last visit, AP, target."""
    las = A.for_agent(db, ctx.id)
    stats = LS.stats_for_assignments(db, las)
    users = _users_by_id(db, [x for a in las for x in (a.primary_agent_id, a.secondary_agent_id)])
    items = []
    for la in las:
        loc = _location(db, la.location_id)
        d = S.location(loc, la, users)
        d["myRole"] = "primary" if la.primary_agent_id == ctx.id else "secondary"
        other = la.secondary_agent_id if d["myRole"] == "primary" else la.primary_agent_id
        d["partnerName"] = getattr(users.get(other), "name", None)
        d["activity"] = LS.describe(la, stats.get(la.id), viewer=ctx.id)
        items.append(d)
    items.sort(key=lambda d: d["activity"]["daysLeft"])
    return {"items": items, "nextCursor": None}


class LocationDetails(BaseModel):
    """Site details the admin captures when adding or editing a location."""
    address: str | None = Field(default=None, max_length=300)
    contactName: str | None = Field(default=None, max_length=150)
    contactPhone: str | None = Field(default=None, max_length=40)
    contactEmail: str | None = Field(default=None, max_length=254)
    totalStaff: int | None = None


class LocationIn(LocationDetails):
    accountId: uuid.UUID
    name: str


class LocationPatch(LocationDetails):
    name: str | None = None


DETAIL_FIELDS = ("address", "contact_name", "contact_phone", "contact_email", "total_staff")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _apply_details(loc: Location, body: LocationDetails) -> None:
    """Sets the site details that were sent (a blank text clears it; null leaves it unchanged)."""
    sent = body.model_fields_set
    for src, dst in (("address", "address"), ("contactName", "contact_name"), ("contactPhone", "contact_phone"),
                     ("contactEmail", "contact_email")):
        if src in sent:
            setattr(loc, dst, (getattr(body, src) or "").strip() or None)
    if loc.contact_email and not _EMAIL.match(loc.contact_email):
        raise bad_request("Enter a valid email address for the contact.", "BAD_EMAIL")
    if "totalStaff" in sent:
        if body.totalStaff is not None and body.totalStaff < 0:
            raise bad_request("Number of employees can't be negative.", "BAD_EMPLOYEES")
        loc.total_staff = body.totalStaff


def _check_loc_name(db: Session, account_id: uuid.UUID, name: str, exclude: uuid.UUID | None = None) -> str:
    name = name.strip()
    if not name:
        raise bad_request("Location name is required.")
    q = select(Location.id).where(Location.account_id == account_id, func.lower(Location.name) == name.lower(),
                                  Location.deleted_at.is_(None))
    if exclude:
        q = q.where(Location.id != exclude)
    if db.scalar(q):
        raise conflict("This account already has a location with that name.", "LOCATION_NAME_TAKEN")
    return name


@router.post("/locations", status_code=201)
def create_location(body: LocationIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    a = _account(db, body.accountId)
    if a.status != "Active":
        raise bad_request("Add locations to an active account.", "ACCOUNT_DISABLED")
    loc = Location(account_id=a.id, name=_check_loc_name(db, a.id, body.name), region_id=a.region_id,  # inherits region
                   status="Active", created_by=ctx.id, updated_by=ctx.id)
    _apply_details(loc, body)
    db.add(loc)
    db.flush()
    db.refresh(loc)
    audit(db, ctx, "create", "location", loc.id, after={"name": loc.name, "account_id": a.id, **snapshot(loc, DETAIL_FIELDS)})
    return S.location(loc)


@router.patch("/locations/{lid}")
def patch_location(lid: uuid.UUID, body: LocationPatch, response: Response, version: int | None = Depends(if_match),
                   ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    loc = _location(db, lid)
    check_version(loc, version)
    fields = ("name",) + DETAIL_FIELDS
    before = snapshot(loc, fields)
    if body.name is not None:
        loc.name = _check_loc_name(db, loc.account_id, body.name, exclude=loc.id)
    _apply_details(loc, body)
    bump(loc, ctx.id)
    audit(db, ctx, "update", "location", loc.id, before, snapshot(loc, fields))
    db.flush()
    etag(response, loc)
    return S.location(loc, A.current_of(db, loc.id))


class FieldDetails(BaseModel):
    locationStatus: Literal["Not Started", "Scheduled", "Contacted", "Follow Up", "No Vendor"] | None = None
    address: str | None = Field(default=None, max_length=300)
    contactName: str | None = Field(default=None, max_length=150)
    contactPhone: str | None = Field(default=None, max_length=40)
    locationNotes: str | None = None


@router.patch("/locations/{lid}/field-details")
def patch_field_details(lid: uuid.UUID, body: FieldDetails, response: Response, version: int | None = Depends(if_match),
                        ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-LOC-03: assigned agents edit status, address, contact, phone and notes with no approval step (D13)."""
    loc = _location(db, lid)
    if not ctx.is_admin:
        la = A.current_of(db, loc.id)
        if not la or ctx.id not in (la.primary_agent_id, la.secondary_agent_id):
            raise forbidden("This location isn't assigned to you.")
    check_version(loc, version)
    fields = ("location_status", "address", "contact_name", "contact_phone", "location_notes")
    before = snapshot(loc, fields)
    if body.locationStatus is not None:
        loc.location_status = body.locationStatus
    for src, dst in (("address", "address"), ("contactName", "contact_name"), ("contactPhone", "contact_phone"),
                     ("locationNotes", "location_notes")):
        v = getattr(body, src)
        if v is not None:
            setattr(loc, dst, v.strip() or None)
    bump(loc, ctx.id)
    audit(db, ctx, "update", "location_details", loc.id, before, snapshot(loc, fields))
    db.flush()
    etag(response, loc)
    return S.location(loc, A.current_of(db, loc.id))


@router.post("/locations/{lid}/disable")
def disable_location(lid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                     db: Session = Depends(get_db)):
    loc = _location(db, lid)
    check_version(loc, version)
    la = A.current_of(db, loc.id)
    if la:
        A.end(db, la, "location_disabled", ctx.id)
    loc.status = "Disabled"
    bump(loc, ctx.id)
    audit(db, ctx, "disable", "location", loc.id, after={"unassigned": bool(la)})
    db.flush()
    return S.location(loc)


@router.post("/locations/{lid}/enable")
def enable_location(lid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                    db: Session = Depends(get_db)):
    loc = _location(db, lid)
    check_version(loc, version)
    if loc.account.status != "Active":
        raise conflict(f'Enable the account "{loc.account.name}" first, from the Accounts page.', "ACCOUNT_DISABLED")
    loc.status = "Active"
    bump(loc, ctx.id)
    audit(db, ctx, "enable", "location", loc.id)
    db.flush()
    return S.location(loc)


@router.delete("/locations/{lid}")
def delete_location(lid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                    db: Session = Depends(get_db)):
    loc = _location(db, lid)
    check_version(loc, version)
    if _has_activity(db, [loc.id]):
        raise conflict(f"{loc.name} has logged activity history. Disable it instead to preserve reporting data.",
                       "HAS_ACTIVITY")
    la = A.current_of(db, loc.id)
    if la:
        A.end(db, la, "deleted", ctx.id)
    loc.deleted_at = clock.now()
    bump(loc, ctx.id)
    audit(db, ctx, "delete", "location", loc.id, before={"name": loc.name})
    return {"ok": True}


# ============================== Location Assignment ==============================
@router.get("/assignments")
def assignment_board(ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    """REQ-ASG-01: every location with its current assignment, window/last visit, target and status key."""
    locs = list(db.scalars(select(Location).where(Location.deleted_at.is_(None)).order_by(func.lower(Location.name))))
    cur = A.current_for(db)
    stats = LS.stats_for_assignments(db, list(cur.values()))
    users = _users_by_id(db, [x for a in cur.values() for x in (a.primary_agent_id, a.secondary_agent_id)])
    items = []
    for loc in locs:
        la = cur.get(loc.id)
        d = S.location(loc, la, users)
        if loc.status == "Disabled":
            d["statusKey"] = "disabled"
        elif not la:
            d["statusKey"] = "unassigned"
        else:
            info = LS.describe(la, stats.get(la.id))
            d["activity"] = info
            d["statusKey"] = info["badge"]
        items.append(d)
    return {"items": items, "nextCursor": None}


class AssignIn(BaseModel):
    locationIds: list[uuid.UUID] = Field(min_length=1, max_length=2000)
    primaryAgentId: uuid.UUID
    secondaryAgentId: uuid.UUID | None = None
    startDate: date
    endDate: date | None = None
    targetAp: Decimal | None = None
    targetEnrollments: int | None = None
    notes: str | None = None   # for the assigned agents; on a bulk assign, null keeps each location's notes


def _assignable(db: Session, uid: uuid.UUID, label: str) -> User:
    u = db.get(User, uid)
    if not u or u.deleted_at is not None or u.status != "Active" or u.role not in ("agent", "team_leader"):
        raise bad_request(f"{label} must be an active agent or team leader.", "NOT_ASSIGNABLE")  # REQ-ASG-03
    return u


@router.post("/assignments")
def assign(body: AssignIn, key: str | None = Depends(idempotency_key), ctx: Ctx = Depends(admin_only),
           db: Session = Depends(get_db)):
    """REQ-ASG-02: assign / reassign one or many locations. Bulk: blank targets keep each location's target."""
    prior = replay(db, ctx, "POST /assignments", key)
    if prior is not None:
        return prior
    primary = _assignable(db, body.primaryAgentId, "Primary agent")
    secondary = _assignable(db, body.secondaryAgentId, "Secondary agent") if body.secondaryAgentId else None
    if secondary and secondary.id == primary.id:
        raise bad_request("Primary and secondary agent must be different people.", "SAME_AGENT")
    days = int(config_value(db, "DEFAULT_ASSIGNMENT_DAYS", 21) or 21)
    end_date = body.endDate or (body.startDate + timedelta(days=days))
    if end_date < body.startDate:
        raise bad_request("End date must be on or after the start date.", "BAD_DATES")
    if body.targetAp is not None and body.targetAp <= 0:
        raise bad_request("Target AP must be greater than $0.", "BAD_TARGET")
    if body.targetEnrollments is not None and body.targetEnrollments <= 0:
        raise bad_request("Target Enrollments must be a whole number greater than 0.", "BAD_TARGET")
    bulk = len(body.locationIds) > 1
    done = []
    for lid in dict.fromkeys(body.locationIds):
        loc = _location(db, lid)
        if loc.status != "Active":
            raise bad_request(f"{loc.name} is disabled. Enable it in Locations first.", "LOCATION_DISABLED")
        la = A.current_of(db, loc.id)
        t_ap, t_en = body.targetAp, body.targetEnrollments
        notes = (body.notes or "").strip() or None
        if bulk and la:
            t_ap = la.target_ap if t_ap is None else t_ap
            t_en = la.target_enrollments if t_en is None else t_en
            notes = la.notes if body.notes is None else notes
        if la:
            A.end(db, la, "reassigned", ctx.id)
        new = LocationAssignment(location_id=loc.id, primary_agent_id=primary.id,
                                 secondary_agent_id=secondary.id if secondary else None,
                                 start_date=body.startDate, end_date=end_date, target_ap=t_ap, target_enrollments=t_en,
                                 notes=notes, is_current=True, created_by=ctx.id, updated_by=ctx.id)
        db.add(new)
        db.flush()
        audit(db, ctx, "assign", "location", loc.id, before=S.assignment(la), after=S.assignment(new))
        done.append(str(new.id))
    result = {"assigned": len(done), "assignmentIds": done}
    remember(db, ctx, "POST /assignments", key, result)
    return result


@router.delete("/assignments/{aid}")
def unassign(aid: uuid.UUID, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    la = db.get(LocationAssignment, aid)
    if not la or not la.is_current:
        raise not_found("Assignment")
    A.end(db, la, "unassigned", ctx.id)
    audit(db, ctx, "unassign", "location", la.location_id, before=S.assignment(la))
    return {"ok": True}
