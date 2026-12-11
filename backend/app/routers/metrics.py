"""Dashboards: KPIs, breakdowns, weekly plan, unscheduled agents, goals (PRD §4.2, 4.3, §5)."""
from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import Ctx, audit, config_value, current
from ..domain import rules as R
from ..errors import bad_request, forbidden, not_found
from ..models import Account, ActivityEntry, Location, MonthlyGoal, Region, Team, User, WeeklyGoal
from ..services import goals as G
from ..services import metrics as MX
from ..services import serialize as S

router = APIRouter(tags=["metrics"])


def _filter(range: str = "month", start: str | None = None, end: str | None = None, regionId: str | None = None,
            teamId: str | None = None, agentId: str | None = None, accountId: str | None = None,
            locationId: str | None = None) -> MX.Filter:
    return MX.build_filter(range, start, end, region_id=regionId, team_id=teamId, agent_id=agentId,
                           account_id=accountId, location_id=locationId)


def _goals(db: Session) -> dict:
    return {"ppiGoal": float(config_value(db, "PPI_GOAL", 800) or 800),
            "companyApGoal": float(G.company_goal(db))}


@router.get("/goals/company")
def company_goal(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """The company monthly AP goal and each agent's equal share of it."""
    if ctx.role == "agent":
        raise forbidden()
    return {"companyApGoal": float(G.company_goal(db)), "fieldUsers": G.field_user_count(db),
            "agentApGoal": float(G.agent_share(db))}


@router.get("/metrics/kpis")
def kpis(f: MX.Filter = Depends(_filter), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    f = MX.scoped(db, ctx, f)
    return {"kpis": MX.kpis(db, f).as_dict(), **_goals(db), "start": f.start.isoformat(), "end": f.end.isoformat()}


@router.get("/metrics/ap-breakdown")
def ap_breakdown(f: MX.Filter = Depends(_filter), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Total AP card drill-down: the same scope and filters as /metrics/kpis, split by carrier and product."""
    f = MX.scoped(db, ctx, f)
    lookups = (("region", f.region_id, Region), ("team", f.team_id, Team), ("agent", f.agent_id, User),
               ("account", f.account_id, Account), ("location", f.location_id, Location))
    names = {f"{k}Name": (o.name if oid and (o := db.get(model, oid)) else None) for k, oid, model in lookups}
    return {**MX.ap_breakdown(db, f), "start": f.start.isoformat(), "end": f.end.isoformat(), "filters": names}


@router.get("/metrics/by-region")
def by_region(f: MX.Filter = Depends(_filter), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-MDASH-05: AP per region; follows every filter except region itself."""
    f = MX.scoped(db, ctx, f)
    from dataclasses import replace
    groups = MX.grouped(db, replace(f, region_id=None), "region")
    regions = list(db.scalars(select(Region).where(Region.deleted_at.is_(None)).order_by(func.lower(Region.name))))
    # Agents who worked the region's accounts in the period (same filters), whatever team they are on.
    nf = replace(f, region_id=None)
    agents = dict(db.execute(
        select(Account.region_id, func.count(func.distinct(ActivityEntry.agent_id))).select_from(ActivityEntry)
        .join(User, User.id == ActivityEntry.agent_id).join(Account, Account.id == ActivityEntry.account_id)
        .outerjoin(Team, Team.id == User.team_id).where(*MX._base(nf)).group_by(Account.region_id)).all())
    if ctx.is_leader:
        regions = [r for r in regions if r.id in ctx.user.region_ids]
    return {"items": [{"regionId": str(r.id), "regionName": r.name, "regionCode": r.code,
                       "agentCount": agents.get(r.id, 0), **groups.get(r.id, R.Kpis()).as_dict()} for r in regions]}


@router.get("/metrics/by-agent")
def by_agent(f: MX.Filter = Depends(_filter), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    f = MX.scoped(db, ctx, f)
    groups = MX.grouped(db, f, "agent")
    users = {u.id: u for u in db.scalars(select(User).where(User.id.in_(list(groups))))} if groups else {}
    items = [{"agentId": str(uid), "agentName": u.name, "teamId": S.sid(u.team_id),
              "teamName": u.team.name if u.team else None, "regionName": u.region_names,
              **k.as_dict()} for uid, k in groups.items() if (u := users.get(uid))]
    items.sort(key=lambda x: -x["totalAp"])
    return {"items": items}


@router.get("/metrics/by-team")
def by_team(f: MX.Filter = Depends(_filter), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    f = MX.scoped(db, ctx, f)
    groups = MX.grouped(db, f, "team")
    teams = {t.id: t for t in db.scalars(select(Team).where(Team.id.in_(list(groups))))} if groups else {}
    counts = dict(db.execute(select(User.team_id, func.count(User.id)).where(User.deleted_at.is_(None))
                             .group_by(User.team_id)).all())
    items = [{"teamId": str(tid), "teamName": t.name, "regionName": t.region_names, "agentCount": counts.get(tid, 0),
              **k.as_dict()} for tid, k in groups.items() if (t := teams.get(tid))]
    items.sort(key=lambda x: -x["totalAp"])
    return {"items": items}


def _target(db: Session, ctx: Ctx, user_id: uuid.UUID | None) -> User:
    u = MX.ensure_field_user(db.get(User, user_id or ctx.id))
    MX.require_kpi_access(ctx, u)
    return u


@router.get("/metrics/weekly-plan")
def weekly_plan(userId: uuid.UUID | None = None, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    u = _target(db, ctx, userId)
    plan = MX.weekly_plans(db, [u])[u.id]
    saved = db.scalar(select(WeeklyGoal.id).where(WeeklyGoal.user_id == u.id,
                                                  WeeklyGoal.week_start == R.week_start(clock.today())))
    return {**MX.plan_payload(plan), "goalDerived": saved is None and u.default_weekly_apv_goal is None}


@router.get("/metrics/weekly-plans")
def weekly_plans(regionId: uuid.UUID | None = None, teamId: uuid.UUID | None = None, agentId: uuid.UUID | None = None,
                 ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-MDASH-08: Weekly Goals tab."""
    if ctx.role == "agent":
        raise forbidden()
    if ctx.is_leader:
        if teamId and teamId != ctx.team_id:
            raise forbidden("You can only see your own team.")
        teamId = ctx.team_id
    q = select(User).where(User.deleted_at.is_(None), User.status == "Active", User.role.in_(("agent", "team_leader")))
    if teamId:
        q = q.where(User.team_id == teamId)
    if agentId:
        q = q.where(User.id == agentId)
    users = [u for u in db.scalars(q.order_by(func.lower(User.name))) if not regionId or regionId in u.region_ids]
    plans = MX.weekly_plans(db, users)
    today = clock.today()
    return {"weekLabel": R.week_label(today), "weekStart": R.week_start(today).isoformat(),
            "items": [{"userId": str(u.id), "name": u.name, "teamName": u.team.name if u.team else None,
                       **MX.plan_payload(plans[u.id])} for u in users]}


@router.get("/metrics/unscheduled")
def unscheduled(teamId: uuid.UUID | None = None, regionId: uuid.UUID | None = None, ctx: Ctx = Depends(current),
                db: Session = Depends(get_db)):
    """REQ-MDASH-04 / REQ-RULE-04: admins see everyone, leaders their team."""
    if ctx.role == "agent":
        raise forbidden()
    if ctx.is_leader:
        if teamId and teamId != ctx.team_id:
            raise forbidden("You can only see your own team.")
        teamId = ctx.team_id
    today = clock.today()
    return {"weekLabel": R.week_label(today),
            "items": [{**S.user_ref(u), "teamName": u.team.name if u.team else None}
                      for u in MX.unscheduled(db, teamId, regionId)]}


@router.get("/metrics/monthly-progress")
def monthly_progress(userId: uuid.UUID | None = None, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """REQ-ADASH-06: month-to-date vs the monthly AP and Employees Closed goals."""
    u = _target(db, ctx, userId)
    today = clock.today()
    month = today.replace(day=1)
    k = MX.kpis(db, MX.Filter(month, today, agent_id=u.id))
    g = db.scalar(select(MonthlyGoal).where(MonthlyGoal.user_id == u.id, MonthlyGoal.month == month))
    ap_goal = float(g.ap_goal) if g else float(G.agent_share(db))
    closed_goal = int(g.employees_closed_goal) if g else int(config_value(db, "DEFAULT_MONTHLY_CLOSED_GOAL", 25) or 0)
    return {"month": month.isoformat(), "ap": float(k.total_ap), "apGoal": ap_goal, "closed": k.closed,
            "closedGoal": closed_goal}


# ---------------- Goals ----------------
def _can_set_goal(ctx: Ctx, u: User) -> None:
    if ctx.is_admin or u.id == ctx.id or (ctx.is_leader and u.team_id == ctx.team_id):
        return
    raise forbidden("You can only set goals for yourself or your team.")


class WeeklyGoalIn(BaseModel):
    apvGoal: Decimal = Field(ge=0)
    applyToFutureWeeks: bool = True   # also becomes the user's default goal for later weeks


@router.get("/users/{user_id}/weekly-goals/{week_start}")
def get_weekly_goal(user_id: uuid.UUID, week_start: date, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    u = _target(db, ctx, user_id)
    ws = R.week_start(week_start)
    g = db.scalar(select(WeeklyGoal).where(WeeklyGoal.user_id == u.id, WeeklyGoal.week_start == ws))
    return {"userId": str(u.id), "weekStart": ws.isoformat(),
            "apvGoal": float(g.apv_goal if g else G.default_weekly_goals(db, [u], ws)[u.id]), "isDefault": g is None,
            "isDerived": g is None and u.default_weekly_apv_goal is None}


@router.put("/users/{user_id}/weekly-goals/{week_start}")
def put_weekly_goal(user_id: uuid.UUID, week_start: date, body: WeeklyGoalIn, ctx: Ctx = Depends(current),
                    db: Session = Depends(get_db)):
    u = MX.ensure_field_user(db.get(User, user_id))
    _can_set_goal(ctx, u)
    ws = R.week_start(week_start)
    amount = body.apvGoal.quantize(Decimal("1"))
    g = db.scalar(select(WeeklyGoal).where(WeeklyGoal.user_id == u.id, WeeklyGoal.week_start == ws))
    if g:
        g.apv_goal, g.version, g.updated_by = amount, g.version + 1, ctx.id
    else:
        db.add(WeeklyGoal(user_id=u.id, week_start=ws, apv_goal=amount, created_by=ctx.id, updated_by=ctx.id))
    if body.applyToFutureWeeks:
        u.default_weekly_apv_goal = amount
    if u.id != ctx.id:
        audit(db, ctx, "set_weekly_goal", "user", u.id, after={"weekStart": ws, "apvGoal": amount})
    db.flush()
    return {"userId": str(u.id), "weekStart": ws.isoformat(), "apvGoal": float(amount), "isDefault": False}


class MonthlyGoalIn(BaseModel):
    apGoal: Decimal = Field(ge=0)
    employeesClosedGoal: int = Field(ge=0)


@router.get("/users/{user_id}/monthly-goals/{month}")
def get_monthly_goal(user_id: uuid.UUID, month: date, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    u = _target(db, ctx, user_id)
    m = month.replace(day=1)
    g = db.scalar(select(MonthlyGoal).where(MonthlyGoal.user_id == u.id, MonthlyGoal.month == m))
    return {"userId": str(u.id), "month": m.isoformat(),
            "apGoal": float(g.ap_goal) if g else float(G.agent_share(db)),
            "employeesClosedGoal": g.employees_closed_goal if g else int(config_value(db, "DEFAULT_MONTHLY_CLOSED_GOAL", 25) or 0),
            "isDefault": g is None}


@router.put("/users/{user_id}/monthly-goals/{month}")
def put_monthly_goal(user_id: uuid.UUID, month: date, body: MonthlyGoalIn, ctx: Ctx = Depends(current),
                     db: Session = Depends(get_db)):
    u = MX.ensure_field_user(db.get(User, user_id))
    _can_set_goal(ctx, u)
    m = month.replace(day=1)
    g = db.scalar(select(MonthlyGoal).where(MonthlyGoal.user_id == u.id, MonthlyGoal.month == m))
    if not g:
        g = MonthlyGoal(user_id=u.id, month=m, created_by=ctx.id)
        db.add(g)
    else:
        g.version += 1
    g.ap_goal, g.employees_closed_goal, g.updated_by = body.apGoal, body.employeesClosedGoal, ctx.id
    db.flush()
    return {"userId": str(u.id), "month": m.isoformat(), "apGoal": float(g.ap_goal),
            "employeesClosedGoal": g.employees_closed_goal, "isDefault": False}
