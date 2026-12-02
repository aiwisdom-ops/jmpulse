# PULSE — JM Benefits field platform

Production build of the `pulse-mockup/` prototype, per *Pulse - Tech Requirements.md* and
*PULSE — Product Requirements for a Production Build.md* (the PRD).

| Layer | Tech | Folder |
| --- | --- | --- |
| Web client | React 18 + TypeScript, Vite, TanStack Query, React Router. Styling is the mockup's `styles.css`, unchanged | `frontend/` |
| API | Python FastAPI, SQLAlchemy 2, Argon2id, REST at `/api/v1` with OpenAPI at `/api/v1/openapi.json` | `backend/` |
| Database | PostgreSQL 16+ (tested on 18). The DDL lives in `schema.sql`; the DML lives in `dml/` | `database/` |

## Quick start (Windows, local)

```powershell
# 1. Database: creates role/db "pulse", loads the schema, reference data and customer data (-Demo adds sample activity)
powershell -File database\setup.ps1 -SuperPassword <postgres-password> -Demo

# 2. API (http://localhost:8000)
cd backend
pip install -r requirements.txt
$env:PULSE_DATABASE_URL = "postgresql+psycopg://pulse:pulse@localhost:5432/pulse"
python -m uvicorn app.main:app --port 8000

# 3. Web (http://localhost:5173, which proxies /api to :8000)
cd frontend
npm install
npm run dev
```

**First sign-in:** `jvathielil@jmbenefits.com` with the initial default password `Pulse@2026`. PULSE then forces a
password change. Change the default password under *Management › Agents › Default Password* before go-live.

### Configuration (environment variables)
| Variable | Default | Notes |
| --- | --- | --- |
| `PULSE_DATABASE_URL` | `postgresql+psycopg://pulse:pulse@localhost:5432/pulse` | |
| `PULSE_FIELD_KEY` | dev placeholder | **Required in production:** a Fernet key used to encrypt SSN last 4 |
| `PULSE_COOKIE_SECURE` | `false` | Set to `true` behind HTTPS |
| `PULSE_TZ` | `America/New_York` | Organisation time zone for days and weeks |
| `PULSE_RUN_JOBS` / `PULSE_NAGER_ENABLED` | `true` | In-process holiday refresh and reminder scan |

## Tests
```powershell
cd backend
python -m pytest            # 73 tests: domain rules + API integration against database "pulse_test"
```
The integration tests reload `database/schema.sql` and `01_reference_data.sql` into `pulse_test`, so the SQL files
themselves are tested. Set `PULSE_TEST_DATABASE_URL` to use a different database. Each test is named after the REQ it proves:
the §5.4 worked example, week numbers, 403 scope, last admin, lockout, disable effects, PDA validation, AP
recomputation, imports and so on. `cd frontend && npm run typecheck` checks the client types.

## Database scripts
| File | What it is |
| --- | --- |
| `database/schema.sql` | All tables, constraints, partial unique indexes (soft delete), `updated_at` triggers, append-only audit log, views |
| `database/dml/01_reference_data.sql` | Regions, deduction frequencies, PDA formats and products, configuration keys, default password hash, bootstrap admin |
| `database/dml/02_customer_data.sql` | **Generated** from the customer spreadsheets by `database/scripts/generate_customer_dml.py`. Not in git: put the spreadsheets in the project root and run `python -I database\scripts\generate_customer_dml.py` before `setup.ps1` |
| `database/scripts/seed_demo.py` | Optional demo activity for local/staging use. Rows are tagged `source='demo'`; `--purge` removes them |

### What was loaded from the spreadsheets
* **BCSB Master List** → account *Broward County Public Schools* (BCSB PDA) with **258 schools**. Zone, contact,
  email, phone and staff count are mapped to columns; status is mapped to `location_status` where it matches.
  The 2026-27 and 2025-26 notes, plus "Agents Assigned", are kept in the location notes.
* **MDCPS Activity Tracker** → account *Miami-Dade County Public Schools* (Sunshine United PDA) with **375 schools**.
  Each carries its address, school number (`external_ref`), N/C/S/AC/AE region (`district_zone`), administrator and
  location email.
* **Agent Metrics workbook** → **19 roster agents** (JM-001…JM-020; JM-015 Jojo Vathielil is the admin) on one team, *JM Benefits*.

**Review before go-live:** roster emails are placeholders (`first.last@jmbenefits.com`), and the roster has no team
split. "Agents Assigned" holds first names only, so no assignments were created. Admins assign locations in PULSE.
The workbook's daily totals were not loaded, because they are not per-interview records.

## Architecture notes
* **One rules module.** `backend/app/domain/rules.py` holds every PRD §5 formula: ranges, US weeks, AP, KPIs,
  weekly plan, badges, the new-assignment rule and overdue. KPIs are SQL aggregates fed into it. The client shows a
  live AP preview, but the server recalculates AP and ignores any value the client sends.
* **Authorization in the API.** Roles and row scope are enforced on every endpoint. Out-of-scope requests get 403, not
  empty lists. Sessions are server-side (httpOnly cookie), so disabling a user ends their sessions at once. Also in place:
  lockout after 10 failures in 15 minutes, a per-IP rate limit, a CSRF client header, and a forced password change.
* **Integrity.** Records reference ids, so renames show everywhere. Rows are soft-deleted. Assignment history rows are
  never overwritten. Versioned rows support `If-Match`, and a stale save returns `409 STALE_VERSION`. Bulk assign and
  import commit accept an `Idempotency-Key`. Errors are RFC 9457 problem+json with a `code`.
* **Privacy.** SSN last 4 is Fernet-encrypted, masked in every response, and never written to CSV exports or the
  offline draft. Notification text never contains employee PII.
* **Open decisions (PRD §9).** D1 and D2 formulas, the edit window, the default window, the basis threshold and the
  company AP goal (D11) are configuration keys. The CTA template is flagged as pending (D6). The D4 week mode is in the domain module.

## Not built yet (gaps)
* **Microsoft Entra ID SSO.** Email + password only.
* **Web Push delivery and email digests.** Subscriptions are stored and in-app reminders work, and browser
  notifications show while PULSE is open. Push delivery needs VAPID keys and a worker.
* **Redis/Celery queue and object storage.** Jobs run in-process: an import commit is a background task and the scheduler is a thread.
* **Infrastructure-level items.** OpenTelemetry tracing, container deployment and CI pipelines are not set up.
  JSON request logs with request ids are in place.
