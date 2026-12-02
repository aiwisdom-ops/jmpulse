"""Holidays (read-only) and notifications (PRD §5.7, §6)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import Ctx, current
from ..models import Holiday, NotificationLog, PushSubscription
from ..services import notifications as N

router = APIRouter(tags=["misc"])


@router.get("/holidays")
def holidays(year: int | None = None, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    from datetime import date
    y = year or clock.today().year
    rows = db.scalars(select(Holiday).where(Holiday.date >= date(y, 1, 1), Holiday.date <= date(y, 12, 31))
                      .order_by(Holiday.date))
    return {"items": [{"date": h.date.isoformat(), "name": h.name, "source": h.source} for h in rows]}


@router.get("/notifications")
def notifications(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """In-app reminders for the caller. Evaluates triggers now (each sent at most once, REQ-NOT-01)."""
    N.evaluate_for(db, ctx.user)
    rows = db.scalars(select(NotificationLog).where(NotificationLog.user_id == ctx.id, NotificationLog.channel == "inapp")
                      .order_by(NotificationLog.sent_at.desc()).limit(50))
    return {"items": [{"id": str(n.id), "trigger": n.trigger, "title": n.title, "body": n.body, "url": n.url,
                       "sentAt": n.sent_at.isoformat(), "read": n.read_at is not None} for n in rows]}


class ReadIn(BaseModel):
    ids: list[str] = []


@router.post("/notifications/read")
def mark_read(body: ReadIn, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    q = select(NotificationLog).where(NotificationLog.user_id == ctx.id, NotificationLog.read_at.is_(None))
    for n in db.scalars(q):
        if not body.ids or str(n.id) in body.ids:
            n.read_at = clock.now()
    return {"ok": True}


class SubscribeIn(BaseModel):
    endpoint: str
    keys: dict


@router.post("/notifications/subscribe")
def subscribe(body: SubscribeIn, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Stores a Web Push subscription (REQ-NOT-02). Delivery needs VAPID keys configured on the worker."""
    sub = db.scalar(select(PushSubscription).where(PushSubscription.endpoint == body.endpoint))
    if not sub:
        sub = PushSubscription(user_id=ctx.id, endpoint=body.endpoint, created_by=ctx.id,
                               p256dh=body.keys.get("p256dh", ""), auth=body.keys.get("auth", ""))
        db.add(sub)
    else:
        sub.user_id, sub.p256dh, sub.auth = ctx.id, body.keys.get("p256dh", ""), body.keys.get("auth", "")
    return {"ok": True}
