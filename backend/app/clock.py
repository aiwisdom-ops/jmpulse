"""Organisation clock. Day and week boundaries are evaluated in America/New_York (PRD §5).
Tests freeze time with `freeze(...)`."""
from __future__ import annotations

from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from .config import get_settings

_frozen: datetime | None = None


def tz() -> ZoneInfo:
    return ZoneInfo(get_settings().org_timezone)


def now() -> datetime:
    """Current instant, UTC-aware."""
    return _frozen if _frozen is not None else datetime.now(timezone.utc)


def today() -> date:
    return now().astimezone(tz()).date()


def freeze(at: datetime | None) -> None:
    global _frozen
    _frozen = at
