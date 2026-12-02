"""Unit tests for app.domain — PRD §5 (no database)."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from app.domain import holidays as H
from app.domain import rules as R


# ---- REQ-WEEK-01..03
@pytest.mark.parametrize("d,expected", [
    (date(2026, 1, 3), 1), (date(2026, 1, 4), 2), (date(2026, 11, 14), 46),
    (date(2026, 11, 15), 47), (date(2026, 12, 27), 1),
])
def test_week_numbers(d, expected):
    assert R.week_number(d) == expected


def test_weeks_run_sunday_to_saturday():
    assert R.week_start(date(2026, 11, 18)) == date(2026, 11, 15)  # Wed -> Sun
    assert R.week_start(date(2026, 11, 15)) == date(2026, 11, 15)
    assert R.week_end(date(2026, 11, 15)) == date(2026, 11, 21)
    # All days of a week share one number
    assert {R.week_number(date(2026, 12, 27) + timedelta(days=i)) for i in range(7)} == {1}


def test_excel_week_mode_is_available_for_decision_d4():
    assert R.week_number(date(2026, 12, 27), "excel_weeknum") == 53


def test_week_label():
    assert R.week_label(date(2026, 11, 16)) == "Week 47 · 11/15/2026 – 11/21/2026"
    assert R.us_date(date(2026, 3, 7)) == "03/07/2026"


# ---- §5.1 ranges
def test_date_ranges():
    t = date(2026, 11, 15)
    assert R.date_range("today", t) == (t, t)
    assert R.date_range("week", t) == (date(2026, 11, 9), t)
    assert R.date_range("month", t) == (date(2026, 10, 17), t)
    assert R.date_range("year", t) == (t - timedelta(days=364), t)
    assert R.date_range("custom", t, date(2026, 1, 1), date(2026, 1, 31)) == (date(2026, 1, 1), date(2026, 1, 31))
    with pytest.raises(ValueError):
        R.date_range("custom", t, date(2026, 2, 1), date(2026, 1, 31))


# ---- §5.2 AP
def test_ap_generic():
    assert R.annualized_premium("Enrolled", True, "Bi-Weekly", "12.50") == Decimal("325.00")
    assert R.annualized_premium("Enrolled", True, "20 Pay", 10) == Decimal("200.00")


def test_ap_zero_unless_enrolled():
    assert R.annualized_premium("Waived", True, "Weekly", 10) == 0
    assert R.annualized_premium("Follow-Up", False, "20 Pay", product_changes=[5, 5]) == 0


def test_ap_pda_uses_only_change_and_floors_at_zero():
    assert R.annualized_premium("Enrolled", False, "20 Pay", product_changes=[10, "2.5", -1]) == Decimal("230.00")
    assert R.annualized_premium("Enrolled", False, "20 Pay", product_changes=[-10, 2]) == Decimal("0.00")


@pytest.mark.parametrize("freq,n", list(R.PERIODS_PER_YEAR.items()))
def test_periods_per_year(freq, n):
    assert R.annualized_premium("Enrolled", True, freq, 1) == Decimal(n)


# ---- §5.3 KPIs
def test_kpis():
    entries = [
        {"status": "Enrolled", "total_ap": 100, "referral_count": 1},
        {"status": "Enrolled", "total_ap": 300, "referral_count": 0},
        {"status": "Waived", "total_ap": 0, "referral_count": 2},
        {"status": "Follow-Up", "total_ap": 0, "referral_count": 0},
    ]
    k = R.kpis_from_entries(entries)
    assert (k.seen, k.closed, k.total_ap, k.referrals, k.follow_ups) == (4, 2, Decimal("400"), 3, 1)
    assert k.closing_ratio == 0.5
    assert k.ppi == Decimal("100.00")


def test_kpis_empty_are_zero():
    k = R.kpis_from_entries([])
    assert k.closing_ratio == 0 and k.ppi == 0


# ---- §5.4 worked example (Alyssa Johnson, week of Nov 15-21 2026)
def test_weekly_plan_worked_example():
    own = R.Kpis(seen=17, closed=9, total_ap=Decimal("7596.30"))
    events = [{"type": "enrollment", "interviews": n, "status": "Assigned"} for n in (10, 6, 10, 6)]
    plan = R.weekly_plan(6000, own, None, R.Kpis(), R.Kpis(), events)
    assert plan.basis == R.BASIS_AGENT
    assert plan.ppi_used == Decimal("446.84")
    assert round(plan.closing_ratio_used, 3) == 0.529
    assert plan.people_to_see == 14
    assert plan.interviews_remaining == 32
    assert plan.projected_enrollments == 17
    assert round(plan.projected_premium) == 7596


def test_weekly_plan_basis_fallback():
    own = R.Kpis(seen=3, closed=1, total_ap=Decimal("100"))
    team = R.Kpis(seen=10, closed=5, total_ap=Decimal("5000"))
    company = R.Kpis(seen=100, closed=50, total_ap=Decimal("40000"))
    assert R.choose_basis(own, team, company)[0] == "team"
    assert R.choose_basis(own, R.Kpis(seen=4), company)[0] == "company"
    plan = R.weekly_plan(0, own, team, company, R.Kpis(), [])
    assert plan.people_to_see is None  # blank with no goal


def test_weekly_plan_completed_events_and_followups():
    own = R.Kpis(seen=10, closed=5, total_ap=Decimal("4000"))
    events = [
        {"type": "enrollment", "interviews": 8, "status": "Completed"},
        {"type": "followup", "interviews": None, "status": "Assigned"},
        {"type": "sitevisit", "interviews": None, "status": "Assigned"},
    ]
    plan = R.weekly_plan(1000, own, None, own, R.Kpis(seen=2, closed=1, total_ap=Decimal("1500")), events)
    assert plan.scheduled.total == 9 and plan.scheduled.done == 8 and plan.interviews_remaining == 1
    assert plan.apv_remaining == 0  # goal met
    assert plan.people_to_see == 0    # nobody left to see
    assert plan.apv_this_week == Decimal("1500")


def test_weekly_plan_decision_switches():
    own = R.Kpis(seen=10, closed=5, total_ap=Decimal("4000"))   # PPI 400, CR 0.5
    events = [{"type": "enrollment", "interviews": 10, "status": "Assigned"}]
    p = R.weekly_plan(4000, own, None, own, R.Kpis(), events, people_formula="goal_div_ppi_x_closing",
                      projected_formula="remaining_x_ppi")
    assert p.people_to_see == 20
    assert p.projected_premium == Decimal("4000.00")


def test_remaining_people_to_see_counts_down():
    own = R.Kpis(seen=10, closed=5, total_ap=Decimal("4000"))   # PPI 400
    assert R.weekly_plan(4000, own, None, own, R.Kpis(), []).people_to_see == 10
    # $2,500 logged this week: $1,500 left ÷ $400 = 3.75 -> 4 more people
    assert R.weekly_plan(4000, own, None, own, R.Kpis(seen=4, closed=2, total_ap=Decimal("2500")), []).people_to_see == 4
    # Goal exceeded -> 0
    assert R.weekly_plan(4000, own, None, own, R.Kpis(seen=9, closed=6, total_ap=Decimal("4100")), []).people_to_see == 0
    # No PPI yet -> blank, unless the goal is already met
    assert R.weekly_plan(4000, R.Kpis(), None, R.Kpis(), R.Kpis(), []).people_to_see is None


# ---- §5.6 rules
def test_location_badge():
    t = date(2026, 11, 15)
    assert R.location_badge(date(2026, 11, 14), True, t) == "ended"
    assert R.location_badge(date(2026, 12, 1), False, t) == "not_worked"
    assert R.location_badge(date(2026, 11, 19), True, t) == "expiring"
    assert R.location_badge(date(2026, 11, 20), True, t) == "worked"


def test_target_progress():
    assert R.target_progress(1000, None, 1200, 1)["met"] is True
    assert R.target_progress(1000, 5, 1200, 4)["met"] is False
    assert R.target_progress(None, None, 0, 0)["hasTarget"] is False


def test_new_assignment_rule():
    now = datetime(2026, 11, 15, 12, tzinfo=timezone.utc)
    base = dict(user_id="a", assigned_by="b", assigned_at=now - timedelta(days=2), event_end=date(2026, 11, 16),
                status="Assigned", acknowledged=False, now=now, today=date(2026, 11, 15), attendee_ids=["a"])
    assert R.is_new_assignment(**base)
    assert not R.is_new_assignment(**{**base, "assigned_by": "a"})
    assert not R.is_new_assignment(**{**base, "acknowledged": True})
    assert not R.is_new_assignment(**{**base, "assigned_at": now - timedelta(days=8)})
    assert not R.is_new_assignment(**{**base, "event_end": date(2026, 11, 14)})


def test_overdue():
    t = date(2026, 11, 15)
    assert R.is_overdue("Assigned", date(2026, 11, 14), None, t)
    assert not R.is_overdue("Completed", date(2026, 11, 14), None, t)
    assert not R.is_overdue("Assigned", date(2026, 11, 13), date(2026, 11, 15), t)


def test_password_rule():
    assert R.password_problem("short1")
    assert R.password_problem("allletters")
    assert R.password_problem("12345678")
    assert R.password_problem("abcd1234") == ""


# ---- REQ-HOL-01
def test_federal_holidays_2026():
    got = dict((n, d) for d, n in H.federal_holidays(2026))
    assert len(got) == 11
    assert got["Martin Luther King, Jr. Day"] == date(2026, 1, 19)
    assert got["Memorial Day"] == date(2026, 5, 25)
    assert got["Labor Day"] == date(2026, 9, 7)
    assert got["Columbus Day"] == date(2026, 10, 12)
    assert got["Thanksgiving Day"] == date(2026, 11, 26)
    assert len(H.holidays_around(date(2026, 6, 1))) == 33


def test_nager_nationwide_only():
    payload = [{"date": "2026-01-01", "name": "New Year's Day", "global": True},
               {"date": "2026-03-02", "name": "Texas Independence", "global": False}]
    assert H.parse_nager(payload) == [(date(2026, 1, 1), "New Year's Day")]
