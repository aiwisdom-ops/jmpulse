"""The signed-in user's own preferences and notification settings."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import Ctx, current
from ..errors import bad_request
from ..models import NotificationPreference, UserPreference

router = APIRouter(prefix="/me", tags=["me"])

ALLOWED = {
    "theme": {"light", "dark"},
    "calendarView": {"month", "week", "agenda"},
    "regionChartType": {"pie", "bar", "hbar"},
    "sidebarCollapsed": {"true", "false"},
}


class PrefIn(BaseModel):
    value: str = Field(max_length=200)


@router.put("/preferences/{key}")
def set_pref(key: str, body: PrefIn, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-UI-01 / REQ-CAL-01 / REQ-MDASH-05: UI choices remembered per user."""
    allowed = ALLOWED.get(key)
    if allowed is None and not key.startswith("navGroup."):
        raise bad_request("Unknown preference.")
    if allowed is not None and body.value not in allowed:
        raise bad_request("Invalid value for this preference.")
    pref = db.get(UserPreference, {"user_id": ctx.id, "key": key})
    if pref:
        pref.value = body.value
        pref.updated_by = ctx.id
    else:
        db.add(UserPreference(user_id=ctx.id, key=key, value=body.value, created_by=ctx.id))
    return {"key": key, "value": body.value}


class NotifPrefIn(BaseModel):
    pushEnabled: bool
    emailEnabled: bool


@router.get("/notification-preferences")
def get_notif(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    p = db.get(NotificationPreference, ctx.id)
    return {"pushEnabled": bool(p and p.push_enabled), "emailEnabled": bool(p and p.email_enabled)}


@router.put("/notification-preferences")
def put_notif(body: NotifPrefIn, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-NOT-02."""
    p = db.get(NotificationPreference, ctx.id)
    if not p:
        p = NotificationPreference(user_id=ctx.id, created_by=ctx.id)
        db.add(p)
    p.push_enabled, p.email_enabled = body.pushEnabled, body.emailEnabled
    return {"pushEnabled": p.push_enabled, "emailEnabled": p.email_enabled}
