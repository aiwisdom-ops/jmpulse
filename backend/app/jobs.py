"""Background jobs: holiday refresh (REQ-HOL-02) and reminder scan (§6).

In production these run on a worker (Celery/Redis per PRD §7). Here a lightweight in-process scheduler runs
them on API start-up and then periodically; `python -m app.jobs holidays|notifications` runs one pass (cron)."""
from __future__ import annotations

import json
import logging
import sys
import threading
import time
import urllib.request

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from . import clock
from .config import get_settings
from .db import SessionLocal
from .domain import holidays as H
from .models import Holiday

log = logging.getLogger("pulse.jobs")
NAGER = "https://date.nager.at/api/v3/PublicHolidays/{year}/US"


def _fetch_nager(year: int) -> list[tuple]:
    req = urllib.request.Request(NAGER.format(year=year), headers={"User-Agent": "PULSE holiday refresh"})
    with urllib.request.urlopen(req, timeout=10) as r:  # noqa: S310 - fixed https URL
        return H.parse_nager(json.loads(r.read().decode()))


def refresh_holidays(use_network: bool | None = None) -> int:
    """Upserts last/this/next year's holidays. Falls back to the computed list when Nager.Date is unreachable."""
    use_network = get_settings().nager_enabled if use_network is None else use_network
    today = clock.today()
    rows: dict = {}
    for y in (today.year - 1, today.year, today.year + 1):
        got, source = [], "computed"
        if use_network:
            try:
                got, source = _fetch_nager(y), "nager"
            except Exception as exc:  # network or parse failure → computed fallback
                log.warning("Nager.Date %s unavailable (%s); using computed list", y, exc)
        if not got:
            got, source = H.federal_holidays(y), "computed"
        for d, name in got:
            rows[d] = (name, source)
    with SessionLocal() as db:
        years = {today.year - 1, today.year, today.year + 1}
        for h in db.scalars(select(Holiday)):
            if h.date.year in years and h.date not in rows:
                db.delete(h)
        for d, (name, source) in rows.items():
            stmt = insert(Holiday).values(date=d, name=name, source=source)
            db.execute(stmt.on_conflict_do_update(index_elements=["date"], set_={"name": name, "source": source}))
        db.commit()
    return len(rows)


def scan_notifications() -> int:
    from .services.notifications import scan_all
    with SessionLocal() as db:
        n = scan_all(db)
        db.commit()
        return n


def _loop(stop: threading.Event) -> None:
    last_holiday = 0.0
    while not stop.is_set():
        try:
            if time.time() - last_holiday > 24 * 3600:
                refresh_holidays()
                last_holiday = time.time()
            scan_notifications()
        except Exception:  # keep the scheduler alive
            log.exception("background job failed")
        stop.wait(15 * 60)


def start_scheduler() -> threading.Event:
    stop = threading.Event()
    threading.Thread(target=_loop, args=(stop,), name="pulse-jobs", daemon=True).start()
    return stop


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    what = sys.argv[1] if len(sys.argv) > 1 else "holidays"
    print({"holidays": refresh_holidays, "notifications": scan_notifications}[what]())
