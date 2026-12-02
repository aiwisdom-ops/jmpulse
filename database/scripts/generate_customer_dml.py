"""Generate database/dml/02_customer_data.sql from the customer's current spreadsheets.

    python -I database/scripts/generate_customer_dml.py  (run from the repository root)

Sources (a subset of JM Benefits' real data):
  * "BCSB Master List 2026- 27'.xlsx"                    → Broward County Public Schools + its schools
  * "JM Benefits MDCPS Master List Activity Tracker.xlsx" → Miami-Dade County Public Schools + its schools
  * "JM_Benefits_Agent_Metrics_Dashboard (1).xlsx"        → the agent roster

What is NOT loaded, and why:
  * Free-text "Agents Assigned" (first names only, e.g. "Vivian & Sylvia") cannot be matched to people reliably,
    so it is kept in the location notes; admins assign locations in PULSE.
  * "Daily Entry" rows are per-agent daily totals, not one row per employee interview, so they cannot become
    activity entries without inventing data.
  * The BCSB "Claims" sheet is out of scope (no claims module).
Emails for roster agents are not in the source; placeholders first.last@jmbenefits.com are generated and must be
verified before go-live.
"""
from __future__ import annotations

import datetime as dt
import pathlib
import re
import sys

import openpyxl

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "database" / "dml" / "02_customer_data.sql"
BCSB = ROOT / "BCSB Master List 2026- 27'.xlsx"
MDCPS = ROOT / "JM Benefits MDCPS Master List Activity Tracker.xlsx"
ROSTER = ROOT / "JM_Benefits_Agent_Metrics_Dashboard (1).xlsx"

BCSB_ACCOUNT = "Broward County Public Schools"
MDCPS_ACCOUNT = "Miami-Dade County Public Schools"
TEAM = "JM Benefits"


def q(v) -> str:
    if v is None or (isinstance(v, str) and v.strip() == ""):
        return "NULL"
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return str(int(v)) if float(v).is_integer() else str(v)
    s = str(v).replace("\x00", "").replace("'", "''")
    return f"'{s}'"


def clean(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, (dt.datetime, dt.date)):
        return v.strftime("%Y-%m-%d")
    s = re.sub(r"[ \t\xa0]+", " ", str(v)).strip()
    s = re.sub(r"\s*\n\s*", "; ", s)
    return s or None


def to_int(v) -> int | None:
    if v is None:
        return None
    try:
        n = int(float(str(v).replace(",", "").strip()))
        return n if n >= 0 else None
    except ValueError:
        return None


def map_status(raw) -> str:
    s = (clean(raw) or "").lower()
    if s.startswith("schedul"):
        return "Scheduled"
    if s.startswith("follow"):
        return "Follow Up"
    if s.startswith("no vendor"):
        return "No Vendor"
    if s.startswith("contact"):
        return "Contacted"
    return "Not Started"


def note(parts: list[tuple[str, object]]) -> str | None:
    bits = [f"{k}: {clean(v)}" for k, v in parts if clean(v)]
    return " | ".join(bits) if bits else None


def bcsb_locations() -> list[dict]:
    ws = openpyxl.load_workbook(BCSB, read_only=True, data_only=True)["Master List"]
    out, seen = [], set()
    for r in ws.iter_rows(min_row=2, values_only=True):
        r = list(r) + [None] * 30
        name = clean(r[1])
        if not name or name.upper() == "EXAMPLE" or name.lower().startswith("school name"):
            continue
        if name.lower() in seen:
            continue
        seen.add(name.lower())
        zone = clean(r[0])
        zone = zone if zone and zone.isdigit() else None
        cur = note([("Agents assigned", r[2]), ("Date assigned", r[3]), ("Status", r[4]), ("Notes", r[5]),
                    ("Dates scheduled", r[6]), ("Total premium", r[8]), ("Schedule with", r[9]),
                    ("Good Guy Letter", r[13])])
        prev = note([("Worked by", r[15]), ("Status", r[16]), ("Notes", r[17]), ("Dates scheduled", r[18]),
                     ("Total premium", r[20]), ("Schedule with", r[21])])
        notes = " / ".join(x for x in (cur and f"2026-27 master list — {cur}", prev and f"2025-26 — {prev}") if x)
        out.append({
            "name": name, "zone": zone, "status": map_status(r[4]),
            "contact": clean(r[10]) or clean(r[22]) or clean(r[9]) or clean(r[21]),
            "email": clean(r[11]) or clean(r[23]), "phone": clean(r[12]) or clean(r[24]),
            "staff": to_int(r[7]) or to_int(r[19]), "notes": notes or None, "address": None, "ref": None,
        })
    return out


def mdcps_locations() -> list[dict]:
    wb = openpyxl.load_workbook(MDCPS, read_only=True, data_only=True)
    tracking: dict[str, list] = {}
    for sheet in ("North Region", "Central Region", "South Region", "AC Region", "Adult Ed"):
        if sheet not in wb.sheetnames:
            continue
        for r in wb[sheet].iter_rows(min_row=5, values_only=True):
            r = list(r) + [None] * 30
            if clean(r[1]):
                tracking[clean(r[1])] = r
    out, seen = [], set()
    for r in wb["School Directory"].iter_rows(min_row=4, values_only=True):
        r = list(r) + [None] * 10
        name, number = clean(r[0]), clean(r[2])
        if not name or (number or name).lower() in seen:
            continue
        seen.add((number or name).lower())
        t = tracking.get(number or "", [None] * 30)
        notes = note([("Directory status", r[6]), ("Agents assigned", t[7]), ("Status", t[8]),
                      ("Last worked", t[9]), ("Dates scheduled", t[11]), ("Scheduled with", t[12]),
                      ("Total premium", t[16]), ("UTD organizer", t[18]), ("UTD members", t[22]),
                      ("Eligible members", t[25]), ("Notes", t[24])])
        out.append({
            "name": name.title() if name.isupper() else name, "zone": clean(r[4]), "status": map_status(t[8]),
            "contact": clean(t[12]) or (clean(r[3]).title() if clean(r[3]) else None),
            "email": clean(t[13]) or clean(r[5]), "phone": clean(t[14]),
            "staff": to_int(t[15]), "notes": notes, "address": clean(r[1]), "ref": number,
        })
    return out


def roster() -> list[dict]:
    ws = openpyxl.load_workbook(ROSTER, read_only=True, data_only=True)["Agent Roster"]
    out = []
    for r in ws.iter_rows(min_row=4, values_only=True):
        r = list(r) + [None] * 8
        code, name = clean(r[1]), clean(r[2])
        if not name or not code or not code.startswith("JM-"):
            continue
        parts = [p for p in re.split(r"\s+", name) if p]
        email = (parts[0] + "." + parts[-1]).lower() + "@jmbenefits.com"
        email = re.sub(r"[^a-z0-9.@]", "", email)
        start = r[5].date() if isinstance(r[5], dt.datetime) else None
        out.append({"code": code, "name": name, "email": email, "status": "Active" if (clean(r[3]) or "Active") == "Active" else "Disabled",
                    "start": start})
    return out


def location_sql(account: str, rows: list[dict], region_code: str) -> list[str]:
    lines = []
    for chunk in range(0, len(rows), 200):
        vals = []
        for x in rows[chunk:chunk + 200]:
            vals.append("  (" + ", ".join([q(x["name"]), q(x["zone"]), q(x["status"]), q(x["contact"]),
                                         q((x["phone"] or "")[:40] or None), q((x["email"] or "")[:254] or None),
                                         q(x["staff"]), q(x["notes"]), q((x["address"] or "")[:300] or None),
                                         q(x["ref"])]) + ")")
        lines.append(
            "INSERT INTO location (account_id, region_id, name, district_zone, location_status, contact_name, contact_phone,\n"
            "                      contact_email, total_staff, location_notes, address, external_ref)\n"
            f"SELECT a.id, r.id, v.name, v.zone, v.status, v.contact, v.phone, v.email, v.staff::int, v.notes, v.address, v.ref\n"
            f"FROM (VALUES\n" + ",\n".join(vals) + "\n"
            ") AS v(name, zone, status, contact, phone, email, staff, notes, address, ref)\n"
            f"JOIN account a ON lower(a.name) = lower({q(account)}) AND a.deleted_at IS NULL\n"
            f"JOIN region r ON r.code = {q(region_code)} AND r.deleted_at IS NULL\n"
            "WHERE NOT EXISTS (SELECT 1 FROM location l WHERE l.account_id = a.id AND lower(l.name) = lower(v.name) AND l.deleted_at IS NULL);\n")
    return lines


def main() -> None:
    for f in (BCSB, MDCPS, ROSTER):
        if not f.exists():
            sys.exit(f"missing source file: {f}")
    b, m, people = bcsb_locations(), mdcps_locations(), roster()
    out = [
        "-- =====================================================================",
        "-- PULSE — customer data (DML), generated by database/scripts/generate_customer_dml.py",
        f"-- Generated {dt.date.today().isoformat()} from the JM Benefits spreadsheets (a subset of real data):",
        f"--   {BCSB.name}: {len(b)} Broward schools",
        f"--   {MDCPS.name}: {len(m)} Miami-Dade schools",
        f"--   {ROSTER.name}: {len(people)} roster agents",
        "-- Run after schema.sql and 01_reference_data.sql. Idempotent (skips rows that already exist).",
        "-- REVIEW BEFORE GO-LIVE: roster emails are placeholders (first.last@jmbenefits.com); all roster agents are put",
        "-- on one team 'JM Benefits' (the roster has no team split) in Broward; M-DCPS uses the Sunshine United PDA format.",
        "-- =====================================================================",
        "BEGIN;", "SET search_path TO pulse, public;", "",
        "-- Accounts",
        "INSERT INTO account (name, type, region_id, pda_format_id, status)",
        f"SELECT {q(BCSB_ACCOUNT)}, 'School District', r.id, f.id, 'Active' FROM region r, pda_format f",
        f"WHERE r.code = 'BRO' AND f.code = 'BCSB' AND NOT EXISTS (SELECT 1 FROM account WHERE lower(name) = lower({q(BCSB_ACCOUNT)}) AND deleted_at IS NULL);",
        "INSERT INTO account (name, type, region_id, pda_format_id, status)",
        f"SELECT {q(MDCPS_ACCOUNT)}, 'School District', r.id, f.id, 'Active' FROM region r, pda_format f",
        f"WHERE r.code = 'MIA' AND f.code = 'Sunshine United' AND NOT EXISTS (SELECT 1 FROM account WHERE lower(name) = lower({q(MDCPS_ACCOUNT)}) AND deleted_at IS NULL);",
        "",
        f"-- Locations: {BCSB_ACCOUNT} (district_zone = BCSB zone 1-8)",
        *location_sql(BCSB_ACCOUNT, b, "BRO"),
        f"-- Locations: {MDCPS_ACCOUNT} (district_zone = M-DCPS region N/C/S/AC/AE; external_ref = school number)",
        *location_sql(MDCPS_ACCOUNT, m, "MIA"),
        "-- Team for the current roster; it works both districts, so it covers Broward and Miami-Dade",
        f"INSERT INTO team (name) SELECT {q(TEAM)}",
        f"  WHERE NOT EXISTS (SELECT 1 FROM team WHERE lower(name) = lower({q(TEAM)}) AND deleted_at IS NULL);",
        "INSERT INTO team_region (team_id, region_id)",
        f"SELECT t.id, r.id FROM team t JOIN region r ON r.code IN ('BRO', 'MIA') AND r.deleted_at IS NULL",
        f"WHERE lower(t.name) = lower({q(TEAM)}) AND t.deleted_at IS NULL ON CONFLICT DO NOTHING;",
        "",
        "-- Roster agents (JM-015 Jojo Vathielil is the bootstrap admin from 01_reference_data.sql)",
        "INSERT INTO app_user (name, email, role, team_id, status, start_date, employee_code)",
        "SELECT v.name, v.email, 'agent', t.id, v.status, v.start::date, v.code FROM (VALUES",
        ",\n".join(f"  ({q(p['name'])}, {q(p['email'])}, {q(p['status'])}, {q(p['start'].isoformat() if p['start'] else None)}, {q(p['code'])})"
                   for p in people),
        ") AS v(name, email, status, start, code)",
        f"JOIN team t ON lower(t.name) = lower({q(TEAM)}) AND t.deleted_at IS NULL",
        "WHERE NOT EXISTS (SELECT 1 FROM app_user u WHERE (lower(u.email) = lower(v.email) OR u.employee_code = v.code) AND u.deleted_at IS NULL);",
        "",
        "-- Everyone without a credential starts on the default password (must change at first sign-in)",
        "INSERT INTO credential (user_id, password_hash, password_status)",
        "SELECT u.id, NULL, 'default' FROM app_user u WHERE NOT EXISTS (SELECT 1 FROM credential c WHERE c.user_id = u.id);",
        "", "COMMIT;", "",
    ]
    OUT.write_text("\n".join(out), encoding="utf-8")
    print(f"wrote {OUT} — {len(b)} BCSB + {len(m)} M-DCPS locations, {len(people)} roster agents")


if __name__ == "__main__":
    main()
