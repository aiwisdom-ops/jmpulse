"""OPTIONAL staging/demo data — never run in production.

    cd backend && python ../database/scripts/seed_demo.py            # add demo activity
    cd backend && python ../database/scripts/seed_demo.py --purge    # remove it again

The customer spreadsheets contain no per-interview history, so dashboards are empty on a fresh install.
This script assigns real locations to the roster agents, then generates synthetic interviews
(activity_entry.source = 'demo'), follow-ups, referrals, weekly goals and this week's calendar work.
It goes through the same domain function as the API for AP, so every figure is consistent.
It also makes the first roster agent a Team Leader so the Team Dashboard can be tried.
"""
from __future__ import annotations

import random
import sys
from datetime import time, timedelta
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from sqlalchemy import delete, select, text  # noqa: E402

from app import clock  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.domain import rules as R  # noqa: E402
from app import models as M  # noqa: E402

rng = random.Random(20261115)
FIRST = ["Maria", "James", "Ashley", "Michael", "Jessica", "Robert", "Emily", "Daniel", "Nicole", "Lauren", "Kevin", "Hannah"]
LAST = ["Garcia", "Chen", "Williams", "Brown", "Davis", "Rodriguez", "Wilson", "Lee", "Perez", "Harris", "Clark", "Young"]
DEMO_TAG = "[demo]"


def purge(db) -> None:
    ids = [r[0] for r in db.execute(text("select id from activity_entry where source = 'demo'"))]
    if ids:
        db.execute(delete(M.FollowUp).where(M.FollowUp.entry_id.in_(ids)))
        db.execute(delete(M.ActivityEntry).where(M.ActivityEntry.id.in_(ids)))
    db.execute(delete(M.CalendarEvent).where(M.CalendarEvent.notes.like(f"{DEMO_TAG}%")))
    db.execute(delete(M.LocationAssignment).where(M.LocationAssignment.ended_reason == "demo"))
    for la in db.scalars(select(M.LocationAssignment).where(M.LocationAssignment.created_by.is_(None),
                                                             M.LocationAssignment.is_current.is_(True))):
        db.delete(la)
    db.commit()
    print(f"purged {len(ids)} demo entries")


def main() -> None:
    db = SessionLocal()
    if "--purge" in sys.argv:
        return purge(db)
    today = clock.today()
    periods = {f.code: f.periods_per_year for f in db.scalars(select(M.DeductionFrequency))}
    agents = list(db.scalars(select(M.User).where(M.User.role.in_(("agent", "team_leader")), M.User.status == "Active")
                             .order_by(M.User.employee_code)))
    admin = db.scalar(select(M.User).where(M.User.role == "admin"))
    if not agents:
        sys.exit("No agents — load database/dml/02_customer_data.sql first.")
    if not any(a.role == "team_leader" for a in agents):
        agents[0].role = "team_leader"
    locs = list(db.scalars(select(M.Location).where(M.Location.status == "Active", M.Location.deleted_at.is_(None))))
    rng.shuffle(locs)
    taken = {la.location_id for la in db.scalars(select(M.LocationAssignment).where(M.LocationAssignment.is_current))}
    free = [l for l in locs if l.id not in taken]
    n_entries = 0
    for ai, agent in enumerate(agents):
        mine = [free.pop() for _ in range(min(4, len(free)))]
        for li, loc in enumerate(mine):
            start = today - timedelta(days=[50, 30, 17, 5][li % 4])
            partner = agents[(ai + 1) % len(agents)] if li == 0 and len(agents) > 1 else None
            db.add(M.LocationAssignment(location_id=loc.id, primary_agent_id=agent.id,
                                        secondary_agent_id=partner.id if partner else None, start_date=start,
                                        end_date=start + timedelta(days=[60, 45, 21, 21][li % 4]),
                                        target_ap=Decimal(rng.choice([5000, 8000, 12000])) if li < 2 else None,
                                        target_enrollments=rng.choice([None, 10, 15])))
            fmt = loc.account.pda_format
            products = [p for p in fmt.products if p.is_active]
            work_days = [start + timedelta(days=d) for d in range((min(today, start + timedelta(days=60)) - start).days + 1)]
            for _ in range(rng.randint(4, 14) if li < 3 else 0):
                d = rng.choice(work_days)
                status = rng.choices(["Enrolled", "Waived", "Follow-Up"], [55, 25, 20])[0]
                freq = fmt.default_frequency if rng.random() < 0.7 else rng.choice(list(periods))
                e = M.ActivityEntry(entry_date=d, agent_id=agent.id, account_id=loc.account_id, location_id=loc.id,
                                    pda_format_id=fmt.id, account_kind=rng.choice(["New", "Existing", "Existing"]),
                                    meeting_mode="In-Person" if rng.random() < 0.75 else "Virtual",
                                    employee_name=f"{rng.choice(FIRST)} {rng.choice(LAST)}", status=status,
                                    employee_dob=d.replace(year=d.year - rng.randint(24, 60)),
                                    employee_email=None, employee_cell="954555" + str(rng.randint(1000, 9999)),
                                    source="demo", created_by=agent.id)
                if status == "Enrolled":
                    e.deduction_frequency = freq
                    if fmt.is_generic:
                        e.carrier = rng.choice(["Aflac", "Chubb", "Colonial", "Other"])
                        e.deduction_amount = Decimal(str(round(rng.uniform(6, 65), 2)))
                        e.total_ap = R.annualized_premium(status, True, freq, e.deduction_amount, periods=periods)
                    else:
                        e.carrier = fmt.carrier_label
                        lines = [M.PdaProductLine(product_id=p.id, current_deduction=Decimal("0"),
                                                  change_deduction=Decimal(str(round(rng.uniform(4, 30), 2))))
                                 for p in rng.sample(products, k=min(len(products), rng.randint(1, 3)))]
                        e.product_lines = lines
                        e.details = M.PdaDetails(employee_ext_id=str(rng.randint(100000, 999999)),
                                                 deduction_start_date=d + timedelta(days=14))
                        e.total_ap = R.annualized_premium(status, False, freq, None,
                                                          [l.change_deduction for l in lines], periods)
                if rng.random() < 0.2:
                    e.referrals = [M.Referral(agent_id=agent.id, type=rng.choice(["Individual", "Group"]),
                                              name=f"{rng.choice(FIRST)} {rng.choice(LAST)}", contact="305-555-0100")]
                    e.referral_count = 1
                db.add(e)
                db.flush()
                if status == "Follow-Up":
                    db.add(M.FollowUp(entry_id=e.id, agent_id=agent.id, employee_name=e.employee_name,
                                      location_id=loc.id, status="Open" if rng.random() < 0.7 else "Resolved"))
                n_entries += 1
            # This week's calendar: enrollment sessions on the first two locations (leave a few agents unscheduled)
            if li < 2 and ai % 5 != 4:
                d = R.week_start(today) + timedelta(days=rng.randint(1, 5))
                ev = M.CalendarEvent(type="enrollment", title=f"Enrollment session — {loc.name}", event_date=d,
                                     start_time=time(9), end_time=time(12), team_id=agent.team_id, location_id=loc.id,
                                     status="Assigned", assigned_by=admin.id if admin else None,
                                     assigned_at=clock.now() - timedelta(days=rng.randint(0, 9)),
                                     interviews=rng.randint(4, 10), notes=f"{DEMO_TAG} Bring enrollment kits.")
                ev.attendees = [M.EventAttendee(user_id=agent.id, role="primary")]
                db.add(ev)
    db.add(M.CalendarEvent(type="meeting", title="Monday team huddle", event_date=R.week_start(today) + timedelta(days=1),
                           start_time=time(8), end_time=time(9), team_id=agents[0].team_id,
                           notes=f"{DEMO_TAG} Weekly pipeline review."))
    db.commit()
    print(f"demo data: {n_entries} entries for {len(agents)} agents")


if __name__ == "__main__":
    main()
