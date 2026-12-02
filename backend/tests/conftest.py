"""Integration-test fixtures. Uses a real PostgreSQL database (PULSE_TEST_DATABASE_URL, default pulse_test).
The schema and reference DML are loaded from database/*.sql once per session; every test starts from a clean slate."""
from __future__ import annotations

import os
import pathlib
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

TEST_URL = os.getenv("PULSE_TEST_DATABASE_URL", "postgresql+psycopg://pulse:pulse@localhost:5432/pulse_test")
os.environ["PULSE_DATABASE_URL"] = TEST_URL
os.environ["PULSE_RUN_JOBS"] = "false"
os.environ["PULSE_NAGER_ENABLED"] = "false"
os.environ.setdefault("PULSE_FIELD_KEY", "test-field-key")

import psycopg  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app import clock  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app import models as M  # noqa: E402
from app.security import hash_password  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[2]
PW = "Secret123"
_PW_HASH = hash_password(PW)
NY = ZoneInfo("America/New_York")
# Sunday 15 Nov 2026, noon in New York — the PRD's worked-example week (Week 47).
FROZEN = datetime(2026, 11, 15, 12, 0, tzinfo=NY).astimezone(timezone.utc)
TODAY = date(2026, 11, 15)


def _raw_url() -> str:
    return TEST_URL.replace("postgresql+psycopg://", "postgresql://")


@pytest.fixture(scope="session", autouse=True)
def _schema():
    with psycopg.connect(_raw_url(), autocommit=True) as conn:
        conn.execute("DROP SCHEMA IF EXISTS pulse CASCADE")
        conn.execute((ROOT / "database" / "schema.sql").read_text(encoding="utf-8"))
    yield


TABLES_KEEP = {"deduction_frequency", "pda_format", "pda_product"}


@pytest.fixture(autouse=True)
def clean_db():
    with psycopg.connect(_raw_url(), autocommit=True) as conn:
        names = [r[0] for r in conn.execute(
            "select tablename from pg_tables where schemaname='pulse'").fetchall() if r[0] not in TABLES_KEEP]
        conn.execute("TRUNCATE " + ", ".join(f"pulse.{n}" for n in names) + " CASCADE")
        conn.execute((ROOT / "database" / "dml" / "01_reference_data.sql").read_text(encoding="utf-8"))
    clock.freeze(FROZEN)
    yield
    clock.freeze(None)


@pytest.fixture
def db():
    s = SessionLocal()
    yield s
    s.close()


class Api:
    """TestClient wrapper that signs in and sends the CSRF client header."""

    def __init__(self):
        self.c = TestClient(app)

    def login(self, email: str, password: str = PW):
        return self.c.post("/api/v1/auth/login", json={"email": email, "password": password})

    def _h(self, headers=None):
        return {"x-pulse-client": "web", **(headers or {})}

    def get(self, path, **kw):
        return self.c.get("/api/v1" + path, **kw)

    def post(self, path, json=None, headers=None, **kw):
        return self.c.post("/api/v1" + path, json=json, headers=self._h(headers), **kw)

    def patch(self, path, json=None, headers=None):
        return self.c.patch("/api/v1" + path, json=json, headers=self._h(headers))

    def put(self, path, json=None, headers=None):
        return self.c.put("/api/v1" + path, json=json, headers=self._h(headers))

    def delete(self, path, headers=None):
        return self.c.delete("/api/v1" + path, headers=self._h(headers))


@pytest.fixture
def client():
    return Api()


def as_user(user: M.User) -> Api:
    api = Api()
    r = api.login(user.email)
    assert r.status_code == 200, r.text
    return api


# ---------------- factories ----------------
class World:
    """Builds org data directly through the ORM (fast, explicit)."""

    def __init__(self, db):
        self.db = db
        self.region = db.scalar(select(M.Region).where(M.Region.code == "BRO"))
        self.region2 = db.scalar(select(M.Region).where(M.Region.code == "MIA"))
        self.fmt = {f.code: f for f in db.scalars(select(M.PdaFormat))}
        self.admin = db.scalar(select(M.User).where(M.User.role == "admin"))
        self._set_pw(self.admin)
        db.commit()

    def _set_pw(self, u, status="changed"):
        cred = self.db.get(M.Credential, u.id) or M.Credential(user_id=u.id)
        cred.password_hash, cred.password_status = _PW_HASH, status
        self.db.add(cred)

    def team(self, name="Coastal Team", region=None, regions=None):
        t = M.Team(name=name, regions=list(regions or [region or self.region]))
        self.db.add(t)
        self.db.commit()
        return t

    def user(self, name, role="agent", team=None, status="Active", pw_status="changed"):
        email = name.lower().replace(" ", ".") + "@jmbenefits.com"
        u = M.User(name=name, email=email, role=role, team_id=team.id if team else None, status=status)
        self.db.add(u)
        self.db.flush()
        if pw_status == "default":
            self.db.add(M.Credential(user_id=u.id, password_status="default"))
        else:
            self._set_pw(u, pw_status)
        self.db.commit()
        return u

    def account(self, name="Broward County Public Schools", fmt="BCSB", region=None, type_="School District"):
        a = M.Account(name=name, type=type_, region_id=(region or self.region).id, pda_format_id=self.fmt[fmt].id)
        self.db.add(a)
        self.db.commit()
        return a

    def location(self, account, name="Miramar High School"):
        l = M.Location(account_id=account.id, name=name, region_id=account.region_id, address="100 Main St, Miramar, FL")
        self.db.add(l)
        self.db.commit()
        return l

    def assign(self, loc, primary, secondary=None, start=TODAY - timedelta(days=40), days=60, **targets):
        la = M.LocationAssignment(location_id=loc.id, primary_agent_id=primary.id,
                                  secondary_agent_id=secondary.id if secondary else None,
                                  start_date=start, end_date=start + timedelta(days=days), **targets)
        self.db.add(la)
        self.db.commit()
        return la

    def entry(self, agent, loc, d=TODAY, status="Enrolled", ap="100", referrals=0):
        e = M.ActivityEntry(entry_date=d, agent_id=agent.id, account_id=loc.account_id, location_id=loc.id,
                            pda_format_id=self.db.get(M.Account, loc.account_id).pda_format_id, account_kind="Existing",
                            meeting_mode="In-Person", employee_name="Employee", status=status,
                            total_ap=Decimal(ap) if status == "Enrolled" else 0, referral_count=referrals)
        self.db.add(e)
        self.db.commit()
        return e

    def event(self, type_, users, d=TODAY, assigned_by=None, interviews=None, status="Assigned", team=None,
              assigned_at=None, loc=None):
        allday = type_ == "timeoff"
        ev = M.CalendarEvent(type=type_, title=f"{type_} event", event_date=d, all_day=allday,
                             start_time=None if allday else time(9), end_time=None if allday else time(11), team_id=(team.id if team else (users[0].team_id if users else None)),
                             status=status if type_ in ("enrollment", "followup", "sitevisit") else None,
                             assigned_by=assigned_by.id if assigned_by else None,
                             assigned_at=assigned_at or (clock.now() if assigned_by else None), interviews=interviews,
                             location_id=loc.id if loc else None)
        ev.attendees = [M.EventAttendee(user_id=u.id, role="primary" if i == 0 else "secondary") for i, u in enumerate(users)]
        self.db.add(ev)
        self.db.commit()
        return ev


@pytest.fixture
def world(db):
    return World(db)
