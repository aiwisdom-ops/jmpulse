"""Teams, Regions and Configuration (PRD §4.12-4.14)."""
from __future__ import annotations

import re
import uuid

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import Ctx, admin_only, audit, bump, check_version, current, etag, if_match, snapshot
from ..domain import rules as R
from ..errors import bad_request, conflict, forbidden, not_found
from ..models import Account, ConfigSetting, Location, LocationAssignment, Region, Team, User, team_region
from ..services import metrics as MX
from ..services import serialize as S

router = APIRouter(tags=["org"])


# ============================== Regions ==============================
def _region(db: Session, rid: uuid.UUID) -> Region:
    r = db.get(Region, rid)
    if not r or r.deleted_at is not None:
        raise not_found("Region")
    return r


def region_usage(db: Session, rid: uuid.UUID) -> dict:
    n = lambda model: db.scalar(select(func.count(model.id)).where(model.region_id == rid, model.deleted_at.is_(None)))
    teams = db.scalar(select(func.count(Team.id)).join(team_region, team_region.c.team_id == Team.id)
                      .where(team_region.c.region_id == rid, Team.deleted_at.is_(None)))
    return {"teams": teams, "accounts": n(Account), "locations": n(Location)}


@router.get("/regions")
def list_regions(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-REG-04: every region dropdown reads this list, sorted by name."""
    rows = list(db.scalars(select(Region).where(Region.deleted_at.is_(None)).order_by(func.lower(Region.name))))
    items = []
    for r in rows:
        d = S.region(r)
        if ctx.is_admin:
            d["usage"] = region_usage(db, r.id)
        items.append(d)
    return {"items": items, "nextCursor": None}


@router.get("/regions/{rid}/usage")
def get_usage(rid: uuid.UUID, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    _region(db, rid)
    return region_usage(db, rid)


class RegionIn(BaseModel):
    code: str
    name: str


def _validate_region(db: Session, body: RegionIn, exclude: uuid.UUID | None = None) -> tuple[str, str]:
    code = body.code.strip().upper()
    name = re.sub(r"\s+", " ", body.name.strip())
    if not code:
        raise bad_request("Enter a region code.")
    if not re.fullmatch(r"[A-Z0-9]{1,10}", code):
        raise bad_request("The region code can only use letters and numbers (up to 10).", "BAD_REGION_CODE")
    if not name:
        raise bad_request("Enter a region name.")
    base = select(Region.id).where(Region.deleted_at.is_(None))
    if exclude:
        base = base.where(Region.id != exclude)
    if db.scalar(base.where(Region.code == code)):
        raise conflict(f"Another region already uses the code {code}.", "REGION_CODE_TAKEN")
    if db.scalar(base.where(func.lower(Region.name) == name.lower())):
        raise conflict("A region with this name already exists.", "REGION_NAME_TAKEN")
    return code, name


@router.post("/regions", status_code=201)
def create_region(body: RegionIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    code, name = _validate_region(db, body)
    r = Region(code=code, name=name, created_by=ctx.id, updated_by=ctx.id)
    db.add(r)
    db.flush()
    audit(db, ctx, "create", "region", r.id, after={"code": code, "name": name})
    return S.region(r)


@router.patch("/regions/{rid}")
def patch_region(rid: uuid.UUID, body: RegionIn, response: Response, version: int | None = Depends(if_match),
                 ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    r = _region(db, rid)
    check_version(r, version)
    before = snapshot(r, ("code", "name"))
    r.code, r.name = _validate_region(db, body, exclude=r.id)
    bump(r, ctx.id)
    audit(db, ctx, "update", "region", r.id, before, snapshot(r, ("code", "name")))
    db.flush()
    etag(response, r)
    return {**S.region(r), "usage": region_usage(db, r.id)}


@router.delete("/regions/{rid}")
def delete_region(rid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                  db: Session = Depends(get_db)):
    r = _region(db, rid)
    check_version(r, version)
    u = region_usage(db, rid)
    if any(u.values()):
        parts = [f"{v} {k[:-1] if v == 1 else k}" for k, v in u.items() if v]
        raise conflict(f"{r.name} is used by {', '.join(parts)}. Move them to another region before deleting it.",
                       "REGION_IN_USE", usage=u)
    r.deleted_at = clock.now()
    bump(r, ctx.id)
    audit(db, ctx, "delete", "region", r.id, before=snapshot(r, ("code", "name")))
    return {"ok": True}


# ============================== Teams ==============================
def _team(db: Session, tid: uuid.UUID) -> Team:
    t = db.get(Team, tid)
    if not t or t.deleted_at is not None:
        raise not_found("Team")
    return t


def _members(db: Session, tid: uuid.UUID) -> list[User]:
    return list(db.scalars(select(User).where(User.team_id == tid, User.deleted_at.is_(None))
                           .order_by(func.lower(User.name))))


def team_payload(db: Session, t: Team, ap_by_team: dict | None = None) -> dict:
    members = [u for u in _members(db, t.id) if u.status == "Active" and u.role != "admin"]
    leaders = [u for u in members if u.role == "team_leader"]
    ids = [u.id for u in members]
    locs = 0
    if ids:
        from sqlalchemy import or_
        locs = db.scalar(select(func.count(func.distinct(LocationAssignment.location_id))).where(
            LocationAssignment.is_current.is_(True),
            or_(LocationAssignment.primary_agent_id.in_(ids), LocationAssignment.secondary_agent_id.in_(ids))))
    ap = (ap_by_team or {}).get(t.id)
    return {**S.team(t), "leaders": [S.user_ref(u) for u in leaders], "memberCount": len(members),
            "assignedLocations": locs or 0, "totalAp30d": float(ap.total_ap) if ap else 0.0}


@router.get("/teams")
def list_teams(regionId: uuid.UUID | None = None, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    q = select(Team).where(Team.deleted_at.is_(None))
    if not ctx.is_admin:
        q = q.where(Team.id == ctx.team_id)
    if regionId:
        q = q.where(Team.id.in_(select(team_region.c.team_id).where(team_region.c.region_id == regionId)))
    rows = list(db.scalars(q.order_by(func.lower(Team.name))))
    if not ctx.is_admin:
        return {"items": [S.team(t) for t in rows], "nextCursor": None}
    ap = MX.grouped(db, MX.Filter(*R.date_range("month", clock.today())), "team")
    return {"items": [team_payload(db, t, ap) for t in rows], "nextCursor": None}


class TeamIn(BaseModel):
    name: str
    regionIds: list[uuid.UUID]


class TeamPatch(BaseModel):
    name: str | None = None
    regionIds: list[uuid.UUID] | None = None
    leaderId: uuid.UUID | None = None
    setLeader: bool = False   # true → apply leaderId (null clears all leaders)


def _team_regions(db: Session, ids: list[uuid.UUID]) -> list[Region]:
    """A team works in one or more regions."""
    ids = list(dict.fromkeys(ids))
    if not ids:
        raise bad_request("Choose at least one region for the team.", "REGION_REQUIRED")
    return [_region(db, i) for i in ids]


def _team_snapshot(t: Team) -> dict:
    return {"name": t.name, "region_ids": sorted(str(i) for i in t.region_ids)}


def _check_team_name(db: Session, name: str, exclude: uuid.UUID | None = None) -> str:
    name = name.strip()
    if not name:
        raise bad_request("Enter a team name.")
    q = select(Team.id).where(func.lower(Team.name) == name.lower(), Team.deleted_at.is_(None))
    if exclude:
        q = q.where(Team.id != exclude)
    if db.scalar(q):
        raise conflict("A team with this name already exists.", "TEAM_NAME_TAKEN")
    return name


@router.post("/teams", status_code=201)
def create_team(body: TeamIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    if not db.scalar(select(func.count(Region.id)).where(Region.deleted_at.is_(None))):
        raise bad_request("Add a region on Accounts & Assignment › Regions first.", "NO_REGIONS")
    regions = _team_regions(db, body.regionIds)
    t = Team(name=_check_team_name(db, body.name), regions=regions, created_by=ctx.id, updated_by=ctx.id)
    db.add(t)
    db.flush()
    db.refresh(t)
    audit(db, ctx, "create", "team", t.id, after=_team_snapshot(t))
    return team_payload(db, t)


@router.patch("/teams/{tid}")
def patch_team(tid: uuid.UUID, body: TeamPatch, response: Response, version: int | None = Depends(if_match),
               ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    t = _team(db, tid)
    check_version(t, version)
    before = _team_snapshot(t)
    if body.name is not None:
        t.name = _check_team_name(db, body.name, exclude=t.id)
    if body.regionIds is not None:
        t.regions = _team_regions(db, body.regionIds)   # members' regions follow automatically (derived, REQ-TEAM-03)
    if body.setLeader:
        members = [u for u in _members(db, t.id) if u.role != "admin"]
        if body.leaderId and body.leaderId not in {u.id for u in members}:
            raise bad_request("The team leader must be a member of the team.", "LEADER_NOT_MEMBER")
        # REQ-ROLE-06: assigning a new leader demotes the previous leader(s) of that team.
        for u in members:
            new_role = "team_leader" if u.id == body.leaderId else ("agent" if u.role == "team_leader" else u.role)
            if new_role != u.role:
                audit(db, ctx, "update", "user", u.id, {"role": u.role}, {"role": new_role})
                u.role = new_role
                bump(u, ctx.id)
    bump(t, ctx.id)
    audit(db, ctx, "update", "team", t.id, before, _team_snapshot(t))
    db.flush()
    db.refresh(t)
    etag(response, t)
    return team_payload(db, t)


@router.delete("/teams/{tid}")
def delete_team(tid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                db: Session = Depends(get_db)):
    t = _team(db, tid)
    check_version(t, version)
    n = len([u for u in _members(db, t.id)])
    if n:
        raise conflict(f"Move {t.name}'s {n} member{'s' if n != 1 else ''} to other teams before deleting it.",
                       "TEAM_HAS_MEMBERS", members=n)
    t.deleted_at = clock.now()
    bump(t, ctx.id)
    audit(db, ctx, "delete", "team", t.id, before={"name": t.name})
    return {"ok": True}


# ============================== Configuration ==============================
KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]*$")


def _validate_value(value_type: str, value: str, key: str) -> str:
    value = value.strip()
    if value == "":
        raise bad_request("Enter a value.")
    if value_type == "number":
        try:
            ok = float(value) > 0
        except ValueError:
            ok = False
        if not ok:
            raise bad_request("Enter a number greater than 0.", "BAD_CONFIG_VALUE")
    if value_type == "boolean" and value.lower() not in {"true", "false"}:
        raise bad_request("Enter true or false.", "BAD_CONFIG_VALUE")
    return value


@router.get("/config")
def list_config(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    rows = list(db.scalars(select(ConfigSetting).where(ConfigSetting.deleted_at.is_(None))
                           .order_by(ConfigSetting.is_system.desc(), ConfigSetting.key)))
    if not ctx.is_admin:  # field users only need system values (e.g. PPI_GOAL)
        rows = [r for r in rows if r.is_system]
    return {"items": [S.config(r) for r in rows], "nextCursor": None}


class ConfigIn(BaseModel):
    key: str
    value: str
    description: str = ""


class ConfigPatch(BaseModel):
    key: str | None = None
    value: str | None = None
    description: str | None = None


def _cfg(db: Session, key: str) -> ConfigSetting:
    c = db.scalar(select(ConfigSetting).where(ConfigSetting.key == key.upper(), ConfigSetting.deleted_at.is_(None)))
    if not c:
        raise not_found("Setting")
    return c


@router.post("/config", status_code=201)
def create_config(body: ConfigIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    key = body.key.strip().upper()
    if not key or len(key) > 50 or not KEY_RE.match(key):
        raise bad_request("Keys use capital letters, numbers and underscores, and start with a letter.", "BAD_CONFIG_KEY")
    if db.scalar(select(ConfigSetting.id).where(ConfigSetting.key == key, ConfigSetting.deleted_at.is_(None))):
        raise conflict(f"The key {key} already exists.", "CONFIG_KEY_TAKEN")
    c = ConfigSetting(key=key, value=_validate_value("string", body.value, key), description=body.description.strip()[:200],
                      is_system=False, value_type="string", created_by=ctx.id, updated_by=ctx.id)
    db.add(c)
    db.flush()
    audit(db, ctx, "create", "config", key, after={"value": c.value, "description": c.description})
    return S.config(c)


@router.patch("/config/{key}")
def patch_config(key: str, body: ConfigPatch, response: Response, version: int | None = Depends(if_match),
                 ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    c = _cfg(db, key)
    check_version(c, version)
    before = snapshot(c, ("key", "value", "description"))
    if body.key is not None and body.key.strip().upper() != c.key:
        if c.is_system:
            raise forbidden("System keys can't be renamed.", "SYSTEM_KEY")
        nk = body.key.strip().upper()
        if not KEY_RE.match(nk) or len(nk) > 50:
            raise bad_request("Keys use capital letters, numbers and underscores, and start with a letter.", "BAD_CONFIG_KEY")
        if db.scalar(select(ConfigSetting.id).where(ConfigSetting.key == nk, ConfigSetting.deleted_at.is_(None))):
            raise conflict(f"The key {nk} already exists.", "CONFIG_KEY_TAKEN")
        c.key = nk
    if body.value is not None:
        c.value = _validate_value(c.value_type, body.value, c.key)
    if body.description is not None:
        c.description = body.description.strip()[:200]
    bump(c, ctx.id)
    audit(db, ctx, "update", "config", c.key, before, snapshot(c, ("key", "value", "description")))  # REQ-CFG-03
    db.flush()
    etag(response, c)
    return S.config(c)


@router.delete("/config/{key}")
def delete_config(key: str, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                  db: Session = Depends(get_db)):
    c = _cfg(db, key)
    check_version(c, version)
    if c.is_system:
        raise forbidden("System settings can't be deleted.", "SYSTEM_KEY")
    c.deleted_at = clock.now()
    bump(c, ctx.id)
    audit(db, ctx, "delete", "config", c.key, before=snapshot(c, ("key", "value", "description")))
    return {"ok": True}
