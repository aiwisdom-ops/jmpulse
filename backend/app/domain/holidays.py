"""US federal holidays (REQ-HOL-01). Weekend observed days are not added (D5)."""
from __future__ import annotations

from datetime import date, timedelta


def nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    """weekday: Monday=0 … Sunday=6."""
    d = date(year, month, 1)
    d += timedelta(days=(weekday - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def last_weekday(year: int, month: int, weekday: int) -> date:
    nxt = date(year + (month == 12), month % 12 + 1, 1)
    d = nxt - timedelta(days=1)
    return d - timedelta(days=(d.weekday() - weekday) % 7)


def federal_holidays(year: int) -> list[tuple[date, str]]:
    MON, THU = 0, 3
    return [
        (date(year, 1, 1), "New Year's Day"),
        (nth_weekday(year, 1, MON, 3), "Martin Luther King, Jr. Day"),
        (nth_weekday(year, 2, MON, 3), "Washington's Birthday"),
        (last_weekday(year, 5, MON), "Memorial Day"),
        (date(year, 6, 19), "Juneteenth"),
        (date(year, 7, 4), "Independence Day"),
        (nth_weekday(year, 9, MON, 1), "Labor Day"),
        (nth_weekday(year, 10, MON, 2), "Columbus Day"),
        (date(year, 11, 11), "Veterans Day"),
        (nth_weekday(year, 11, THU, 4), "Thanksgiving Day"),
        (date(year, 12, 25), "Christmas Day"),
    ]


def holidays_around(today: date) -> list[tuple[date, str]]:
    """Last, this and next year."""
    out: list[tuple[date, str]] = []
    for y in (today.year - 1, today.year, today.year + 1):
        out.extend(federal_holidays(y))
    return out


def parse_nager(payload: list[dict]) -> list[tuple[date, str]]:
    """Nationwide entries only (global == true, or no counties listed)."""
    out = []
    for h in payload or []:
        if h.get("global") is False:
            continue
        try:
            out.append((date.fromisoformat(h["date"]), h.get("name") or h.get("localName") or "Holiday"))
        except (KeyError, ValueError):
            continue
    return out
