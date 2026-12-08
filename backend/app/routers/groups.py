"""Accounts & Assignment › Groups: admins review the new groups agents add.

Confirming a group creates a location for it on the Referral account (the account is created on first use) and
assigns that location to the agent who added the group. Rejecting keeps the group, with the admin's reason."""
from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import Ctx, admin_only, audit, bump, check_version, config_value, etag, if_match
from ..errors import bad_request, conflict, not_found
from ..models import Account, Location, LocationAssignment, PdaFormat, Prospect, Region, User
from ..services import serialize as S

router = APIRouter(tags=["groups"])
REFERRAL_ACCOUNT = "Referral"


def _group(db: Session, pid: uuid.UUID) -> Prospect:
    p = db.get(Prospect, pid)
    if not p or p.deleted_at is not None:
        raise not_found("Group")
    return p


def _row(db: Session, p: Prospect, users: dict[uuid.UUID, User]) -> dict:
    d = S.prospect(p, users.get(p.agent_id))
    agent = users.get(p.agent_id)
    reviewer = users.get(p.reviewed_by) if p.reviewed_by else None
    loc = db.get(Location, p.location_id) if p.location_id else None
    d.update(agentEmail=agent.email if agent else None, agentStatus=agent.status if agent else None,
             teamName=agent.team.name if agent and agent.team else None,
             reviewedByName=reviewer.name if reviewer else None,
             locationName=loc.name if loc else None, accountName=loc.account.name if loc else None)
    return d


def _users(db: Session, ps: list[Prospect]) -> dict[uuid.UUID, User]:
    ids = {i for p in ps for i in (p.agent_id, p.reviewed_by) if i}
    return {u.id: u for u in db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}


@router.get("/groups")
def list_groups(status: Literal["Pending", "Confirmed", "Rejected"] | None = None, ctx: Ctx = Depends(admin_only),
                db: Session = Depends(get_db)):
    """Every group agents have added, newest first, with counts by review status."""
    q = select(Prospect).where(Prospect.deleted_at.is_(None))
    if status:
        q = q.where(Prospect.review_status == status)
    rows = list(db.scalars(q.order_by(Prospect.created_at.desc())))
    users = _users(db, rows)
    counts = dict(db.execute(select(Prospect.review_status, func.count()).where(Prospect.deleted_at.is_(None))
                             .group_by(Prospect.review_status)).all())
    return {"items": [_row(db, p, users) for p in rows], "nextCursor": None,
            "counts": {k: counts.get(k, 0) for k in ("Pending", "Confirmed", "Rejected")}}


@router.get("/groups/pending-count")
def pending_count(ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    """For the sidebar badge."""
    return {"pending": db.scalar(select(func.count(Prospect.id)).where(Prospect.deleted_at.is_(None),
                                                                       Prospect.review_status == "Pending"))}


def _referral_account(db: Session, ctx: Ctx, agent: User | None) -> Account:
    a = db.scalar(select(Account).where(func.lower(Account.name) == REFERRAL_ACCOUNT.lower(),
                                        Account.deleted_at.is_(None)))
    if a:
        if a.status != "Active":
            raise conflict(f"The {REFERRAL_ACCOUNT} account is disabled. Enable it on Accounts first.",
                           "REFERRAL_ACCOUNT_DISABLED")
        return a
    # First use: one Referral account, in the region of the agent's team (an admin can change it on Accounts).
    region_id = agent.region_ids[0] if agent and agent.region_ids else db.scalar(
        select(Region.id).where(Region.deleted_at.is_(None)).order_by(Region.name).limit(1))
    if not region_id:
        raise bad_request("Add a region on Accounts & Assignment › Regions first.", "NO_REGIONS")
    fmt = db.scalar(select(PdaFormat).where(PdaFormat.code == "Generic"))
    a = Account(name=REFERRAL_ACCOUNT, type="Other", region_id=region_id, pda_format_id=fmt.id, status="Active",
                created_by=ctx.id, updated_by=ctx.id)
    db.add(a)
    db.flush()
    audit(db, ctx, "create", "account", a.id, after={"name": a.name, "type": a.type, "region_id": region_id,
                                                     "reason": "first confirmed group"})
    return a


class ConfirmIn(BaseModel):
    locationName: str | None = Field(default=None, max_length=200)  # defaults to the business name


@router.post("/groups/{pid}/confirm")
def confirm_group(pid: uuid.UUID, body: ConfirmIn, response: Response, version: int | None = Depends(if_match),
                  ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    p = _group(db, pid)
    check_version(p, version)
    if p.review_status == "Confirmed":
        raise conflict("This group is already confirmed.", "ALREADY_CONFIRMED")
    agent = db.get(User, p.agent_id)
    account = _referral_account(db, ctx, agent)
    name = (body.locationName or p.business).strip()
    if not name:
        raise bad_request("Enter a name for the location.")
    if db.scalar(select(Location.id).where(Location.account_id == account.id, func.lower(Location.name) == name.lower(),
                                           Location.deleted_at.is_(None))):
        raise conflict(f"The {account.name} account already has a location called {name}. Use a different name.",
                       "LOCATION_NAME_TAKEN")
    loc = Location(account_id=account.id, name=name, region_id=account.region_id, status="Active",
                   address=p.location, contact_name=p.contact_name, contact_phone=p.phone, contact_email=p.email,
                   total_staff=p.employees, location_notes=p.notes, created_by=ctx.id, updated_by=ctx.id)
    db.add(loc)
    db.flush()
    audit(db, ctx, "create", "location", loc.id, after={"name": loc.name, "account_id": account.id,
                                                        "from_group": str(p.id)})
    assigned = False
    if agent and agent.deleted_at is None and agent.status == "Active" and agent.role in ("agent", "team_leader"):
        today = clock.today()
        days = int(config_value(db, "DEFAULT_ASSIGNMENT_DAYS", 21) or 21)
        la = LocationAssignment(location_id=loc.id, primary_agent_id=agent.id, start_date=today,
                                end_date=today + timedelta(days=days), is_current=True,
                                created_by=ctx.id, updated_by=ctx.id)
        db.add(la)
        db.flush()
        audit(db, ctx, "assign", "location", loc.id, after=S.assignment(la))
        assigned = True
    before = {"review_status": p.review_status}
    p.review_status, p.reviewed_by, p.reviewed_at, p.review_note = "Confirmed", ctx.id, clock.now(), None
    p.location_id = loc.id
    bump(p, ctx.id)
    audit(db, ctx, "confirm", "group", p.id, before, {"review_status": "Confirmed", "location_id": loc.id,
                                                      "assigned_to": agent.id if assigned else None})
    db.flush()
    db.refresh(p)
    etag(response, p)
    return {"group": _row(db, p, _users(db, [p])), "assigned": assigned}


class RejectIn(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)


@router.post("/groups/{pid}/reject")
def reject_group(pid: uuid.UUID, body: RejectIn, response: Response, version: int | None = Depends(if_match),
                 ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    p = _group(db, pid)
    check_version(p, version)
    if p.review_status != "Pending":
        raise conflict(f"Only pending groups can be rejected. This one is {p.review_status.lower()}.", "NOT_PENDING")
    p.review_status, p.reviewed_by, p.reviewed_at = "Rejected", ctx.id, clock.now()
    p.review_note = (body.reason or "").strip() or None
    bump(p, ctx.id)
    audit(db, ctx, "reject", "group", p.id, {"review_status": "Pending"},
          {"review_status": "Rejected", "reason": p.review_note})
    db.flush()
    db.refresh(p)
    etag(response, p)
    return {"group": _row(db, p, _users(db, [p]))}
