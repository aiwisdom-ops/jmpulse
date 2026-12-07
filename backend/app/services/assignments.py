"""Location assignment history. Rows are never overwritten: changes end the current row and add a new one."""
from __future__ import annotations

import uuid
from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import clock
from ..models import LocationAssignment


def current_for(db: Session, location_ids: list[uuid.UUID] | None = None) -> dict[uuid.UUID, LocationAssignment]:
    q = select(LocationAssignment).where(LocationAssignment.is_current.is_(True))
    if location_ids is not None:
        if not location_ids:
            return {}
        q = q.where(LocationAssignment.location_id.in_(location_ids))
    return {a.location_id: a for a in db.scalars(q)}


def current_of(db: Session, location_id: uuid.UUID) -> LocationAssignment | None:
    return db.scalar(select(LocationAssignment).where(LocationAssignment.location_id == location_id,
                                                      LocationAssignment.is_current.is_(True)))


def for_agent(db: Session, user_id: uuid.UUID) -> list[LocationAssignment]:
    return list(db.scalars(select(LocationAssignment).where(
        LocationAssignment.is_current.is_(True),
        or_(LocationAssignment.primary_agent_id == user_id, LocationAssignment.secondary_agent_id == user_id))))


def end(db: Session, la: LocationAssignment, reason: str, actor: uuid.UUID | None) -> None:
    la.is_current = False
    la.ended_at = clock.now()
    la.ended_reason = reason
    la.version += 1
    la.updated_by = actor
    db.flush()  # free the "one current row per location" slot before inserting a replacement


def replace(db: Session, la: LocationAssignment, reason: str, actor: uuid.UUID | None, **changes) -> LocationAssignment:
    """End `la` and add a new current row carrying `changes` (history kept)."""
    end(db, la, reason, actor)
    fields = dict(location_id=la.location_id, primary_agent_id=la.primary_agent_id,
                  secondary_agent_id=la.secondary_agent_id, start_date=la.start_date, end_date=la.end_date,
                  target_ap=la.target_ap, target_enrollments=la.target_enrollments, notes=la.notes)
    fields.update(changes)
    new = LocationAssignment(**fields, is_current=True, created_by=actor, updated_by=actor)
    db.add(new)
    db.flush()
    return new


def assigned_on(db: Session, location_id: uuid.UUID, user_id: uuid.UUID, on: date) -> bool:
    """Was the location assigned to this user (primary or secondary) on that date? Uses history rows."""
    ended_day = func.date(func.timezone(clock.tz().key, LocationAssignment.ended_at))
    q = select(LocationAssignment.id).where(
        LocationAssignment.location_id == location_id,
        or_(LocationAssignment.primary_agent_id == user_id, LocationAssignment.secondary_agent_id == user_id),
        LocationAssignment.start_date <= on, LocationAssignment.end_date >= on,
        # A row ended early (reassigned, unassigned, disabled) only covers dates up to the day it ended.
        or_(LocationAssignment.is_current.is_(True), ended_day >= on),
    ).limit(1)
    return db.scalar(q) is not None


def disable_agent_effects(db: Session, user_id: uuid.UUID, actor: uuid.UUID | None, apply: bool) -> dict:
    """REQ-USR-06: primary+secondary → secondary promoted; primary alone → unassigned; secondary → removed."""
    promoted = unassigned = removed = 0
    for la in for_agent(db, user_id):
        if la.secondary_agent_id == user_id:
            removed += 1
            if apply:
                replace(db, la, "agent_disabled", actor, secondary_agent_id=None)
        elif la.secondary_agent_id:
            promoted += 1
            if apply:
                replace(db, la, "agent_disabled", actor, primary_agent_id=la.secondary_agent_id, secondary_agent_id=None)
        else:
            unassigned += 1
            if apply:
                end(db, la, "agent_disabled", actor)
    return {"promoted": promoted, "unassigned": unassigned, "removedAsSecondary": removed}
