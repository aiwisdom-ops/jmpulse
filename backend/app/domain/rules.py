"""PULSE business rules — the single source of every formula (PRD §5).

Everything here is pure: no database, no clock. Callers pass `today` (computed in the
organisation's time zone by app.clock). The API, reports and dashboards all call these
functions; the web client never recomputes them.

Items marked "Decision needed" in PRD §9 are isolated behind a named option so JM Benefits
can change them by configuration (see ConfigSetting keys in database/dml/01_reference_data.sql).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Iterable, Literal, Sequence

CENT = Decimal("0.01")

# ---------------------------------------------------------------- §5.1 Date ranges
RangeKey = Literal["today", "week", "month", "year", "custom"]
RANGE_DAYS = {"today": 1, "week": 7, "month": 30, "year": 365}


def date_range(range_key: str, today: date, custom_start: date | None = None,
               custom_end: date | None = None) -> tuple[date, date]:
    """Inclusive [start, end] for a range control value. Default (unknown) is Month = last 30 days."""
    if range_key == "custom":
        if not custom_start or not custom_end:
            raise ValueError("Custom range needs a start and end date.")
        if custom_end < custom_start:
            raise ValueError("End date must be on or after the start date.")
        return custom_start, custom_end
    days = RANGE_DAYS.get(range_key, 30)
    return today - timedelta(days=days - 1), today


# ---------------------------------------------------------------- §5.5 Weeks (US system)
def week_start(d: date) -> date:
    """Sunday on or before d (REQ-WEEK-01)."""
    return d - timedelta(days=(d.weekday() + 1) % 7)


def week_end(d: date) -> date:
    return week_start(d) + timedelta(days=6)


WeekMode = Literal["us_jan1_week", "excel_weeknum"]


def week_number(d: date, mode: WeekMode = "us_jan1_week") -> int:
    """US week number. Week 1 is the week containing January 1, and every day of a week shares one
    number, so Dec 27-31 2026 are Week 1 of 2027 (REQ-WEEK-02). `excel_weeknum` (D4 alternative)
    numbers by the date's own year, so late-December days become Week 53."""
    s = week_start(d)
    if mode == "excel_weeknum":
        week1 = week_start(date(d.year, 1, 1))
        return 1 + (s - week1).days // 7
    sat = s + timedelta(days=6)
    week1 = week_start(date(sat.year, 1, 1))
    return 1 + (s - week1).days // 7


def us_date(d: date | None) -> str:
    """Every date PULSE shows people is American style: mm/dd/yyyy."""
    return d.strftime("%m/%d/%Y") if d else ""


def week_label(d: date, mode: WeekMode = "us_jan1_week") -> str:
    s = week_start(d)
    e = s + timedelta(days=6)
    return f"Week {week_number(s, mode)} · {us_date(s)} – {us_date(e)}"


# ---------------------------------------------------------------- §5.2 Annualized premium
PERIODS_PER_YEAR = {"Weekly": 52, "Bi-Weekly": 26, "Semi-Monthly": 24, "Monthly": 12, "20 Pay": 20}


def _money(v) -> Decimal:
    if v is None or v == "":
        return Decimal("0")
    return Decimal(str(v))


def annualized_premium(status: str, is_generic: bool, frequency: str | None,
                       deduction_amount=None, product_changes: Iterable = (),
                       periods: dict[str, int] | None = None) -> Decimal:
    """AP for one interview. 0 unless Enrolled.
    Generic: deduction amount × periods per year.
    PDA:     max(0, Σ New/Change) × periods per year. Current deductions never add to AP."""
    if status != "Enrolled":
        return Decimal("0.00")
    table = periods or PERIODS_PER_YEAR
    n = table.get(frequency or "", 0)
    if not n:
        return Decimal("0.00")
    if is_generic:
        per_period = max(Decimal("0"), _money(deduction_amount))
    else:
        per_period = max(Decimal("0"), sum((_money(c) for c in product_changes), Decimal("0")))
    return (per_period * n).quantize(CENT, rounding=ROUND_HALF_UP)


def newly_written(changes: Iterable) -> Decimal:
    """Payroll Deduction table: premium newly written per pay period = the sum of the increases.
    Existing deductions (no change) and decreases or stops are left out."""
    return sum((max(Decimal("0"), _money(c)) for c in changes), Decimal("0")).quantize(CENT, rounding=ROUND_HALF_UP)


# ---------------------------------------------------------------- §5.3 KPIs
@dataclass(frozen=True)
class Kpis:
    seen: int = 0
    closed: int = 0
    total_ap: Decimal = Decimal("0")
    referrals: int = 0
    follow_ups: int = 0

    @property
    def closing_ratio(self) -> float:
        return self.closed / self.seen if self.seen else 0.0

    @property
    def ppi(self) -> Decimal:
        return (self.total_ap / self.seen).quantize(CENT, rounding=ROUND_HALF_UP) if self.seen else Decimal("0.00")

    def as_dict(self) -> dict:
        return {
            "seen": self.seen, "closed": self.closed, "closingRatio": round(self.closing_ratio, 6),
            "totalAp": float(self.total_ap), "ppi": float(self.ppi),
            "referrals": self.referrals, "followUps": self.follow_ups,
        }


def kpis_from_entries(entries: Iterable) -> Kpis:
    """entries: objects/dicts with status, total_ap, referral_count."""
    seen = closed = refs = fus = 0
    ap = Decimal("0")
    for e in entries:
        g = (lambda k: e[k]) if isinstance(e, dict) else (lambda k: getattr(e, k))
        seen += 1
        st = g("status")
        if st == "Enrolled":
            closed += 1
            ap += _money(g("total_ap"))
        elif st == "Follow-Up":
            fus += 1
        refs += int(g("referral_count") or 0)
    return Kpis(seen, closed, ap, refs, fus)


def kpis_from_aggregate(seen, closed, total_ap, referrals, follow_ups) -> Kpis:
    return Kpis(int(seen or 0), int(closed or 0), _money(total_ap), int(referrals or 0), int(follow_ups or 0))


# ---------------------------------------------------------------- §5.4 Weekly plan
PeopleFormula = Literal["goal_div_ppi", "goal_div_ppi_x_closing"]           # D1
ProjectedFormula = Literal["enrollments_x_ppi", "remaining_x_ppi", "enrollments_x_ap_per_enrolled"]  # D2

BASIS_AGENT, BASIS_TEAM, BASIS_COMPANY = "agent", "team", "company"
BASIS_LABEL = {BASIS_AGENT: "Agent actual", BASIS_TEAM: "Team average", BASIS_COMPANY: "Company average"}


def choose_basis(own: Kpis, team: Kpis | None, company: Kpis, min_interviews: int = 5) -> tuple[str, Kpis]:
    """Agent's last 30 days; if < min interviews use the team's; if that is also short, the company's."""
    if own.seen >= min_interviews:
        return BASIS_AGENT, own
    if team is not None and team.seen >= min_interviews:
        return BASIS_TEAM, team
    return BASIS_COMPANY, company


def interviews_for_event(event_type: str, interviews: int | None) -> int:
    """Enrollment sessions count their scheduled interviews; follow-ups count 1; other types 0."""
    if event_type == "enrollment":
        return max(0, int(interviews or 0))
    if event_type == "followup":
        return 1
    return 0


@dataclass
class ScheduledInterviews:
    total: int = 0
    done: int = 0
    events: int = 0

    @property
    def remaining(self) -> int:
        return self.total - self.done


def scheduled_interviews(events: Iterable[dict]) -> ScheduledInterviews:
    """events: dicts with type, interviews, status — already limited to the agent's events this week."""
    out = ScheduledInterviews()
    for ev in events:
        n = interviews_for_event(ev["type"], ev.get("interviews"))
        if n <= 0:
            continue
        out.events += 1
        out.total += n
        if ev.get("status") == "Completed":
            out.done += n
    return out


@dataclass
class WeeklyPlan:
    goal: Decimal
    apv_this_week: Decimal
    seen_this_week: int
    basis: str
    basis_kpis: Kpis
    ppi_used: Decimal | None
    closing_ratio_used: float
    people_to_see: int | None
    apv_remaining: Decimal
    scheduled: ScheduledInterviews
    interviews_remaining: int
    projected_enrollments: int
    projected_premium: Decimal | None
    formulas: dict = field(default_factory=dict)

    def as_dict(self) -> dict:
        return {
            "goal": float(self.goal), "apvThisWeek": float(self.apv_this_week), "seenThisWeek": self.seen_this_week,
            "basis": self.basis, "basisLabel": BASIS_LABEL[self.basis],
            "ppiUsed": float(self.ppi_used) if self.ppi_used is not None else None,
            "closingRatioUsed": round(self.closing_ratio_used, 6),
            "remainingPeopleToSee": self.people_to_see, "apvRemaining": float(self.apv_remaining),
            "interviewsScheduled": self.scheduled.total, "interviewsCompleted": self.scheduled.done,
            "scheduledEvents": self.scheduled.events, "interviewsRemaining": self.interviews_remaining,
            "projectedEnrollments": self.projected_enrollments,
            "projectedPremium": float(self.projected_premium) if self.projected_premium is not None else None,
            "formulas": self.formulas,
        }


def round_half_up(x: float) -> int:
    return int(Decimal(str(x)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def weekly_plan(goal, own_30d: Kpis, team_30d: Kpis | None, company_30d: Kpis, week_kpis: Kpis,
                week_events: Iterable[dict], *, min_interviews: int = 5,
                people_formula: PeopleFormula = "goal_div_ppi",
                projected_formula: ProjectedFormula = "enrollments_x_ppi") -> WeeklyPlan:
    goal_d = max(Decimal("0"), _money(goal))
    basis, b = choose_basis(own_30d, team_30d, company_30d, min_interviews)
    ppi = b.ppi if b.ppi > 0 else None
    closing = b.closing_ratio

    remaining_ap = max(Decimal("0"), goal_d - week_kpis.total_ap)

    # 3. Remaining People to See = APV Remaining ÷ PPI, rounded up to a whole person; 0 once the goal is met.
    #    Blank when there is no goal, or no PPI yet. (D1 also allows ÷ (PPI × closing ratio).)
    people = None
    if goal_d > 0 and remaining_ap == 0:
        people = 0
    elif goal_d > 0 and ppi:
        denom = ppi if people_formula == "goal_div_ppi" else ppi * Decimal(str(closing or 0))
        people = math.ceil(remaining_ap / denom) if denom > 0 else None
    sched = scheduled_interviews(week_events)
    remaining = sched.remaining
    projected_enrollments = round_half_up(remaining * closing)

    # 8. Projected Premium Closure (D2)
    projected = None
    if ppi:
        if projected_formula == "remaining_x_ppi":
            projected = (ppi * remaining).quantize(CENT)
        elif projected_formula == "enrollments_x_ap_per_enrolled":
            per_enrolled = (b.total_ap / b.closed) if b.closed else Decimal("0")
            projected = (per_enrolled * projected_enrollments).quantize(CENT)
        else:
            projected = (ppi * projected_enrollments).quantize(CENT)

    return WeeklyPlan(
        goal=goal_d, apv_this_week=week_kpis.total_ap, seen_this_week=week_kpis.seen, basis=basis, basis_kpis=b,
        ppi_used=ppi, closing_ratio_used=closing, people_to_see=people, apv_remaining=remaining_ap,
        scheduled=sched, interviews_remaining=remaining, projected_enrollments=projected_enrollments,
        projected_premium=projected,
        formulas={"remainingPeopleToSee": people_formula, "projectedPremium": projected_formula},
    )


# ---------------------------------------------------------------- §5.6 Assignments, locations, alerts
EXPIRING_SOON_DAYS = 4


def location_badge(window_end: date | None, has_entries: bool, today: date,
                   expiring_days: int = EXPIRING_SOON_DAYS) -> str:
    """REQ-RULE-01 → 'ended' | 'not_worked' | 'expiring' | 'worked'."""
    if window_end is not None and window_end < today:
        return "ended"
    if not has_entries:
        return "not_worked"
    if window_end is not None and (window_end - today).days <= expiring_days:
        return "expiring"
    return "worked"


def target_progress(target_ap, target_enrollments, enrolled_ap, enrolled_count) -> dict:
    """REQ-RULE-02. Met when every target that is set is reached."""
    t_ap = _money(target_ap) if target_ap else None
    t_en = int(target_enrollments) if target_enrollments else None
    has = t_ap is not None or t_en is not None
    met = has and (t_ap is None or _money(enrolled_ap) >= t_ap) and (t_en is None or enrolled_count >= t_en)
    return {"targetAp": float(t_ap) if t_ap is not None else None, "targetEnrollments": t_en,
            "ap": float(_money(enrolled_ap)), "enrollments": int(enrolled_count), "hasTarget": has, "met": bool(met)}


WORK_TYPES = ("enrollment", "followup", "sitevisit")


def is_new_assignment(*, user_id, assigned_by, assigned_at: datetime | None, event_end: date, status: str | None,
                      acknowledged: bool, now: datetime, today: date, attendee_ids: Sequence) -> bool:
    """REQ-RULE-03: someone else assigned it, assigned_at within 7 days, date today or later, not acknowledged."""
    if acknowledged or not assigned_by or assigned_by == user_id or user_id not in attendee_ids:
        return False
    if status != "Assigned" or assigned_at is None:
        return False
    if event_end < today:
        return False
    return assigned_at >= now - timedelta(days=7)


def is_overdue(status: str | None, event_date: date, end_date: date | None, today: date) -> bool:
    """REQ-RULE-05."""
    return status == "Assigned" and (end_date or event_date) < today


def overlaps(event_date: date, end_date: date | None, start: date, end: date) -> bool:
    return event_date <= end and (end_date or event_date) >= start


# ---------------------------------------------------------------- Validation helpers (REQ-AUTH-03, REQ-ACT-07)
def password_problem(pw: str) -> str:
    if len(pw or "") < 8:
        return "Password must be at least 8 characters."
    if not any(c.isalpha() for c in pw) or not any(c.isdigit() for c in pw):
        return "Password must include at least one letter and one number."
    return ""


def digits(s: str | None) -> str:
    return "".join(ch for ch in (s or "") if ch.isdigit())


def valid_email(s: str | None) -> bool:
    import re
    return bool(re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", (s or "").strip()))
