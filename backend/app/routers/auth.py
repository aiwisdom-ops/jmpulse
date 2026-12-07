"""Sign-in, sessions and passwords (PRD §4.1)."""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..config import SESSION_COOKIE, get_settings
from ..db import get_db
from ..deps import Ctx, audit, current
from ..domain.rules import password_problem, week_label, week_number, week_start
from ..errors import ApiError, bad_request
from ..models import AuthSetting, Credential, LoginAttempt, User, UserPreference, UserSession
from ..security import burn_time, hash_password, new_session_token, verify_password
from ..services import serialize as S
from ..services.navigation import nav_for

router = APIRouter(prefix="/auth", tags=["auth"])

BAD_LOGIN = "That email and password don't match an active PULSE account."


class LoginIn(BaseModel):
    email: str
    password: str
    remember: bool = False   # "Keep me signed in on this device"


class ChangePasswordIn(BaseModel):
    currentPassword: str
    newPassword: str
    confirmPassword: str


def password_ok(db: Session, user_id, pw: str) -> bool:
    cred = db.get(Credential, user_id)
    if cred is None or cred.password_status == "default":
        setting = db.get(AuthSetting, 1)
        return bool(setting) and verify_password(setting.default_password_hash, pw)
    return verify_password(cred.password_hash, pw)


def _client_ip(request: Request) -> str | None:
    """The caller's IP for rate limiting. X-Forwarded-For is only trusted for the hops our own proxies add
    (PULSE_TRUSTED_PROXY_HOPS; CloudFront in AWS = 1): earlier entries are client-supplied and can be forged."""
    hops = get_settings().trusted_proxy_hops
    fwd = request.headers.get("x-forwarded-for")
    if hops > 0 and fwd:
        parts = [p.strip() for p in fwd.split(",") if p.strip()]
        if parts:
            return parts[-hops] if len(parts) >= hops else parts[0]
    return request.client.host if request.client else None


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    s = get_settings()
    now = clock.now()
    email = body.email.strip().lower()
    ip = _client_ip(request)

    # Rate limit per IP, and lockout after 10 failures in 15 minutes per account (REQ-AUTH-07).
    if ip:
        recent_ip = db.scalar(select(func.count(LoginAttempt.id)).where(
            LoginAttempt.ip == ip, LoginAttempt.at >= now - timedelta(minutes=1)))
        if recent_ip >= s.ip_rate_limit_per_minute:
            raise ApiError(429, "RATE_LIMITED", "Too many sign-in attempts. Wait a minute and try again.")
    failures = db.scalar(select(func.count(LoginAttempt.id)).where(
        func.lower(LoginAttempt.email) == email, LoginAttempt.success.is_(False),
        LoginAttempt.at >= now - timedelta(minutes=s.lockout_window_minutes)))
    if failures >= s.lockout_failures:
        db.add(LoginAttempt(email=email, ip=ip, success=False, at=now))
        db.commit()
        raise ApiError(423, "LOCKED_OUT", "Too many failed sign-ins. Try again in 15 minutes or ask an admin to reset your password.")

    user = db.scalar(select(User).where(func.lower(User.email) == email, User.deleted_at.is_(None)))
    ok = False
    if user is None:
        burn_time(body.password)
    elif user.status == "Active":
        ok = password_ok(db, user.id, body.password)
    else:
        burn_time(body.password)

    db.add(LoginAttempt(email=email, ip=ip, success=ok, at=now))
    if not ok:
        db.commit()
        raise ApiError(401, "BAD_CREDENTIALS", BAD_LOGIN)

    token, th = new_session_token()
    # Remembered: a persistent cookie for PULSE_REMEMBER_DAYS. Otherwise a browser-session cookie (gone when the
    # browser closes) that the server also ends after PULSE_SESSION_HOURS.
    lifetime = timedelta(days=s.remember_days) if body.remember else timedelta(hours=s.session_hours)
    db.add(UserSession(user_id=user.id, token_hash=th, expires_at=now + lifetime,
                       ip=ip, user_agent=(request.headers.get("user-agent") or "")[:300], created_by=user.id))
    response.set_cookie(SESSION_COOKIE, token, httponly=True, secure=s.cookie_secure, samesite="lax",
                        max_age=int(lifetime.total_seconds()) if body.remember else None, path="/")
    return me_payload(db, user)


@router.post("/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    from ..security import token_hash
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        sess = db.scalar(select(UserSession).where(UserSession.token_hash == token_hash(token)))
        if sess and not sess.revoked_at:
            sess.revoked_at = clock.now()
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


def me_payload(db: Session, user: User) -> dict:
    cred = db.get(Credential, user.id)
    status = cred.password_status if cred else "default"
    prefs = {p.key: p.value for p in db.scalars(select(UserPreference).where(UserPreference.user_id == user.id))}
    return {
        "user": S.user(user, status),
        "role": user.role,
        "team": S.team(user.team) if user.team else None,
        "passwordStatus": status,
        "mustChangePassword": status != "changed",
        "home": "/management" if user.role == "admin" else "/dashboard",
        "nav": nav_for(user.role),
        "preferences": prefs,
        "today": clock.today().isoformat(),
        "week": {"number": week_number(clock.today()), "label": week_label(clock.today()),
                 "start": week_start(clock.today()).isoformat()},
    }


@router.get("/me")
def me(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return me_payload(db, ctx.user)


@router.post("/change-password")
def change_password(body: ChangePasswordIn, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    if not password_ok(db, ctx.id, body.currentPassword):
        raise bad_request("Current password is incorrect.", "BAD_CURRENT_PASSWORD")
    problem = password_problem(body.newPassword)
    if problem:
        raise bad_request(problem, "WEAK_PASSWORD")
    if body.newPassword != body.confirmPassword:
        raise bad_request("New passwords do not match.", "PASSWORD_MISMATCH")
    if body.newPassword == body.currentPassword:
        raise bad_request("New password must be different from your current password.", "PASSWORD_REUSED")
    cred = db.get(Credential, ctx.id)
    if cred is None:
        cred = Credential(user_id=ctx.id, created_by=ctx.id)
        db.add(cred)
    cred.password_hash = hash_password(body.newPassword)
    cred.password_status = "changed"
    cred.set_at = clock.now()
    cred.updated_by = ctx.id
    cred.version = (cred.version or 0) + 1
    audit(db, ctx, "password_change", "user", ctx.id)
    db.flush()
    return me_payload(db, ctx.user)
