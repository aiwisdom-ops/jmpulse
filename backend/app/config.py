"""Runtime settings, read from environment variables (12-factor). Secrets come from the vault in production."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache


def _bool(name: str, default: bool) -> bool:
    v = os.getenv(name)
    if v is None:
        return default
    return v.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    database_url: str = field(default_factory=lambda: os.getenv(
        "PULSE_DATABASE_URL", "postgresql+psycopg://pulse:pulse@localhost:5432/pulse"))
    db_schema: str = field(default_factory=lambda: os.getenv("PULSE_DB_SCHEMA", "pulse"))
    # Fernet key (urlsafe base64, 32 bytes) for field-level encryption of SSN last 4.
    field_encryption_key: str = field(default_factory=lambda: os.getenv(
        "PULSE_FIELD_KEY", "dev-only-key-change-me-0000000000000000000="))
    org_timezone: str = field(default_factory=lambda: os.getenv("PULSE_TZ", "America/New_York"))
    session_hours: int = field(default_factory=lambda: int(os.getenv("PULSE_SESSION_HOURS", "12")))
    # "Keep me signed in on this device" on the login page
    remember_days: int = field(default_factory=lambda: int(os.getenv("PULSE_REMEMBER_DAYS", "30")))
    cookie_secure: bool = field(default_factory=lambda: _bool("PULSE_COOKIE_SECURE", False))
    cors_origins: tuple[str, ...] = field(default_factory=lambda: tuple(
        o.strip() for o in os.getenv("PULSE_CORS_ORIGINS", "http://localhost:5173").split(",") if o.strip()))
    # Background scheduler (holiday refresh, notifications). Disabled in tests.
    run_jobs: bool = field(default_factory=lambda: _bool("PULSE_RUN_JOBS", True))
    nager_enabled: bool = field(default_factory=lambda: _bool("PULSE_NAGER_ENABLED", True))
    # How many proxies in front of the API append to X-Forwarded-For (0 = none: use the socket address).
    trusted_proxy_hops: int = field(default_factory=lambda: int(os.getenv("PULSE_TRUSTED_PROXY_HOPS", "0")))
    # Lockout (REQ-AUTH-07)
    lockout_failures: int = 10
    lockout_window_minutes: int = 15
    ip_rate_limit_per_minute: int = 30


@lru_cache
def get_settings() -> Settings:
    return Settings()


SESSION_COOKIE = "pulse_session"
CLIENT_HEADER = "x-pulse-client"  # required on unsafe methods (CSRF defence for cookie auth)
