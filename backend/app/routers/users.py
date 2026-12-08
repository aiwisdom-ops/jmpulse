"""Management › Agents (PRD §4.11) and the default password (REQ-AUTH-06)."""
from __future__ import annotations

import re
import uuid
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel
from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import (Ctx, admin_only, audit, bump, check_version, current, etag, if_match, page, slice_page,
                    snapshot)
from ..domain.rules import password_problem, valid_email
from ..errors import ApiError, bad_request, conflict, forbidden, not_found
from ..models import AuthSetting, Credential, Team, User, UserSession
from ..security import hash_password
from ..services import assignments as A
from ..services import goals as G
from ..services import serialize as S

router = APIRouter(tags=["users"])
ROLES = ("agent", "team_leader", "admin")
DETAIL_FIELDS = ("chubb_writing_number", "nlg_writing_number", "fl_215_license_number", "npn", "cell_phone",
                 "address_line1", "address_line2", "city", "state", "zip", "ltc_certificate_number")
USER_FIELDS = ("name", "email", "role", "team_id", "status", *DETAIL_FIELDS)


def _status_map(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    return {c.user_id: c.password_status for c in db.scalars(select(Credential).where(Credential.user_id.in_(ids)))}


def _active_admins(db: Session) -> int:
    return db.scalar(select(func.count(User.id)).where(User.role == "admin", User.status == "Active",
                                                       User.deleted_at.is_(None)))


def _get(db: Session, user_id: uuid.UUID) -> User:
    u = db.get(User, user_id)
    if not u or u.deleted_at is not None:
        raise not_found("User")
    return u


def _email_taken(db: Session, email: str, exclude: uuid.UUID | None = None) -> bool:
    q = select(User.id).where(func.lower(User.email) == email.lower(), User.deleted_at.is_(None))
    if exclude:
        q = q.where(User.id != exclude)
    return db.scalar(q) is not None


def _team(db: Session, team_id) -> Team:
    t = db.get(Team, team_id) if team_id else None
    if not t or t.deleted_at is not None:
        raise bad_request("Choose a team.", "TEAM_REQUIRED")
    return t


@router.get("/users")
def list_users(search: str | None = None, teamId: uuid.UUID | None = None,
               status: Literal["Active", "Disabled"] | None = None, role: str | None = None,
               cursor: str | None = None, limit: int = 200,
               ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    q = select(User).where(User.deleted_at.is_(None))
    if not ctx.is_admin:  # field users see their own team (names for calendars and filters)
        q = q.where(User.team_id == ctx.team_id)
        if teamId and teamId != ctx.team_id:
            raise forbidden("You can only see your own team.")
    if teamId:
        q = q.where(User.team_id == teamId)
    if status:
        q = q.where(User.status == status)
    if role:
        q = q.where(User.role == role)
    if search:
        like = f"%{search.lower()}%"
        q = q.where(or_(func.lower(User.name).like(like), func.lower(User.email).like(like)))
    rows = list(db.scalars(q.order_by(func.lower(User.name))))
    pg = page(cursor, limit)
    st = _status_map(db, [u.id for u in rows]) if ctx.is_admin else {}
    return slice_page(rows, pg, lambda u: S.user(u, st.get(u.id, "default") if ctx.is_admin else None,
                                                 private=ctx.is_admin))


@router.get("/users/summary")
def users_summary(ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    rows = list(db.execute(select(User.role, User.status, func.count()).where(User.deleted_at.is_(None))
                           .group_by(User.role, User.status)))
    c = lambda role=None, status=None: sum(n for r, s, n in rows if (role is None or r == role) and (status is None or s == status))
    return {"agents": c("agent", "Active"), "teamLeaders": c("team_leader", "Active"), "admins": c("admin", "Active"),
            "disabled": c(status="Disabled")}


@router.get("/users/{user_id}")
def get_user(user_id: uuid.UUID, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    u = _get(db, user_id)
    if not ctx.is_admin and u.team_id != ctx.team_id and u.id != ctx.id:
        raise forbidden()
    return S.user(u, _status_map(db, [u.id]).get(u.id, "default") if ctx.is_admin else None,
                  private=ctx.is_admin or u.id == ctx.id)


class AddressIn(BaseModel):
    line1: str | None = None
    line2: str | None = None
    city: str | None = None
    state: str | None = None
    zip: str | None = None


class DetailsIn(BaseModel):
    """Agent licensing and contact details. Every field is optional; a blank value clears it."""
    chubbWritingNumber: str | None = None
    nlgWritingNumber: str | None = None
    fl215LicenseNumber: str | None = None
    npn: str | None = None
    cellPhone: str | None = None
    address: AddressIn | None = None
    ltcCertificateNumber: str | None = None


def _clean(v: str | None, label: str, max_len: int) -> str | None:
    v = (v or "").strip()
    if len(v) > max_len:
        raise bad_request(f"{label} can be at most {max_len} characters.", "BAD_DETAILS")
    return v or None


def _apply_details(u: User, d: DetailsIn) -> None:
    """Validates and sets only the fields the client sent."""
    sent = d.model_fields_set
    for key, attr, label in (("chubbWritingNumber", "chubb_writing_number", "Chubb writing number"),
                             ("nlgWritingNumber", "nlg_writing_number", "National Life Group writing number"),
                             ("fl215LicenseNumber", "fl_215_license_number", "FL 2-15 license number"),
                             ("ltcCertificateNumber", "ltc_certificate_number", "Long Term Care certificate number")):
        if key in sent:
            setattr(u, attr, _clean(getattr(d, key), label, 30))
    if "npn" in sent:
        npn = _clean(d.npn, "NPN", 10)
        if npn and not re.fullmatch(r"\d{1,10}", npn):
            raise bad_request("The NPN is up to 10 digits.", "BAD_NPN")
        u.npn = npn
    if "cellPhone" in sent:
        phone = _clean(d.cellPhone, "Cell phone", 20)
        if phone:
            digits = re.sub(r"\D", "", phone)
            if len(digits) == 11 and digits.startswith("1"):
                digits = digits[1:]
            if len(digits) != 10:
                raise bad_request("Enter a 10-digit cell phone number.", "BAD_PHONE")
            phone = f"({digits[:3]}) {digits[3:6]}-{digits[6:]}"
        u.cell_phone = phone
    if "address" in sent and d.address is not None:
        a, asent = d.address, d.address.model_fields_set
        if "line1" in asent:
            u.address_line1 = _clean(a.line1, "Street address", 150)
        if "line2" in asent:
            u.address_line2 = _clean(a.line2, "Address line 2", 150)
        if "city" in asent:
            u.city = _clean(a.city, "City", 80)
        if "state" in asent:
            st = _clean(a.state, "State", 2)
            if st and not re.fullmatch(r"[A-Za-z]{2}", st):
                raise bad_request("Use the two-letter state code, such as FL.", "BAD_STATE")
            u.state = st.upper() if st else None
        if "zip" in asent:
            z = _clean(a.zip, "ZIP code", 10)
            if z and not re.fullmatch(r"\d{5}(-\d{4})?", z):
                raise bad_request("Enter a 5-digit ZIP code (or ZIP+4).", "BAD_ZIP")
            u.zip = z


class UserIn(BaseModel):
    name: str
    email: str
    role: Literal["agent", "team_leader", "admin"]
    teamId: uuid.UUID | None = None
    startDate: date | None = None
    password: str | None = None   # None → use the default password
    details: DetailsIn | None = None


@router.post("/users", status_code=201)
def create_user(body: UserIn, response: Response, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    name, email = body.name.strip(), body.email.strip()
    if not name:
        raise bad_request("Enter the person's full name.")
    if not valid_email(email):
        raise bad_request("Enter a valid email address.", "BAD_EMAIL")
    if _email_taken(db, email):
        raise conflict("Another user already has this email.", "EMAIL_TAKEN")
    team_id = None
    if body.role != "admin":
        team_id = _team(db, body.teamId).id
    if body.password is not None and password_problem(body.password):
        raise bad_request(password_problem(body.password), "WEAK_PASSWORD")
    n_before = G.field_user_count(db)
    u = User(name=name, email=email, role=body.role, team_id=team_id, status="Active",
             start_date=body.startDate or clock.today(), created_by=ctx.id, updated_by=ctx.id)
    if body.details:
        _apply_details(u, body.details)
    db.add(u)
    db.flush()
    G.adjust_for_change(db, n_before, 1 if G.is_field(u) else 0, ctx.id, ctx.request_id)
    if body.password:
        db.add(Credential(user_id=u.id, password_hash=hash_password(body.password), password_status="temporary",
                          created_by=ctx.id))
    else:
        db.add(Credential(user_id=u.id, password_status="default", created_by=ctx.id))
    audit(db, ctx, "create", "user", u.id, after=snapshot(u, USER_FIELDS))
    db.flush()
    db.refresh(u)
    etag(response, u)
    return S.user(u, "temporary" if body.password else "default", private=True)


class UserPatch(BaseModel):
    name: str | None = None
    email: str | None = None
    role: Literal["agent", "team_leader", "admin"] | None = None
    teamId: uuid.UUID | None = None
    details: DetailsIn | None = None


@router.patch("/users/{user_id}")
def patch_user(user_id: uuid.UUID, body: UserPatch, response: Response, version: int | None = Depends(if_match),
               ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    u = _get(db, user_id)
    check_version(u, version)
    before = snapshot(u, USER_FIELDS)
    was_field, n_before = G.is_field(u), G.field_user_count(db)
    if body.name is not None:
        if not body.name.strip():
            raise bad_request("Enter the person's full name.")
        u.name = body.name.strip()
    if body.email is not None:
        if not valid_email(body.email):
            raise bad_request("Enter a valid email address.", "BAD_EMAIL")
        if _email_taken(db, body.email.strip(), exclude=u.id):
            raise conflict("Another user already has this email.", "EMAIL_TAKEN")
        u.email = body.email.strip()
    new_role = body.role or u.role
    if new_role != u.role:
        if u.id == ctx.id:
            raise forbidden("You can't change your own role.", "SELF_ROLE")
        if u.role == "admin" and u.status == "Active" and _active_admins(db) <= 1:
            raise conflict("PULSE needs at least one active admin.", "LAST_ADMIN")
        if new_role == "admin":
            n = len(A.for_agent(db, u.id))
            if n:
                raise conflict(f"{u.name} is assigned to {n} location{'s' if n != 1 else ''}. Reassign "
                               f"{'them' if n != 1 else 'it'} on Location Assignment before making them an admin.",
                               "ASSIGNED_LOCATIONS", count=n)
    if new_role == "admin":
        u.team_id = None
    else:
        target_team = body.teamId or u.team_id
        u.team_id = _team(db, target_team).id
    u.role = new_role
    if body.details:
        _apply_details(u, body.details)
    bump(u, ctx.id)
    G.adjust_for_change(db, n_before, int(G.is_field(u)) - int(was_field), ctx.id, ctx.request_id)
    audit(db, ctx, "update", "user", u.id, before, snapshot(u, USER_FIELDS))
    db.flush()
    db.refresh(u)
    etag(response, u)
    return S.user(u, _status_map(db, [u.id]).get(u.id, "default"), private=True)


@router.post("/users/{user_id}/disable")
def disable_user(user_id: uuid.UUID, dryRun: bool = Query(False), version: int | None = Depends(if_match),
                 ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    """REQ-ROLE-03/04/05, REQ-USR-06. dryRun=true returns the location effects without applying them."""
    u = _get(db, user_id)
    check_version(u, version)
    if u.id == ctx.id:
        raise forbidden("You can't disable yourself.", "SELF_DISABLE")
    if u.role == "admin" and u.status == "Active" and _active_admins(db) <= 1:
        raise conflict("PULSE needs at least one active admin.", "LAST_ADMIN")
    effects = A.disable_agent_effects(db, u.id, ctx.id, apply=not dryRun)
    if dryRun:
        return {"effects": effects, "user": S.user(u)}
    before = snapshot(u, USER_FIELDS)
    was_field, n_before = G.is_field(u), G.field_user_count(db)
    u.status = "Disabled"
    bump(u, ctx.id)
    G.adjust_for_change(db, n_before, -int(was_field), ctx.id, ctx.request_id)
    # End all sessions immediately.
    db.execute(update(UserSession).where(UserSession.user_id == u.id, UserSession.revoked_at.is_(None))
               .values(revoked_at=clock.now()))
    audit(db, ctx, "disable", "user", u.id, before, {**snapshot(u, USER_FIELDS), "effects": effects})
    db.flush()
    return {"effects": effects, "user": S.user(u)}


@router.post("/users/{user_id}/enable")
def enable_user(user_id: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(admin_only),
                db: Session = Depends(get_db)):
    u = _get(db, user_id)
    check_version(u, version)
    was_field, n_before = G.is_field(u), G.field_user_count(db)
    u.status = "Active"
    bump(u, ctx.id)
    G.adjust_for_change(db, n_before, int(G.is_field(u)) - int(was_field), ctx.id, ctx.request_id)
    audit(db, ctx, "enable", "user", u.id)
    db.flush()
    return S.user(u)


class ResetIn(BaseModel):
    mode: Literal["default", "custom"]
    password: str | None = None


@router.post("/users/{user_id}/reset-password")
def reset_password(user_id: uuid.UUID, body: ResetIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    """REQ-USR-05: the old password stops working; the user must change it at next sign-in."""
    u = _get(db, user_id)
    if u.id == ctx.id:
        raise forbidden("Change your own password from the sidebar.", "SELF_RESET")
    cred = db.get(Credential, u.id) or Credential(user_id=u.id, created_by=ctx.id)
    if body.mode == "custom":
        problem = password_problem(body.password or "")
        if problem:
            raise bad_request(problem, "WEAK_PASSWORD")
        cred.password_hash, cred.password_status = hash_password(body.password), "temporary"
    else:
        cred.password_hash, cred.password_status = None, "default"
    cred.set_at, cred.updated_by = clock.now(), ctx.id
    db.add(cred)
    db.execute(update(UserSession).where(UserSession.user_id == u.id, UserSession.revoked_at.is_(None))
               .values(revoked_at=clock.now()))
    audit(db, ctx, "password_reset", "user", u.id, after={"mode": body.mode})
    db.flush()
    return {"passwordStatus": cred.password_status}


# ---------------- Default password ----------------
class DefaultPwIn(BaseModel):
    password: str


@router.get("/settings/default-password")
def get_default_password(ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    """Never returns the value; returns how many active users are still on it."""
    s = db.get(AuthSetting, 1)
    on_default = db.scalar(
        select(func.count(User.id)).select_from(User).outerjoin(Credential, Credential.user_id == User.id)
        .where(User.deleted_at.is_(None), User.status == "Active",
               or_(Credential.user_id.is_(None), Credential.password_status == "default")))
    return {"usersOnDefault": on_default, "setAt": S.iso(s.default_set_at) if s else None}


@router.put("/settings/default-password")
def put_default_password(body: DefaultPwIn, ctx: Ctx = Depends(admin_only), db: Session = Depends(get_db)):
    problem = password_problem(body.password)
    if problem:
        raise bad_request(problem, "WEAK_PASSWORD")
    s = db.get(AuthSetting, 1)
    if not s:
        s = AuthSetting(id=1, default_password_hash=hash_password(body.password), created_by=ctx.id)
        db.add(s)
    else:
        s.default_password_hash = hash_password(body.password)
        s.default_set_at = clock.now()
        bump(s, ctx.id)
    audit(db, ctx, "update", "default_password", 1)
    db.flush()
    return get_default_password(ctx, db)
