"""Reminder triggers (PRD §6). Each is logged once per trigger, target and user (REQ-NOT-01).
Text never includes employee PII (REQ-NOT-03): titles name locations and work types only."""
from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .. import clock
from ..domain import rules as R
from ..models import CalendarEvent, EventAttendee, Location, NotificationLog, User
from . import assignments as A
from . import metrics as MX


def _log(db: Session, user_id, trigger: str, target: str, title: str, body: str | None, url: str | None) -> None:
    stmt = insert(NotificationLog).values(user_id=user_id, trigger=trigger, target_id=target, channel="inapp",
                                          title=title[:200], body=(body or "")[:500], url=url)
    db.execute(stmt.on_conflict_do_nothing(index_elements=["user_id", "trigger", "target_id", "channel"]))


def new_group(db: Session, prospect_id, business: str, agent_name: str) -> None:
    """Tells every active admin, straight away, that an agent added a group to review."""
    for admin_id in db.scalars(select(User.id).where(User.role == "admin", User.status == "Active",
                                                     User.deleted_at.is_(None))):
        _log(db, admin_id, "new_group", str(prospect_id), f"New group to review: {business}",
             f"Added by {agent_name}", "/admin/groups")


def _when(ev: CalendarEvent) -> str:
    s = ev.event_date.strftime("%a %m/%d/%Y")
    return s + (f" at {ev.start_time.strftime('%I:%M %p').lstrip('0')}" if ev.start_time else "")


def evaluate_for(db: Session, user: User) -> None:
    now, today = clock.now(), clock.today()
    if user.role != "admin":
        q = (select(CalendarEvent).join(EventAttendee, EventAttendee.event_id == CalendarEvent.id)
             .where(EventAttendee.user_id == user.id, CalendarEvent.deleted_at.is_(None),
                    CalendarEvent.status == "Assigned", CalendarEvent.event_date >= today - timedelta(days=1)))
        for ev in db.scalars(q):
            if ev.assigned_by and ev.assigned_by != user.id and ev.assigned_at and ev.assigned_at >= now - timedelta(days=7):
                _log(db, user.id, "new_assignment", f"{ev.id}:{ev.assigned_at.isoformat()}", "New work assigned",
                     f"{ev.title} — {_when(ev)}", f"/calendar?ev={ev.id}")
            start = datetime.combine(ev.event_date, ev.start_time or datetime.min.time().replace(hour=8), clock.tz())
            if timedelta(0) < (start - now) <= timedelta(hours=24):
                _log(db, user.id, "work_soon", str(ev.id), f"Coming up: {ev.title}", _when(ev), f"/calendar?ev={ev.id}")
        for la in A.for_agent(db, user.id):
            days = (la.end_date - today).days
            if 0 <= days <= R.EXPIRING_SOON_DAYS:
                loc = db.get(Location, la.location_id)
                _log(db, user.id, "location_expiring", str(la.id), f"{loc.name}: window ends in {days} day{'s' if days != 1 else ''}",
                     "Log your visits before the assignment window closes.", "/my-locations")
    if user.role in ("admin", "team_leader"):
        idle = MX.unscheduled(db, None if user.role == "admin" else user.team_id, None, today)
        if idle:
            names = ", ".join(u.name for u in idle[:4]) + (f" and {len(idle) - 4} more" if len(idle) > 4 else "")
            _log(db, user.id, "unscheduled_agents", R.week_start(today).isoformat(),
                 f"{len(idle)} agent{' has' if len(idle) == 1 else 's have'} no work scheduled this week", names,
                 "/management")


def scan_all(db: Session) -> int:
    users = list(db.scalars(select(User).where(User.status == "Active", User.deleted_at.is_(None))))
    for u in users:
        evaluate_for(db, u)
    return len(users)
