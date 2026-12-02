"""Pre-built reports with CSV export (PRD §4.15). Exports never include SSN digits (REQ-RPT-02)."""
from __future__ import annotations

import csv
import io
from datetime import date

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..db import get_db
from ..deps import Ctx, admin_only
from ..domain import rules as R
from ..errors import not_found
from ..models import ActivityEntry, FollowUp, Location, LocationAssignment, Referral, User
from ..services import assignments as A
from ..services import metrics as MX

router = APIRouter(tags=["reports"])


def _money(v) -> str:
    return f"${round(float(v)):,}"


def _pct(v: float) -> str:
    return f"{round(v * 100)}%"


def _users(db: Session) -> dict:
    return {u.id: u for u in db.scalars(select(User).where(User.deleted_at.is_(None)))}


def production(db: Session, f: MX.Filter) -> tuple[list[str], list[dict]]:
    users = _users(db)
    rows = []
    for uid, k in MX.grouped(db, f, "agent").items():
        u = users.get(uid)
        if not u or k.seen == 0:
            continue
        rows.append({"Agent": u.name, "Team": u.team.name if u.team else "—",
                     "Region": u.region_names or "—", "Seen": k.seen, "Closed": k.closed,
                     "Closing Ratio": _pct(k.closing_ratio), "Total AP": _money(k.total_ap), "PPI": _money(k.ppi),
                     "_sort": -float(k.total_ap)})
    rows.sort(key=lambda r: r["_sort"])
    return ["Agent", "Team", "Region", "Seen", "Closed", "Closing Ratio", "Total AP", "PPI"], rows


def leaderboard(db: Session, f: MX.Filter) -> tuple[list[str], list[dict]]:
    users = _users(db)
    ranked = sorted(((users[uid], k) for uid, k in MX.grouped(db, f, "agent").items() if uid in users and k.seen >= 5),
                    key=lambda x: -x[1].closing_ratio)
    rows = [{"Rank": i + 1, "Agent": u.name, "Team": u.team.name if u.team else "—", "Seen": k.seen,
             "Closed": k.closed, "Closing Ratio": _pct(k.closing_ratio), "Total AP": _money(k.total_ap)}
            for i, (u, k) in enumerate(ranked)]
    return ["Rank", "Agent", "Team", "Seen", "Closed", "Closing Ratio", "Total AP"], rows


def unworked(db: Session, f: MX.Filter) -> tuple[list[str], list[dict]]:
    from ..services import locstats as LS
    today = clock.today()
    cur = list(A.current_for(db).values())
    stats = LS.stats_for_assignments(db, cur)
    users = _users(db)
    rows = []
    for la in cur:
        loc = db.get(Location, la.location_id)
        if not loc or loc.deleted_at is not None or loc.status != "Active":
            continue
        days_left = (la.end_date - today).days
        if days_left < 0 or stats.get(la.id, {}).get("byAgent"):
            continue
        rows.append({"Location": loc.name, "Account": loc.account.name, "Region": loc.region.name,
                     "Primary Agent": getattr(users.get(la.primary_agent_id), "name", "—"),
                     "Secondary Agent": getattr(users.get(la.secondary_agent_id), "name", "—"),
                     "Window Ends": la.end_date.strftime("%m/%d/%Y"), "Days Left": days_left})
    rows.sort(key=lambda r: r["Days Left"])
    return ["Location", "Account", "Region", "Primary Agent", "Secondary Agent", "Window Ends", "Days Left"], rows


def referrals(db: Session, f: MX.Filter) -> tuple[list[str], list[dict]]:
    users = _users(db)
    q = (select(Referral, ActivityEntry.entry_date).join(ActivityEntry, ActivityEntry.id == Referral.entry_id)
         .where(Referral.deleted_at.is_(None), ActivityEntry.deleted_at.is_(None),
                ActivityEntry.entry_date >= f.start, ActivityEntry.entry_date <= f.end)
         .order_by(ActivityEntry.entry_date.desc()))
    rows = [{"Date": d.strftime("%m/%d/%Y"), "Agent": getattr(users.get(r.agent_id), "name", "—"), "Type": r.type,
             "Name": r.name, "Contact": r.contact or "", "Status": r.status} for r, d in db.execute(q)]
    return ["Date", "Agent", "Type", "Name", "Contact", "Status"], rows


def followups(db: Session, f: MX.Filter) -> tuple[list[str], list[dict]]:
    users = _users(db)
    today = clock.today()
    q = (select(FollowUp, ActivityEntry.entry_date).join(ActivityEntry, ActivityEntry.id == FollowUp.entry_id)
         .where(FollowUp.deleted_at.is_(None), FollowUp.status == "Open").order_by(ActivityEntry.entry_date))
    rows = [{"Employee": fu.employee_name, "Agent": getattr(users.get(fu.agent_id), "name", "—"),
             "Location": fu.location.name, "Logged": d.strftime("%m/%d/%Y"), "Days Open": (today - d).days,
             "Notes": fu.notes or "—"} for fu, d in db.execute(q)]
    return ["Employee", "Agent", "Location", "Logged", "Days Open", "Notes"], rows


REPORTS = {
    "production": ("Production Summary by Agent",
                   "Employees seen/closed, closing ratio, AP, and PPI (premium per interview) for every agent in the selected period.",
                   production),
    "leaderboard": ("Closing Ratio Leaderboard",
                    "Agents ranked by closing ratio for the selected period (minimum 5 employees seen).", leaderboard),
    "unworked": ("Unworked Locations",
                 "Currently-assigned locations with no logged activity yet in their assignment window — these need a visit before the window closes.",
                 unworked),
    "referrals": ("Referral Report", "All referrals generated in the selected period, with pipeline status.", referrals),
    "followups": ("Follow-Up Aging", "Open follow-ups sorted by how long they have been outstanding.", followups),
}


@router.get("/reports/{name}")
def report(name: str, format: str = Query("json", pattern="^(json|csv)$"), range: str = "month",
           start: str | None = None, end: str | None = None, ctx: Ctx = Depends(admin_only),
           db: Session = Depends(get_db)):
    if name not in REPORTS:
        raise not_found("Report")
    title, desc, fn = REPORTS[name]
    f = MX.build_filter(range, start, end)
    headers, rows = fn(db, f)
    clean = [{h: r.get(h) for h in headers} for r in rows]
    if format == "csv":
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=headers)
        w.writeheader()
        w.writerows(clean)
        return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                                 headers={"Content-Disposition": f'attachment; filename="{name}-report.csv"'})
    return {"name": name, "title": title, "description": desc, "headers": headers, "rows": clean,
            "start": f.start.isoformat(), "end": f.end.isoformat()}
