"""Metrics repository: SQL aggregates feeding the domain formulas. Row scope is resolved here (REQ-ROLE-07)."""
from __future__ import annotations

import uuid
from dataclasses import dataclass, replace
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from .. import clock
from ..deps import Ctx, config_value
from ..domain import rules as R
from ..errors import ApiError, bad_request, forbidden
from . import goals as G
from ..models import Account, ActivityEntry, ActivityProductLine, CalendarEvent, EventAttendee, Team, User, WeeklyGoal


@dataclass(frozen=True)
class Filter:
    start: date
    end: date
    region_id: uuid.UUID | None = None
    team_id: uuid.UUID | None = None
    agent_id: uuid.UUID | None = None
    account_id: uuid.UUID | None = None
    location_id: uuid.UUID | None = None


def parse_uuid(v: str | None, name: str) -> uuid.UUID | None:
    if not v:
        return None
    try:
        return uuid.UUID(v)
    except ValueError:
        raise bad_request(f"{name} is not a valid id.")


def build_filter(range_key: str = "month", start: str | None = None, end: str | None = None, **ids) -> Filter:
    today = clock.today()
    try:
        s, e = R.date_range(range_key, today,
                            date.fromisoformat(start) if start else None, date.fromisoformat(end) if end else None)
    except ValueError as exc:
        raise bad_request(str(exc))
    return Filter(s, e, **{k: parse_uuid(v, k) for k, v in ids.items()})


def scoped(db: Session, ctx: Ctx, f: Filter) -> Filter:
    """Apply the permission matrix. Asking for data outside your scope is 403, not an empty result."""
    if ctx.is_admin:
        return f
    if ctx.role == "agent":
        if (f.agent_id and f.agent_id != ctx.id) or (f.team_id and f.team_id != ctx.team_id):
            raise forbidden("You can only see your own activity.")
        return replace(f, agent_id=ctx.id)
    # team leader
    if f.team_id and f.team_id != ctx.team_id:
        raise forbidden("You can only see your own team.")
    if f.agent_id:
        u = db.get(User, f.agent_id)
        if not u or u.team_id != ctx.team_id:
            raise forbidden("You can only see your own team.")
    return replace(f, team_id=ctx.team_id)


def _base(f: Filter):
    cond = [ActivityEntry.deleted_at.is_(None), ActivityEntry.entry_date >= f.start, ActivityEntry.entry_date <= f.end]
    if f.agent_id:
        cond.append(ActivityEntry.agent_id == f.agent_id)
    if f.account_id:
        cond.append(ActivityEntry.account_id == f.account_id)
    if f.location_id:
        cond.append(ActivityEntry.location_id == f.location_id)
    if f.team_id:
        cond.append(User.team_id == f.team_id)
    if f.region_id:  # Region > Account > Location: activity counts in its account's region, whoever logged it
        cond.append(Account.region_id == f.region_id)
    return cond


_AGG = (
    func.count(ActivityEntry.id),
    func.count(case((ActivityEntry.status == "Enrolled", 1))),
    func.coalesce(func.sum(case((ActivityEntry.status == "Enrolled", ActivityEntry.total_ap), else_=0)), 0),
    func.coalesce(func.sum(ActivityEntry.referral_count), 0),
    func.count(case((ActivityEntry.status == "Follow-Up", 1))),
)


def kpis(db: Session, f: Filter) -> R.Kpis:
    q = (select(*_AGG).select_from(ActivityEntry).join(User, User.id == ActivityEntry.agent_id)
         .join(Account, Account.id == ActivityEntry.account_id)
         .outerjoin(Team, Team.id == User.team_id).where(*_base(f)))
    return R.kpis_from_aggregate(*db.execute(q).one())


def grouped(db: Session, f: Filter, by: str) -> dict[uuid.UUID, R.Kpis]:
    key = {"agent": ActivityEntry.agent_id, "team": User.team_id, "region": Account.region_id}[by]
    q = (select(key, *_AGG).select_from(ActivityEntry).join(User, User.id == ActivityEntry.agent_id)
         .join(Account, Account.id == ActivityEntry.account_id)
         .outerjoin(Team, Team.id == User.team_id).where(*_base(f)).group_by(key))
    return {row[0]: R.kpis_from_aggregate(*row[1:]) for row in db.execute(q) if row[0] is not None}


UNSPECIFIED_CARRIER = "Unspecified carrier"
UNSPECIFIED_PRODUCT = "Unspecified product"


def ap_breakdown(db: Session, f: Filter) -> dict:
    """Total AP split by carrier and product, over exactly the entries the Total AP KPI counts.

    An entry's stored total_ap is shared out across its Payroll Deduction rows in proportion to each row's newly
    written premium (the increases), the last row taking the rounding cent, so the parts always add up to the KPI.
    Entries without rows (legacy single-carrier entries, imports) count under their carrier and Unspecified product."""
    entries = (select(ActivityEntry.id, ActivityEntry.total_ap, ActivityEntry.carrier).select_from(ActivityEntry)
               .join(User, User.id == ActivityEntry.agent_id).join(Account, Account.id == ActivityEntry.account_id)
               .outerjoin(Team, Team.id == User.team_id)
               .where(*_base(f), ActivityEntry.status == "Enrolled", ActivityEntry.total_ap > 0))
    rows = db.execute(entries).all()
    lines: dict[uuid.UUID, list[tuple[str, str, Decimal]]] = {}
    if rows:
        ids = select(entries.subquery().c.id)
        for eid, c, p, ch in db.execute(
                select(ActivityProductLine.entry_id, ActivityProductLine.carrier_name, ActivityProductLine.product_name,
                       ActivityProductLine.change_deduction)
                .where(ActivityProductLine.entry_id.in_(ids))
                .order_by(ActivityProductLine.entry_id, ActivityProductLine.sort_order)):
            if ch and ch > 0:
                lines.setdefault(eid, []).append((c, p, Decimal(ch)))

    cents = Decimal("0.01")
    carriers: dict[str, dict] = {}
    total = Decimal("0")

    def add(carrier: str, product: str, ap: Decimal, eid: uuid.UUID) -> None:
        c = carriers.setdefault(carrier, {"ap": Decimal("0"), "entries": set(), "products": {}})
        c["ap"] += ap
        c["entries"].add(eid)
        p = c["products"].setdefault(product, {"ap": Decimal("0"), "entries": set()})
        p["ap"] += ap
        p["entries"].add(eid)

    for eid, ap, carrier in rows:
        ap = Decimal(ap)
        total += ap
        parts = lines.get(eid)
        if not parts:
            add(carrier if carrier and carrier != "Multiple" else UNSPECIFIED_CARRIER, UNSPECIFIED_PRODUCT, ap, eid)
            continue
        weight = sum(w for _, _, w in parts)
        left = ap
        for i, (c, p, w) in enumerate(parts):
            share = left if i == len(parts) - 1 else (ap * w / weight).quantize(cents)
            left -= share
            add(c, p, share, eid)

    def pct(x: Decimal) -> float:
        return round(float(x / total), 6) if total else 0.0

    items = [{"carrier": name, "totalAp": float(c["ap"]), "share": pct(c["ap"]), "enrollments": len(c["entries"]),
              "products": sorted(({"product": pn, "totalAp": float(p["ap"]), "share": pct(p["ap"]),
                                   "enrollments": len(p["entries"])} for pn, p in c["products"].items()),
                                 key=lambda x: (-x["totalAp"], x["product"].lower()))}
             for name, c in carriers.items()]
    items.sort(key=lambda x: (-x["totalAp"], x["carrier"].lower()))
    return {"totalAp": float(total), "enrollments": len(rows), "carriers": items}


# ---------------- Weekly plan (§5.4) ----------------
def _options(db: Session) -> dict:
    return {
        "min_interviews": int(config_value(db, "PLAN_BASIS_MIN_INTERVIEWS", 5) or 5),
        "people_formula": config_value(db, "PEOPLE_TO_SEE_FORMULA", "goal_div_ppi"),
        "projected_formula": config_value(db, "PROJECTED_PREMIUM_FORMULA", "enrollments_x_ppi"),
    }


def goals_for_week(db: Session, users: list[User], ws: date) -> dict[uuid.UUID, Decimal]:
    rows = {g.user_id: g.apv_goal for g in db.scalars(
        select(WeeklyGoal).where(WeeklyGoal.week_start == ws, WeeklyGoal.user_id.in_([u.id for u in users])))}
    missing = [u for u in users if u.id not in rows]
    rows.update(G.default_weekly_goals(db, missing, ws))
    return rows


def week_events_by_user(db: Session, user_ids: list[uuid.UUID], ws: date, we: date) -> dict[uuid.UUID, list[dict]]:
    out: dict[uuid.UUID, list[dict]] = {u: [] for u in user_ids}
    if not user_ids:
        return out
    q = (select(EventAttendee.user_id, CalendarEvent.type, CalendarEvent.interviews, CalendarEvent.status)
         .join(CalendarEvent, CalendarEvent.id == EventAttendee.event_id)
         .where(EventAttendee.user_id.in_(user_ids), CalendarEvent.deleted_at.is_(None),
                CalendarEvent.event_date <= we, func.coalesce(CalendarEvent.end_date, CalendarEvent.event_date) >= ws,
                CalendarEvent.type.in_(("enrollment", "followup"))))
    for uid, t, n, st in db.execute(q):
        out[uid].append({"type": t, "interviews": n, "status": st})
    return out


def weekly_plans(db: Session, users: list[User], today: date | None = None) -> dict[uuid.UUID, R.WeeklyPlan]:
    today = today or clock.today()
    ws, we = R.week_start(today), R.week_end(today)
    f30 = Filter(*R.date_range("month", today))
    by_agent = grouped(db, f30, "agent")
    by_team = grouped(db, f30, "team")
    company = kpis(db, f30)
    week = grouped(db, Filter(ws, min(we, today) if we > today else we), "agent")
    goals = goals_for_week(db, users, ws)
    events = week_events_by_user(db, [u.id for u in users], ws, we)
    opts = _options(db)
    out = {}
    for u in users:
        out[u.id] = R.weekly_plan(goals[u.id], by_agent.get(u.id, R.Kpis()),
                                  by_team.get(u.team_id) if u.team_id else None, company,
                                  week.get(u.id, R.Kpis()), events.get(u.id, []), **opts)
    return out


def plan_payload(plan: R.WeeklyPlan, today: date | None = None) -> dict:
    today = today or clock.today()
    d = plan.as_dict()
    d.update({"weekStart": R.week_start(today).isoformat(), "weekNumber": R.week_number(today),
              "weekLabel": R.week_label(today)})
    return d


# ---------------- Unscheduled agents (REQ-RULE-04) ----------------
def unscheduled(db: Session, team_id: uuid.UUID | None, region_id: uuid.UUID | None, today: date | None = None) -> list[User]:
    today = today or clock.today()
    ws, we = R.week_start(today), R.week_end(today)
    busy = set(db.scalars(
        select(EventAttendee.user_id).join(CalendarEvent, CalendarEvent.id == EventAttendee.event_id)
        .where(CalendarEvent.deleted_at.is_(None), CalendarEvent.type.in_(R.WORK_TYPES),
               CalendarEvent.event_date <= we, func.coalesce(CalendarEvent.end_date, CalendarEvent.event_date) >= ws)))
    q = select(User).where(User.deleted_at.is_(None), User.status == "Active", User.role.in_(("agent", "team_leader")))
    if team_id:
        q = q.where(User.team_id == team_id)
    users = [u for u in db.scalars(q) if u.id not in busy and (not region_id or region_id in u.region_ids)]
    return sorted(users, key=lambda u: u.name.lower())


def require_kpi_access(ctx: Ctx, target: User) -> None:
    if ctx.is_admin or target.id == ctx.id:
        return
    if ctx.is_leader and target.team_id == ctx.team_id:
        return
    raise forbidden("You can only see your own team.")


def ensure_field_user(u: User | None) -> User:
    if not u or u.deleted_at is not None:
        raise ApiError(404, "NOT_FOUND", "User not found.")
    return u
