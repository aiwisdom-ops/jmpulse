"""Request dependencies: authentication, role checks, CSRF header, optimistic locking, pagination, audit."""
from __future__ import annotations

import base64
import json
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Callable, Iterable

from fastapi import Depends, Header, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import clock
from .config import CLIENT_HEADER, SESSION_COOKIE
from .db import get_db
from .errors import ApiError, forbidden
from .models import AuditLog, ConfigSetting, Credential, IdempotencyRecord, User, UserSession
from .security import token_hash

UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


@dataclass
class Ctx:
    """The authenticated caller."""
    user: User
    session: UserSession
    password_status: str
    request_id: str | None

    @property
    def id(self) -> uuid.UUID:
        return self.user.id

    @property
    def role(self) -> str:
        return self.user.role

    @property
    def is_admin(self) -> bool:
        return self.user.role == "admin"

    @property
    def is_leader(self) -> bool:
        return self.user.role == "team_leader"

    @property
    def team_id(self) -> uuid.UUID | None:
        return self.user.team_id


def current(request: Request, db: Session = Depends(get_db)) -> Ctx:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise ApiError(401, "UNAUTHENTICATED", "Please sign in.")
    now = clock.now()
    sess = db.scalar(select(UserSession).where(UserSession.token_hash == token_hash(token)))
    if not sess or sess.revoked_at is not None or sess.expires_at <= now:
        raise ApiError(401, "UNAUTHENTICATED", "Your session has ended. Please sign in again.")
    user = db.get(User, sess.user_id)
    # REQ-ROLE-03: a Disabled user cannot use any existing session.
    if not user or user.status != "Active" or user.deleted_at is not None:
        sess.revoked_at = now
        raise ApiError(401, "UNAUTHENTICATED", "Your session has ended. Please sign in again.")
    if request.method in UNSAFE and request.headers.get(CLIENT_HEADER) != "web":
        raise ApiError(403, "CSRF", "Missing client header.")
    if (now - sess.last_seen_at) > timedelta(minutes=5):
        sess.last_seen_at = now
    cred = db.get(Credential, user.id)
    ctx = Ctx(user=user, session=sess, password_status=cred.password_status if cred else "default",
              request_id=getattr(request.state, "request_id", None))
    # REQ-AUTH-07: forced change on first sign-in. Until changed, only auth endpoints are reachable.
    path = request.url.path
    if ctx.password_status != "changed" and not (path.startswith("/api/v1/auth/") or path.startswith("/api/v1/me/")):
        raise ApiError(403, "PASSWORD_CHANGE_REQUIRED", "Please change your password before continuing.")
    return ctx


def require(*roles: str) -> Callable[..., Ctx]:
    def dep(ctx: Ctx = Depends(current)) -> Ctx:
        if ctx.role not in roles:
            raise forbidden()
        return ctx
    return dep


admin_only = require("admin")
field_only = require("agent", "team_leader")


# ---------------- Optimistic locking (REQ-API-01) ----------------
def if_match(if_match: str | None = Header(default=None, alias="If-Match")) -> int | None:
    if if_match is None:
        return None
    v = if_match.strip().strip('W/').strip('"')
    try:
        return int(v)
    except ValueError:
        raise ApiError(400, "BAD_IF_MATCH", "If-Match must be the record version number.")


def check_version(obj: Any, expected: int | None) -> None:
    if expected is not None and getattr(obj, "version", None) != expected:
        raise ApiError(409, "STALE_VERSION", "Someone else changed this record. Reload to see the latest version.",
                       currentVersion=getattr(obj, "version", None))


def bump(obj: Any, actor: uuid.UUID | None) -> None:
    obj.version = (obj.version or 0) + 1
    if hasattr(obj, "updated_by"):
        obj.updated_by = actor


def etag(response: Response, obj: Any) -> None:
    if getattr(obj, "version", None) is not None:
        response.headers["ETag"] = f'"{obj.version}"'


# ---------------- Pagination: {items, nextCursor} ----------------
@dataclass
class Page:
    offset: int
    limit: int


def page(cursor: str | None = None, limit: int = 50) -> Page:
    limit = max(1, min(200, limit))
    offset = 0
    if cursor:
        try:
            offset = int(json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())["o"])
        except Exception:
            raise ApiError(400, "BAD_CURSOR", "Invalid cursor.")
    return Page(offset, limit)


def paged(items: list, pg: Page, has_more: bool) -> dict:
    nxt = base64.urlsafe_b64encode(json.dumps({"o": pg.offset + pg.limit}).encode()).decode() if has_more else None
    return {"items": items, "nextCursor": nxt}


def slice_page(rows: list, pg: Page, mapper: Callable[[Any], Any] = lambda x: x) -> dict:
    window = rows[pg.offset: pg.offset + pg.limit + 1]
    return paged([mapper(r) for r in window[: pg.limit]], pg, len(window) > pg.limit)


# ---------------- Audit (append-only) ----------------
def audit(db: Session, ctx: Ctx | None, action: str, entity: str, entity_id: Any,
          before: dict | None = None, after: dict | None = None) -> None:
    db.add(AuditLog(actor_id=ctx.id if ctx else None, action=action, entity=entity,
                    entity_id=str(entity_id) if entity_id is not None else None,
                    before=_jsonable(before), after=_jsonable(after), request_id=ctx.request_id if ctx else None,
                    created_by=ctx.id if ctx else None))


def _jsonable(d: dict | None) -> dict | None:
    if d is None:
        return None
    return json.loads(json.dumps(d, default=str))


def snapshot(obj: Any, fields: Iterable[str]) -> dict:
    return {f: getattr(obj, f) for f in fields}


# ---------------- Configuration lookups ----------------
def config_value(db: Session, key: str, default: Any = None) -> Any:
    row = db.scalar(select(ConfigSetting).where(ConfigSetting.key == key, ConfigSetting.deleted_at.is_(None)))
    if not row or row.value == "":
        return default
    if row.value_type == "number":
        try:
            return float(row.value)
        except ValueError:
            return default
    if row.value_type == "boolean":
        return row.value.strip().lower() in {"true", "1", "yes"}
    return row.value


# ---------------- Idempotency-Key (REQ-API-02) ----------------
def idempotency_key(key: str | None = Header(default=None, alias="Idempotency-Key")) -> str | None:
    if key is not None and not (1 <= len(key) <= 100):
        raise ApiError(400, "BAD_IDEMPOTENCY_KEY", "Idempotency-Key must be 1-100 characters.")
    return key


def replay(db: Session, ctx: Ctx, endpoint: str, key: str | None) -> dict | None:
    if not key:
        return None
    rec = db.get(IdempotencyRecord, {"key": key, "user_id": ctx.id, "endpoint": endpoint})
    return rec.response_body if rec else None


def remember(db: Session, ctx: Ctx, endpoint: str, key: str | None, body: dict, status: int = 200) -> None:
    if key:
        db.add(IdempotencyRecord(key=key, user_id=ctx.id, endpoint=endpoint, status_code=status,
                                 response_body=_jsonable(body)))
