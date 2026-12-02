"""Per-location activity facts for current assignments: last visit, AP, target progress, badge (REQ-RULE-01/02)."""
from __future__ import annotations

import uuid
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session

from .. import clock
from ..domain import rules as R
from ..models import ActivityEntry, LocationAssignment


def stats_for_assignments(db: Session, assignments: list[LocationAssignment]) -> dict[uuid.UUID, dict]:
    """Keyed by assignment id: {byAgent: {agent_id: {...}}, combined: {...}}. Counts entries inside the window."""
    if not assignments:
        return {}
    ids = [a.id for a in assignments]
    q = (select(LocationAssignment.id, ActivityEntry.agent_id,
                func.count(ActivityEntry.id), func.max(ActivityEntry.entry_date),
                func.coalesce(func.sum(case((ActivityEntry.status == "Enrolled", ActivityEntry.total_ap), else_=0)), 0),
                func.count(case((ActivityEntry.status == "Enrolled", 1))))
         .join(ActivityEntry, and_(
             ActivityEntry.location_id == LocationAssignment.location_id,
             or_(ActivityEntry.agent_id == LocationAssignment.primary_agent_id,
                 ActivityEntry.agent_id == LocationAssignment.secondary_agent_id),
             ActivityEntry.entry_date >= LocationAssignment.start_date,
             ActivityEntry.entry_date <= LocationAssignment.end_date,
             ActivityEntry.deleted_at.is_(None)))
         .where(LocationAssignment.id.in_(ids))
         .group_by(LocationAssignment.id, ActivityEntry.agent_id))
    out: dict[uuid.UUID, dict] = defaultdict(lambda: {"byAgent": {}})
    for aid, agent, n, last, ap, enrolled in db.execute(q):
        out[aid]["byAgent"][agent] = {"seen": n, "lastVisit": last, "ap": Decimal(ap), "enrolled": enrolled}
    return out


def describe(la: LocationAssignment, st: dict | None, viewer: uuid.UUID | None = None) -> dict:
    """Badge and progress. `viewer` narrows 'worked' to one agent (My Locations); otherwise both agents."""
    today = clock.today()
    by = (st or {}).get("byAgent", {})
    agents = [viewer] if viewer else [la.primary_agent_id, la.secondary_agent_id]
    mine = [by[a] for a in agents if a in by]
    seen = sum(x["seen"] for x in mine)
    last = max((x["lastVisit"] for x in mine), default=None)
    ap_mine = sum((x["ap"] for x in mine), Decimal("0"))
    # Target progress always counts both agents (REQ-RULE-02)
    all_ap = sum((x["ap"] for x in by.values()), Decimal("0"))
    all_enrolled = sum(x["enrolled"] for x in by.values())
    badge = R.location_badge(la.end_date, seen > 0, today)
    return {
        "badge": badge, "seen": seen, "lastVisit": last.isoformat() if last else None, "ap": float(ap_mine),
        "daysLeft": (la.end_date - today).days,
        "progress": R.target_progress(la.target_ap, la.target_enrollments, all_ap, all_enrolled),
    }
