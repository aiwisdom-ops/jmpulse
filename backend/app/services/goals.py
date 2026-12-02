"""Company AP goal and each field user's equal share of it.

COMPANY_AP_GOAL (Configuration) is the company's monthly Total AP goal. Every active agent and team leader gets
an equal share as their Monthly AP goal: company goal / number of field users. A saved MonthlyGoal row for that
user and month still wins (per-agent override).

When someone joins the field (created, imported, re-enabled, or moved from admin to agent/leader) the company goal
grows by one share, so nobody else's goal changes. When someone leaves (disabled, or made an admin) it shrinks by
one share. If the last field user leaves, the company goal is left as it is.

Weekly APV goal: a saved WeeklyGoal for the week wins, then the user's own default (set when they change their goal),
then the derived goal: their Monthly AP goal spread over the year's weeks (monthly x 12 / 52), to the dollar.
"""
from __future__ import annotations

import uuid
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import AuditLog, ConfigSetting, MonthlyGoal, User

KEY = "COMPANY_AP_GOAL"
FIELD_ROLES = ("agent", "team_leader")
CENT = Decimal("0.01")


def is_field(u: User) -> bool:
    return u.deleted_at is None and u.status == "Active" and u.role in FIELD_ROLES


def field_user_count(db: Session) -> int:
    return db.scalar(select(func.count(User.id)).where(
        User.deleted_at.is_(None), User.status == "Active", User.role.in_(FIELD_ROLES))) or 0


def _setting(db: Session, lock: bool = False) -> ConfigSetting | None:
    q = select(ConfigSetting).where(ConfigSetting.key == KEY, ConfigSetting.deleted_at.is_(None))
    return db.scalar(q.with_for_update() if lock else q)


def _num(c: ConfigSetting | None) -> Decimal:
    try:
        return Decimal(c.value) if c and c.value else Decimal("0")
    except ArithmeticError:
        return Decimal("0")


def company_goal(db: Session) -> Decimal:
    return _num(_setting(db))


def agent_share(db: Session) -> Decimal:
    """Each field user's Monthly AP goal: company goal / field users, to the cent."""
    n = field_user_count(db)
    goal = company_goal(db)
    return (goal / n).quantize(CENT, ROUND_HALF_UP) if n else goal


def monthly_goals(db: Session, user_ids: list[uuid.UUID], month: date) -> dict[uuid.UUID, Decimal]:
    """Each user's Monthly AP goal for `month`: their saved goal, else the equal share."""
    m = month.replace(day=1)
    saved = {g.user_id: g.ap_goal for g in db.scalars(
        select(MonthlyGoal).where(MonthlyGoal.month == m, MonthlyGoal.user_id.in_(user_ids)))} if user_ids else {}
    share = agent_share(db)
    return {uid: saved.get(uid, share) for uid in user_ids}


def weekly_from_monthly(monthly: Decimal) -> Decimal:
    return (Decimal(monthly) * 12 / 52).quantize(Decimal("1"), ROUND_HALF_UP)


def default_weekly_goals(db: Session, users: list[User], week_start: date) -> dict[uuid.UUID, Decimal]:
    """The weekly goal used when no goal is saved for the week: the user's own default, else derived."""
    derive = [u.id for u in users if u.default_weekly_apv_goal is None]
    monthly = monthly_goals(db, derive, week_start)
    return {u.id: u.default_weekly_apv_goal if u.default_weekly_apv_goal is not None
            else weekly_from_monthly(monthly[u.id]) for u in users}


def _fmt(d: Decimal) -> str:
    d = d.quantize(CENT, ROUND_HALF_UP)
    return str(d.quantize(Decimal("1"))) if d == d.to_integral_value() else str(d)


def adjust_for_change(db: Session, count_before: int, delta: int, actor_id: uuid.UUID | None,
                      request_id: str | None = None) -> None:
    """Grow or shrink the company goal by `delta` shares, the share being taken before the change.

    Call with the field-user count read *before* the users were changed."""
    if not delta or count_before <= 0:
        return  # nothing changed, or there was no share to add (the first field user takes the whole goal)
    c = _setting(db, lock=True)
    if c is None:
        return
    goal = _num(c)
    if count_before + delta <= 0:
        return  # last field user left: keep the goal for whoever is added next
    new = goal * (count_before + delta) / count_before
    before = c.value
    c.value = _fmt(max(new, CENT))
    c.version = (c.version or 0) + 1
    c.updated_by = actor_id
    db.add(AuditLog(actor_id=actor_id, action="adjust_company_goal", entity="config", entity_id=KEY,
                    before={"value": before, "fieldUsers": count_before},
                    after={"value": c.value, "fieldUsers": count_before + delta}, request_id=request_id,
                    created_by=actor_id))
