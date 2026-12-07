"""Calendar with assigned work (PRD §4.6, §5.6)."""
from __future__ import annotations

import uuid
from datetime import date, time, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import Ctx, audit, bump, check_version, current, etag, if_match
from ..domain import rules as R
from ..errors import bad_request, forbidden, not_found
from ..models import AssignmentAck, CalendarEvent, EventAttendee, Holiday, Location, Team, User
from ..services import assignments as A
from ..services import serialize as S

router = APIRouter(tags=["calendar"])

TYPES = {
    "enrollment": "Enrollment", "followup": "Follow-Up", "sitevisit": "Site Visit", "meeting": "Team Meeting",
    "training": "Training", "timeoff": "Time Off", "other": "Other", "holiday": "Holiday",
}
WORK = set(R.WORK_TYPES)


def personal_types(ctx: Ctx) -> list[str]:
    """REQ-CAL-04 / §2: Add Event types by role."""
    if ctx.is_admin:
        return ["training", "meeting", "timeoff", "other"]
    if ctx.is_leader:
        return ["meeting", "timeoff", "other"]
    return ["followup", "sitevisit", "timeoff", "other"]


# ---------------- Permissions ----------------
def in_scope(ctx: Ctx, ev: CalendarEvent) -> bool:
    ids = ev.user_ids
    if ctx.is_admin or ev.team_id is None or ctx.id in ids:
        return True
    if ev.team_id != ctx.team_id:
        return False
    return True if ctx.is_leader else not ids


def can_edit(ctx: Ctx, ev: CalendarEvent, assigner_role: str | None) -> bool:
    if ctx.is_admin:
        return True
    if ctx.is_leader:
        return ev.team_id == ctx.team_id and assigner_role != "admin"
    return ev.created_by == ctx.id and not ev.assigned_by


def can_complete(ctx: Ctx, ev: CalendarEvent, assigner_role: str | None) -> bool:
    if not ev.status:
        return False
    return ctx.id in ev.user_ids or can_edit(ctx, ev, assigner_role) or (ctx.is_leader and ev.team_id == ctx.team_id)


def _acked(db: Session, user_id: uuid.UUID, ids: list[uuid.UUID]) -> set[uuid.UUID]:
    if not ids:
        return set()
    return set(db.scalars(select(AssignmentAck.event_id).where(AssignmentAck.user_id == user_id,
                                                               AssignmentAck.event_id.in_(ids))))


def _is_new(ctx: Ctx, ev: CalendarEvent, acked: set) -> bool:
    return R.is_new_assignment(user_id=ctx.id, assigned_by=ev.assigned_by, assigned_at=ev.assigned_at,
                               event_end=ev.end_date or ev.event_date, status=ev.status, acknowledged=ev.id in acked,
                               now=clock.now(), today=clock.today(), attendee_ids=ev.user_ids)


def payload(db: Session, ctx: Ctx, ev: CalendarEvent, users: dict, locs: dict, teams: dict, acked: set) -> dict:
    assigner = users.get(ev.assigned_by)
    loc = locs.get(ev.location_id)
    team = teams.get(ev.team_id)
    today = clock.today()
    return {
        "id": str(ev.id), "type": ev.type, "typeLabel": TYPES[ev.type], "title": ev.title,
        "date": ev.event_date.isoformat(), "endDate": S.iso(ev.end_date), "allDay": ev.all_day,
        "start": S.iso(ev.start_time), "end": S.iso(ev.end_time),
        "teamId": S.sid(ev.team_id), "teamName": team.name if team else None,
        "locationId": S.sid(ev.location_id),
        "location": None if not loc else {"id": str(loc.id), "name": loc.name, "address": loc.address,
                                          "accountName": loc.account.name},
        "notes": ev.notes, "status": ev.status, "interviews": ev.interviews,
        "interviewCount": R.interviews_for_event(ev.type, ev.interviews),
        "assignedBy": S.sid(ev.assigned_by), "assignedByName": assigner.name if assigner else None,
        "assignedAt": S.iso(ev.assigned_at), "createdBy": S.sid(ev.created_by),
        "userIds": [str(u) for u in ev.user_ids],
        "attendees": [{"id": str(u), "name": getattr(users.get(u), "name", None),
                       "role": getattr(users.get(u), "role", None)} for u in ev.user_ids],
        "isNew": (not ctx.is_admin) and _is_new(ctx, ev, acked),
        "isOverdue": R.is_overdue(ev.status, ev.event_date, ev.end_date, today),
        "canEdit": can_edit(ctx, ev, getattr(assigner, "role", None)),
        "canComplete": can_complete(ctx, ev, getattr(assigner, "role", None)),
        "readOnly": False, "version": ev.version,
    }


def _lookups(db: Session, evs: list[CalendarEvent]) -> tuple[dict, dict, dict]:
    uids = {u for e in evs for u in e.user_ids} | {e.assigned_by for e in evs if e.assigned_by}
    lids = {e.location_id for e in evs if e.location_id}
    tids = {e.team_id for e in evs if e.team_id}
    users = {u.id: u for u in db.scalars(select(User).where(User.id.in_(uids)))} if uids else {}
    locs = {l.id: l for l in db.scalars(select(Location).where(Location.id.in_(lids)))} if lids else {}
    teams = {t.id: t for t in db.scalars(select(Team).where(Team.id.in_(tids)))} if tids else {}
    return users, locs, teams


def _events_between(db: Session, start: date, end: date) -> list[CalendarEvent]:
    return list(db.scalars(select(CalendarEvent).where(
        CalendarEvent.deleted_at.is_(None), CalendarEvent.event_date <= end,
        func.coalesce(CalendarEvent.end_date, CalendarEvent.event_date) >= start)))


def visible(db: Session, ctx: Ctx, start: date, end: date, team_id: uuid.UUID | None, user_id: uuid.UUID | None,
            types: set[str] | None) -> list[CalendarEvent]:
    member = db.get(User, user_id) if user_id else None
    if user_id and (not member or (not ctx.is_admin and member.team_id != ctx.team_id)):
        raise forbidden("You can only see your own team's calendar.")
    if team_id and not ctx.is_admin and team_id != ctx.team_id:
        raise forbidden("You can only see your own team's calendar.")
    if ctx.role == "agent" and user_id and user_id != ctx.id:
        raise forbidden("You can only see your own calendar.")
    out = []
    for ev in _events_between(db, start, end):
        if not in_scope(ctx, ev) or (types and ev.type not in types):
            continue
        if team_id and ev.team_id is not None and ev.team_id != team_id and not (not ctx.is_admin and ctx.id in ev.user_ids):
            continue
        if member:
            if ev.user_ids:
                if member.id not in ev.user_ids:
                    continue
            elif not (ev.team_id is None or ev.team_id == member.team_id):
                continue
        out.append(ev)
    return out


def _holidays(db: Session, start: date, end: date) -> list[dict]:
    rows = db.scalars(select(Holiday).where(Holiday.date >= start, Holiday.date <= end).order_by(Holiday.date))
    return [{"id": f"hol_{h.date.isoformat()}", "type": "holiday", "typeLabel": "Holiday", "title": h.name,
             "date": h.date.isoformat(), "endDate": None, "allDay": True, "start": None, "end": None,
             "teamId": None, "teamName": None, "locationId": None, "location": None, "notes": "US national holiday",
             "status": None, "interviews": None, "interviewCount": 0, "assignedBy": None, "assignedByName": None,
             "assignedAt": None, "createdBy": None, "userIds": [], "attendees": [], "isNew": False,
             "isOverdue": False, "canEdit": False, "canComplete": False, "readOnly": True, "version": 0} for h in rows]


def _parse_types(types: str | None) -> set[str] | None:
    if not types:
        return None
    return {t for t in types.split(",") if t in TYPES}


@router.get("/events")
def list_events(start: date = Query(alias="from"), end: date = Query(alias="to"), teamId: uuid.UUID | None = None,
                userId: uuid.UUID | None = None, types: str | None = None,
                ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """GET merges holidays (read-only for everyone, REQ-ROLE-08)."""
    if end < start or (end - start).days > 120:
        raise bad_request("Choose a range of up to 120 days.")
    tset = _parse_types(types)
    evs = visible(db, ctx, start, end, teamId, userId, tset)
    users, locs, teams = _lookups(db, evs)
    acked = _acked(db, ctx.id, [e.id for e in evs])
    items = [payload(db, ctx, e, users, locs, teams, acked) for e in evs]
    if tset is None or "holiday" in tset:
        items += _holidays(db, start, end)
    items.sort(key=lambda x: (x["date"], not x["allDay"], x["start"] or "", x["title"]))
    today = clock.today()
    # REQ-CAL-03 summary for the visible period (formula: domain.interviews_for_event)
    in_period = [e for e in evs]
    work = [e for e in in_period if e.type in WORK]
    summary = {
        "interviewsScheduled": sum(R.interviews_for_event(e.type, e.interviews) for e in in_period),
        "interviewsCompleted": sum(R.interviews_for_event(e.type, e.interviews) for e in in_period if e.status == "Completed"),
        "assignedWork": len(work), "completed": sum(1 for e in work if e.status == "Completed"),
        "timeOff": sum(1 for e in in_period if e.type == "timeoff"),
    }
    # Overdue counts every visible overdue item, not only those in the period (as the mockup does).
    overdue_pool = visible(db, ctx, today - timedelta(days=120), today, teamId, userId, tset)
    summary["overdue"] = sum(1 for e in overdue_pool if R.is_overdue(e.status, e.event_date, e.end_date, today))
    return {"items": items, "summary": summary, "personalTypes": personal_types(ctx),
            "weekNumber": R.week_number(start),
            "canAssign": ctx.is_admin or ctx.is_leader}


@router.get("/events/{eid}")
def get_event(eid: uuid.UUID, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ev = _event(db, eid)
    if not in_scope(ctx, ev):
        raise forbidden()
    users, locs, teams = _lookups(db, [ev])
    return payload(db, ctx, ev, users, locs, teams, _acked(db, ctx.id, [ev.id]))


def _event(db: Session, eid: uuid.UUID) -> CalendarEvent:
    ev = db.get(CalendarEvent, eid)
    if not ev or ev.deleted_at is not None:
        raise not_found("Event")
    return ev


class EventIn(BaseModel):
    mode: Literal["event", "assign"] = "event"
    type: Literal["enrollment", "followup", "sitevisit", "meeting", "training", "timeoff", "other"]
    title: str | None = Field(default=None, max_length=200)
    date: date
    endDate: date | None = None
    start: time | None = None
    end: time | None = None
    # assign mode
    agentId: uuid.UUID | None = None
    secondAgentId: uuid.UUID | None = None
    interviews: int | None = None
    # event mode: "company" | "team:<id>" | "user:<id>"
    who: str | None = None
    locationId: uuid.UUID | None = None
    notes: str | None = None


def _assignable_by(ctx: Ctx, u: User | None) -> bool:
    if not u or u.deleted_at is not None or u.role not in ("agent", "team_leader") or u.status != "Active":
        return False
    return ctx.is_admin or (ctx.is_leader and u.team_id == ctx.team_id)


def _apply(db: Session, ctx: Ctx, ev: CalendarEvent, body: EventIn, prev_ids: list[uuid.UUID] | None) -> None:
    t = body.type
    orig_type = ev.type if prev_ids is not None else None
    # Any event can span several days: date is the first day, endDate the last (same start/end time each day).
    last = body.endDate or body.date
    if last < body.date:
        raise bad_request("The last day must be on or after the first day.", "BAD_DATES")
    if (last - body.date).days > 90:
        raise bad_request("An event can span up to 90 days.", "BAD_DATES")
    end_date = last if last != body.date else None
    if t == "timeoff":
        ev.event_date, ev.end_date, ev.all_day, ev.start_time, ev.end_time = body.date, end_date, True, None, None
    else:
        if not body.start or not body.end:
            raise bad_request("Choose a start and end time.", "TIMES_REQUIRED")
        if body.end <= body.start:
            raise bad_request("The end time must be after the start time.", "BAD_TIMES")
        ev.event_date, ev.end_date, ev.all_day, ev.start_time, ev.end_time = body.date, end_date, False, body.start, body.end
    ev.type = t
    ev.notes = (body.notes or "").strip() or None

    if body.mode == "assign":
        if not (ctx.is_admin or ctx.is_leader):
            raise forbidden("Only admins and team leaders can assign work.")
        # Site visits are no longer offered when assigning work; existing ones can still be edited.
        if t not in WORK or (t == "sitevisit" and orig_type != "sitevisit"):
            raise bad_request("Assigned work is an enrollment or a follow-up.", "BAD_TYPE")
        a1 = db.get(User, body.agentId) if body.agentId else None
        if not a1:
            raise bad_request("Choose the agent to assign this work to.", "AGENT_REQUIRED")
        if not _assignable_by(ctx, a1):
            raise forbidden("You can assign work to members of your team only.", "NOT_YOUR_TEAM")
        loc = db.get(Location, body.locationId) if body.locationId else None
        if not loc and t != "followup":
            raise bad_request("Choose the location where the work happens.", "LOCATION_REQUIRED")
        ids = [a1.id]
        if t == "enrollment":
            if not body.interviews or body.interviews < 1:
                raise bad_request("Enter how many interviews are scheduled for this session (1 or more).", "INTERVIEWS_REQUIRED")
            ev.interviews = body.interviews
            if body.secondAgentId and body.secondAgentId != a1.id:
                a2 = db.get(User, body.secondAgentId)
                if not _assignable_by(ctx, a2):
                    raise forbidden("You can assign work to members of your team only.", "NOT_YOUR_TEAM")
                ids.append(a2.id)
        else:
            ev.interviews = None
        ev.team_id = a1.team_id
        ev.location_id = loc.id if loc else None
        label = {"enrollment": "Enrollment session", "followup": "Follow-up visit", "sitevisit": "Site visit"}[t]
        keep = ev.title if (t == "followup" and (ev.title or "").startswith("Follow-up:")) else None
        ev.title = keep or (f"{label} — {loc.name}" if loc else label)
        ev.assigned_by = ev.assigned_by or ctx.id
        # REQ-CAL-08: a new assignment, or a change of agent, alerts the agent again.
        if prev_ids is None or ev.assigned_at is None or prev_ids != ids:
            ev.assigned_at = clock.now()
        ev.status = ev.status or "Assigned"
        _set_attendees(ev, ids, ctx)
        return

    # Personal / team events
    allowed = personal_types(ctx)
    if t not in allowed and t != orig_type:
        raise forbidden("You can't add that kind of event.", "TYPE_NOT_ALLOWED")
    who = body.who or f"user:{ctx.id}"
    if ctx.role == "agent":
        who = f"user:{ctx.id}"
    if who == "company":
        # Company-wide events (no team, no attendees) show on everyone's calendar.
        if not (ctx.is_admin and t in ("training", "other")):
            raise forbidden("Only admins can add company-wide training or other events.")
        ev.team_id, ids = None, []
    elif who.startswith("team:"):
        tid = uuid.UUID(who[5:])
        if not (ctx.is_admin or (ctx.is_leader and tid == ctx.team_id)) or t not in ("meeting", "training", "other"):
            raise forbidden("You can't add events for that team.")
        if not db.get(Team, tid):
            raise bad_request("Unknown team.")
        ev.team_id, ids = tid, []
    elif who.startswith("user:"):
        u = db.get(User, uuid.UUID(who[5:]))
        if not u or (u.id != ctx.id and not _assignable_by(ctx, u)):
            raise forbidden("You can add events for yourself or your team only.")
        ev.team_id, ids = u.team_id, [u.id]
    else:
        raise bad_request("Choose who the event is for.")
    if t in ("followup", "sitevisit"):
        loc = db.get(Location, body.locationId) if body.locationId else None
        if not loc and t == "sitevisit":
            raise bad_request("Choose the location you are visiting.", "LOCATION_REQUIRED")
        ev.location_id = loc.id if loc else None
        ev.title = ("Follow-up visit" if t == "followup" else "Site visit") + (f" — {loc.name}" if loc else "")
        ev.status = ev.status or "Assigned"
        ev.interviews = None
    else:
        title = (body.title or "").strip()
        if not title and t == "timeoff" and ids:
            title = "Out of office — " + db.get(User, ids[0]).name
        if not title:
            raise bad_request("Give the event a title.", "TITLE_REQUIRED")
        ev.title, ev.location_id, ev.status, ev.interviews = title, None, None, None
    _set_attendees(ev, ids, ctx)


def _set_attendees(ev: CalendarEvent, ids: list[uuid.UUID], ctx: Ctx) -> None:
    if ev.user_ids == ids:
        return
    ev.attendees.clear()
    for i, uid in enumerate(ids):
        ev.attendees.append(EventAttendee(user_id=uid, role="primary" if i == 0 else "secondary", created_by=ctx.id))


@router.post("/events", status_code=201)
def create_event(body: EventIn, response: Response, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ev = CalendarEvent(created_by=ctx.id, updated_by=ctx.id, attendees=[])
    _apply(db, ctx, ev, body, None)
    db.add(ev)
    db.flush()
    if ev.assigned_by:
        audit(db, ctx, "assign_work", "calendar_event", ev.id, after={"type": ev.type, "userIds": ev.user_ids,
                                                                      "date": ev.event_date})
    db.refresh(ev)
    etag(response, ev)
    users, locs, teams = _lookups(db, [ev])
    return payload(db, ctx, ev, users, locs, teams, set())


@router.patch("/events/{eid}")
def patch_event(eid: uuid.UUID, body: EventIn, response: Response, version: int | None = Depends(if_match),
                ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ev = _event(db, eid)
    assigner = db.get(User, ev.assigned_by) if ev.assigned_by else None
    if not in_scope(ctx, ev) or not can_edit(ctx, ev, getattr(assigner, "role", None)):
        raise forbidden("You can't change this event.")
    check_version(ev, version)
    prev = list(ev.user_ids)
    if ev.assigned_by and body.mode != "assign" and (ctx.is_admin or ctx.is_leader):
        body.mode = "assign"
    _apply(db, ctx, ev, body, prev)
    bump(ev, ctx.id)
    if ev.assigned_by:
        audit(db, ctx, "update_assigned_work", "calendar_event", ev.id, {"userIds": prev}, {"userIds": ev.user_ids})
    db.flush()
    db.refresh(ev)
    etag(response, ev)
    users, locs, teams = _lookups(db, [ev])
    return payload(db, ctx, ev, users, locs, teams, _acked(db, ctx.id, [ev.id]))


@router.delete("/events/{eid}")
def delete_event(eid: uuid.UUID, version: int | None = Depends(if_match), ctx: Ctx = Depends(current),
                 db: Session = Depends(get_db)):
    ev = _event(db, eid)
    assigner = db.get(User, ev.assigned_by) if ev.assigned_by else None
    if not in_scope(ctx, ev) or not can_edit(ctx, ev, getattr(assigner, "role", None)):
        raise forbidden("You can't delete this event.")
    check_version(ev, version)
    ev.deleted_at = clock.now()
    bump(ev, ctx.id)
    if ev.assigned_by:
        audit(db, ctx, "delete_assigned_work", "calendar_event", ev.id)
    return {"ok": True}


class CompleteIn(BaseModel):
    completed: bool = True


@router.post("/events/{eid}/complete")
def complete_event(eid: uuid.UUID, body: CompleteIn = CompleteIn(), version: int | None = Depends(if_match),
                   ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ev = _event(db, eid)
    assigner = db.get(User, ev.assigned_by) if ev.assigned_by else None
    if not in_scope(ctx, ev) or not can_complete(ctx, ev, getattr(assigner, "role", None)):
        raise forbidden("You can't mark this complete.")
    check_version(ev, version)
    ev.status = "Completed" if body.completed else "Assigned"
    bump(ev, ctx.id)
    if ctx.id in ev.user_ids and not db.get(AssignmentAck, {"user_id": ctx.id, "event_id": ev.id}):
        db.add(AssignmentAck(user_id=ctx.id, event_id=ev.id))
    db.flush()
    users, locs, teams = _lookups(db, [ev])
    return payload(db, ctx, ev, users, locs, teams, {ev.id})


# ---------------- Assigned work and acknowledgements ----------------
def assigned_work(db: Session, ctx: Ctx) -> list[CalendarEvent]:
    """Open work someone else assigned to this user (including overdue)."""
    q = (select(CalendarEvent).join(EventAttendee, EventAttendee.event_id == CalendarEvent.id)
         .where(EventAttendee.user_id == ctx.id, CalendarEvent.deleted_at.is_(None),
                CalendarEvent.assigned_by.is_not(None), CalendarEvent.assigned_by != ctx.id,
                CalendarEvent.status == "Assigned")
         .order_by(CalendarEvent.event_date, CalendarEvent.start_time))
    return list(db.scalars(q))


@router.get("/me/assigned-work")
def my_assigned_work(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-ADASH-02/03 and the sidebar badge (REQ-CAL-07)."""
    if ctx.is_admin:
        return {"items": [], "newItems": [], "newCount": 0}
    evs = assigned_work(db, ctx)
    users, locs, teams = _lookups(db, evs)
    acked = _acked(db, ctx.id, [e.id for e in evs])
    items = [payload(db, ctx, e, users, locs, teams, acked) for e in evs]
    new = [i for i in items if i["isNew"]]
    return {"items": items, "newItems": new, "newCount": len(new)}


class AckIn(BaseModel):
    eventIds: list[uuid.UUID] = []


@router.post("/assignments/ack")
def acknowledge(body: AckIn, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """'Got it' acknowledges all new assignments when eventIds is empty; opening an event acknowledges it."""
    ids = body.eventIds or [e.id for e in assigned_work(db, ctx)]
    have = _acked(db, ctx.id, ids)
    for i in ids:
        if i not in have:
            db.add(AssignmentAck(user_id=ctx.id, event_id=i))
    return {"acknowledged": len(ids)}


@router.get("/calendar/location-options")
def location_options(agentId: uuid.UUID, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-CAL-05: the agent's assigned locations first, then others in the agent's team's regions."""
    agent = db.get(User, agentId)
    if not agent or (agent.id != ctx.id and not _assignable_by(ctx, agent)):
        raise forbidden()
    mine_ids = {la.location_id for la in A.for_agent(db, agent.id)}
    rows = list(db.scalars(select(Location).where(Location.deleted_at.is_(None), Location.status == "Active",
                                                  (Location.id.in_(mine_ids)) | (Location.region_id.in_(agent.region_ids)))
                           .order_by(func.lower(Location.name))))
    to = lambda l: {"id": str(l.id), "name": l.name, "accountName": l.account.name, "address": l.address}
    return {"assigned": [to(l) for l in rows if l.id in mine_ids],
            "region": [to(l) for l in rows if l.id not in mine_ids],
            "regionName": agent.region_names, "agentName": agent.name}
