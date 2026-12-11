"""Accounts, locations, assignment, Log Activity, calendar, dashboards, imports and reports."""
from datetime import timedelta
from decimal import Decimal

from sqlalchemy import select

from app import models as M
from tests.conftest import TODAY, as_user


def _bcsb_setup(world):
    t = world.team()
    agent = world.user("Alyssa Johnson", team=t)
    acc = world.account()
    loc = world.location(acc)
    world.assign(loc, agent)
    fmt = world.fmt["BCSB"]
    return t, agent, acc, loc, fmt


def _pda_body(acc, loc, fmt=None, **over):
    """A Requirement_v1 entry. The same fields work at every location, whatever the account's PDA format."""
    body = {"date": TODAY.isoformat(), "accountId": str(acc.id), "locationId": str(loc.id),
            "accountKind": "Existing", "meetingMode": "In-Person", "employeeName": "Jane Doe",
            "status": "Enrolled", "deductionFrequency": "20 Pay", "deductionAmount": 20, "carrier": "Aflac",
            "totalAp": 999999, "referralCount": 3,
            "referrals": [{"type": "Individual", "name": "Bob", "contact": "305-555-9876"},
                          {"type": "Group", "name": "Acme HR", "contact": "hr@acme.example"}],
            "notes": "Spouse interested"}
    body.update(over)
    return body


# ---------------- Accounts / locations / assignment ----------------
def test_acc03_disable_clears_assignments_and_acc04_delete_blocked(world):
    _, agent, acc, loc, _ = _bcsb_setup(world)
    world.entry(agent, loc)
    api = as_user(world.admin)
    r = api.post(f"/accounts/{acc.id}/disable")
    assert r.status_code == 200 and r.json()["unassigned"] == 1
    board = api.get("/assignments").json()["items"]
    assert board[0]["statusKey"] == "disabled" and board[0]["assignment"] is None
    r = api.delete(f"/accounts/{acc.id}")
    assert r.status_code == 409 and "Disable it instead" in r.json()["detail"]


def test_adloc02_location_inherits_region_and_delete_rules(world):
    acc = world.account(region=world.region2)
    api = as_user(world.admin)
    r = api.post("/locations", {"accountId": str(acc.id), "name": "New Site"})
    assert r.status_code == 201 and r.json()["regionName"] == "Miami-Dade"
    assert api.delete(f"/locations/{r.json()['id']}").status_code == 200


def test_hierarchy_location_region_follows_account(world):
    """Region > Account > Location: a location is always in its account's region."""
    acc = world.account()                      # Broward
    l1, l2 = world.location(acc, "L1"), world.location(acc, "L2")
    # The database refuses a mismatch: a location written with another region gets the account's region.
    l1.region_id = world.region2.id
    world.db.commit()
    world.db.refresh(l1)
    assert l1.region_id == world.region.id
    # Moving the account moves every location with it.
    api = as_user(world.admin)
    r = api.patch(f"/accounts/{acc.id}", {"regionId": str(world.region2.id)})
    assert r.status_code == 200
    for loc in (l1, l2):
        world.db.refresh(loc)
        assert loc.region_id == world.region2.id
    log = world.db.scalars(select(M.AuditLog).where(M.AuditLog.entity == "account", M.AuditLog.action == "update")).all()
    assert log[-1].after["locations_moved"] == 2


def test_imp_location_region_must_match_account(world):
    world.account()                            # Broward County Public Schools, in Broward
    api = as_user(world.admin)
    csv = (b"Account Name,Account Type,Location Name,Region\n"
           b"Broward County Public Schools,School District,Miami Senior High,Miami-Dade\n"
           b"New Co,Business,Site A,MIA\n"
           b"New Co,Business,Site B,Broward\n"
           b"New Co,Business,Site C,Miami-Dade\n")
    j = api.post("/imports/locations", files={"file": ("h.csv", csv, "text/csv")}).json()
    assert [r["error"] for r in j["rows"]] == ["region must match the account's region (Broward)", None,
                                               "region must match the account's region (Miami-Dade)", None]
    api.post(f"/imports/{j['id']}/commit")
    assert _wait_committed(api, j["id"])["importedRows"] == 2
    locs = world.db.scalars(select(M.Location).join(M.Account).where(M.Account.name == "New Co")).all()
    assert {l.region_id for l in locs} == {world.region2.id}


def test_asg02_03_assign_rules(world):
    t = world.team()
    a1, a2 = world.user("Agent One", team=t), world.user("Agent Two", team=t)
    off = world.user("Off Agent", team=t, status="Disabled")
    acc = world.account()
    l1, l2 = world.location(acc, "L1"), world.location(acc, "L2")
    api = as_user(world.admin)
    base = {"locationIds": [str(l1.id)], "primaryAgentId": str(a1.id), "startDate": TODAY.isoformat()}
    assert api.post("/assignments", {**base, "secondaryAgentId": str(a1.id)}).json()["code"] == "SAME_AGENT"
    assert api.post("/assignments", {**base, "primaryAgentId": str(off.id)}).json()["code"] == "NOT_ASSIGNABLE"
    assert api.post("/assignments", {**base, "endDate": (TODAY - timedelta(days=1)).isoformat()}).json()["code"] == "BAD_DATES"
    # Bulk, idempotent, default 21-day window
    body = {**base, "locationIds": [str(l1.id), str(l2.id)], "secondaryAgentId": str(a2.id), "targetAp": 5000}
    r1 = api.post("/assignments", body, headers={"Idempotency-Key": "k1"}).json()
    r2 = api.post("/assignments", body, headers={"Idempotency-Key": "k1"}).json()
    assert r1 == r2 and r1["assigned"] == 2
    items = {x["name"]: x["assignment"] for x in api.get("/assignments").json()["items"]}
    assert items["L1"]["endDate"] == (TODAY + timedelta(days=21)).isoformat()
    # History rows are kept: reassigning ends the old row
    api.post("/assignments", {**base, "primaryAgentId": str(a2.id)})
    hist = world.db.scalars(select(M.LocationAssignment).where(M.LocationAssignment.location_id == l1.id)).all()
    assert len(hist) == 2 and sum(h.is_current for h in hist) == 1


def test_loc01_my_locations_badges_and_targets(world):
    t = world.team()
    agent = world.user("Alyssa Johnson", team=t)
    acc = world.account()
    worked, notw, exp, ended = (world.location(acc, n) for n in ("Worked", "NotWorked", "Expiring", "Ended"))
    world.assign(worked, agent, start=TODAY - timedelta(days=5), days=21, target_ap=Decimal("150"))
    world.assign(notw, agent, start=TODAY - timedelta(days=5), days=21)
    world.assign(exp, agent, start=TODAY - timedelta(days=18), days=21)
    world.assign(ended, agent, start=TODAY - timedelta(days=30), days=21)
    world.entry(agent, worked, ap="200")
    world.entry(agent, exp, d=TODAY - timedelta(days=2))
    items = {x["name"]: x for x in as_user(agent).get("/locations/mine").json()["items"]}
    assert items["Worked"]["activity"]["badge"] == "worked"
    assert items["Worked"]["activity"]["progress"]["met"] is True
    assert items["NotWorked"]["activity"]["badge"] == "not_worked"
    assert items["Expiring"]["activity"]["badge"] == "expiring"
    assert items["Ended"]["activity"]["badge"] == "ended"


def test_loc03_agent_edits_field_details(world):
    t, agent, acc, loc, _ = _bcsb_setup(world)
    other = world.user("Not Assigned", team=t)
    body = {"locationStatus": "Scheduled", "address": "1 New Rd", "contactName": "Ms. Jones"}
    assert as_user(other).patch(f"/locations/{loc.id}/field-details", body).status_code == 403
    r = as_user(agent).patch(f"/locations/{loc.id}/field-details", body)
    assert r.status_code == 200 and r.json()["locationStatus"] == "Scheduled" and r.json()["address"] == "1 New Rd"


# ---------------- Log Activity ----------------
def test_act_same_form_for_every_location(world):
    _, agent, acc, loc, fmt = _bcsb_setup(world)
    gen = world.account("Coastal Logistics Co.", fmt="Generic", type_="Business")
    gloc = world.location(gen, "Pompano DC")
    world.assign(gloc, agent)
    api = as_user(agent)
    opts = api.get("/activity/options").json()
    assert sorted(a["name"] for a in opts["accounts"]) == sorted([acc.name, gen.name])
    for a, l in ((acc, loc), (gen, gloc)):   # BCSB (PDA) and Generic accounts take the same entry
        r = api.post("/activity-entries", _pda_body(a, l))
        assert r.status_code == 201, r.text
        e = r.json()
        assert e["totalAp"] == 400.0            # 20 × 20 pay periods; client value ignored (REQ-ACT-06)
        assert e["carrier"] == "Aflac" and e["deductionAmount"] == 20
        assert e["referralCount"] == 3          # Number of Referrals, with two named
        assert e["notes"] == "Spouse interested"
    assert len(api.get("/referrals").json()["items"]) == 4
    assert not world.db.scalars(select(M.PdaDetails)).all()


def test_act07_validation(world):
    _, agent, acc, loc, fmt = _bcsb_setup(world)
    api = as_user(agent)
    cases = [
        ({"date": (TODAY + timedelta(days=1)).isoformat()}, "FUTURE_DATE"),
        ({"deductionFrequency": "Daily"}, "BAD_FREQUENCY"),
        ({"deductionAmount": None}, "AMOUNT_REQUIRED"),
        ({"deductionAmount": 0}, "AMOUNT_REQUIRED"),
        ({"carrier": "Acme Life"}, "BAD_CARRIER"),
        ({"referralCount": 1}, "BAD_REFERRAL_COUNT"),
        ({"referrals": [{"type": "Group", "name": " "}]}, "BAD_REFERRAL"),
    ]
    for over, code in cases:
        r = api.post("/activity-entries", _pda_body(acc, loc, fmt, **over))
        assert r.json().get("code") == code, (over, r.text)
    # Date of birth, email and cell are not on the Requirement_v1 form.
    assert api.post("/activity-entries", _pda_body(acc, loc, fmt)).status_code == 201


def test_act_generic_and_waived(world):
    t = world.team()
    agent = world.user("Gen Agent", team=t)
    acc = world.account("Coastal Logistics Co.", fmt="Generic", type_="Business")
    loc = world.location(acc, "Pompano DC")
    world.assign(loc, agent)
    api = as_user(agent)
    base = {"date": TODAY.isoformat(), "accountId": str(acc.id), "locationId": str(loc.id), "employeeName": "Jo",
            "status": "Enrolled", "deductionFrequency": "Bi-Weekly", "carrier": "Aflac"}
    assert api.post("/activity-entries", base).json()["code"] == "AMOUNT_REQUIRED"
    r = api.post("/activity-entries", {**base, "deductionAmount": 12.5})
    assert r.json()["totalAp"] == 325.0
    r = api.post("/activity-entries", {"date": TODAY.isoformat(), "accountId": str(acc.id), "locationId": str(loc.id),
                                       "employeeName": "Fu Person", "status": "Follow-Up"})
    assert r.status_code == 201 and r.json()["totalAp"] == 0
    fus = api.get("/follow-ups?status=Open").json()["items"]   # REQ-ACT-09
    assert [f["employeeName"] for f in fus] == ["Fu Person"]


def test_act10_no_assigned_locations_and_wrong_date(world):
    t = world.team()
    agent = world.user("Lonely Agent", team=t)
    acc = world.account()
    loc = world.location(acc)
    api = as_user(agent)
    assert api.get("/activity/options").json()["accounts"] == []
    body = {"date": TODAY.isoformat(), "accountId": str(acc.id), "locationId": str(loc.id), "employeeName": "X",
            "status": "Waived"}
    assert api.post("/activity-entries", body).json()["code"] == "NO_ASSIGNED_LOCATIONS"
    world.assign(loc, agent, start=TODAY + timedelta(days=3), days=21)  # window starts later
    assert api.post("/activity-entries", body).json()["code"] == "NOT_ASSIGNED_ON_DATE"


def test_admin_can_log_activity(world):
    """Changed 2026-12-06: admins can log activity at any location (it was 403 before)."""
    _, _, acc, loc, fmt = _bcsb_setup(world)
    assert as_user(world.admin).post("/activity-entries", _pda_body(acc, loc, fmt)).status_code == 201


def test_act11_edit_window(world):
    _, agent, acc, loc, fmt = _bcsb_setup(world)
    old = world.entry(agent, loc, d=TODAY - timedelta(days=10), status="Waived")
    api = as_user(agent)
    assert api.delete(f"/activity-entries/{old.id}").json()["code"] == "EDIT_WINDOW_CLOSED"
    new = world.entry(agent, loc, status="Waived")
    assert api.delete(f"/activity-entries/{new.id}").status_code == 200


def test_my_activity_search_and_can_change(world):
    t, agent, acc, loc, fmt = _bcsb_setup(world)
    other = world.user("Other Agent", team=t)
    world.assign(world.location(acc, "Other School"), other)
    api = as_user(agent)
    api.post("/activity-entries", _pda_body(acc, loc, fmt, employeeName="Maria Lopez", notes="Call back Tuesday"))
    api.post("/activity-entries", _pda_body(acc, loc, fmt, employeeName="Sam Hill", status="Waived"))
    world.entry(agent, loc, d=TODAY - timedelta(days=10), status="Waived")
    r = api.get(f"/activity-entries?agentId={agent.id}").json()
    assert len(r["items"]) == 3 and r["editWindowDays"] == 7
    assert [i["canChange"] for i in r["items"]] == [True, True, False]   # newest first; the 10-day-old one is locked
    names = lambda qs: sorted(i["employeeName"] for i in api.get(f"/activity-entries?agentId={agent.id}&{qs}").json()["items"])
    assert names("q=maria") == ["Maria Lopez"]
    assert names("q=TUESDAY") == ["Maria Lopez"]                         # notes, any case
    assert len(names(f"q={loc.name.split()[0]}")) == 3                   # location name
    assert names("q=100%25") == []                                       # % is literal, not a wildcard
    assert names("status=Waived&q=sam") == ["Sam Hill"]
    # Another agent's entries never show, and the owner check holds on cancel.
    assert as_user(other).get(f"/activity-entries?agentId={agent.id}").status_code == 403
    mine = r["items"][0]
    assert as_user(other).post(f"/activity-entries/{mine['id']}/cancel", {"reason": "nope"}).status_code == 403


def test_my_activity_cancel_with_reason(world):
    _, agent, acc, loc, fmt = _bcsb_setup(world)
    api = as_user(agent)
    e = api.post("/activity-entries", _pda_body(acc, loc, fmt)).json()
    fu = api.post("/activity-entries", _pda_body(acc, loc, fmt, employeeName="Fu Person", status="Follow-Up")).json()
    kpis = lambda: api.get(f"/metrics/kpis?agentId={agent.id}").json()["kpis"]
    before = kpis()
    assert api.post(f"/activity-entries/{e['id']}/cancel", {"reason": "  "}).json()["code"] == "REASON_REQUIRED"
    assert api.post(f"/activity-entries/{e['id']}/cancel", {"reason": "Duplicate"}, headers={"If-Match": f'"{e["version"] + 5}"'}).status_code == 409
    r = api.post(f"/activity-entries/{e['id']}/cancel", {"reason": " Duplicate of an earlier entry "}, headers={"If-Match": f'"{e["version"]}"'})
    assert r.status_code == 200, r.text
    c = r.json()
    assert c["cancelled"] and c["cancelReason"] == "Duplicate of an earlier entry" and not c["canChange"]
    # Gone from the live list, KPIs and referrals; listed with its reason when asked for.
    assert [i["id"] for i in api.get(f"/activity-entries?agentId={agent.id}").json()["items"]] == [fu["id"]]
    listed = api.get(f"/activity-entries?agentId={agent.id}&includeCancelled=true").json()["items"]
    assert {i["id"]: i["cancelled"] for i in listed} == {e["id"]: True, fu["id"]: False}
    assert [i["id"] for i in api.get(f"/activity-entries?agentId={agent.id}&status=Cancelled").json()["items"]] == [e["id"]]
    assert api.get(f"/activity-entries?agentId={agent.id}&includeCancelled=true&q=duplicate").json()["items"][0]["id"] == e["id"]
    after = kpis()
    assert before["totalAp"] == 400.0 and after["totalAp"] == 0.0     # the cancelled enrollment no longer counts
    assert len(api.get("/referrals").json()["items"]) == 2               # only the follow-up entry's referrals remain
    # A cancelled entry can't be edited or cancelled again.
    assert api.post(f"/activity-entries/{e['id']}/cancel", {"reason": "again"}).status_code == 404
    assert api.patch(f"/activity-entries/{e['id']}", _pda_body(acc, loc, fmt)).status_code == 404
    # Cancelling a follow-up removes its open follow-up; the reason is audited.
    api.post(f"/activity-entries/{fu['id']}/cancel", {"reason": "Wrong employee"})
    assert api.get("/follow-ups?status=Open").json()["items"] == []
    log = world.db.scalars(select(M.AuditLog).where(M.AuditLog.action == "cancel")).all()
    assert sorted(a.after["reason"] for a in log) == ["Duplicate of an earlier entry", "Wrong employee"]


def test_my_activity_cancel_outside_window_and_admin(world):
    _, agent, acc, loc, fmt = _bcsb_setup(world)
    old = world.entry(agent, loc, d=TODAY - timedelta(days=10), status="Waived")
    assert as_user(agent).post(f"/activity-entries/{old.id}/cancel", {"reason": "Too late"}).json()["code"] == "EDIT_WINDOW_CLOSED"
    assert as_user(world.admin).post(f"/activity-entries/{old.id}/cancel", {"reason": "Admin"}).status_code == 403


# ---------------- Prospects ----------------
def test_prospects_rules(world):
    t = world.team()
    leader = world.user("Lee Leader", role="team_leader", team=t)
    agent = world.user("Ann Agent", team=t)
    a = as_user(agent)
    assert a.post("/prospects", {"business": "Acme", "contactName": "Bo"}).json()["code"] == "CONTACT_REQUIRED"
    p = a.post("/prospects", {"business": "Acme", "contactName": "Bo", "phone": "305-555-0000"}).json()
    lead = as_user(leader)
    assert lead.get("/prospects").json()["items"] == []
    assert [x["business"] for x in lead.get("/prospects?scope=team").json()["items"]] == ["Acme"]
    assert lead.patch(f"/prospects/{p['id']}", {"business": "X", "contactName": "Y", "phone": "1"}).status_code == 403
    assert a.get("/prospects?scope=team").status_code == 403


# ---------------- Calendar ----------------
def test_cal05_07_assign_work_alert_and_ack(world):
    t = world.team()
    leader = world.user("Lee Leader", role="team_leader", team=t)
    agent = world.user("Ann Agent", team=t)
    other_team = world.team("Metro Team")
    outsider = world.user("Out Sider", team=other_team)
    acc = world.account()
    loc = world.location(acc)
    lead = as_user(leader)
    body = {"mode": "assign", "type": "enrollment", "agentId": str(agent.id), "locationId": str(loc.id),
            "date": (TODAY + timedelta(days=1)).isoformat(), "start": "09:00", "end": "11:00"}
    assert lead.post("/events", body).json()["code"] == "INTERVIEWS_REQUIRED"
    assert lead.post("/events", {**body, "agentId": str(outsider.id), "interviews": 5}).json()["code"] == "NOT_YOUR_TEAM"
    ev = lead.post("/events", {**body, "interviews": 8}).json()
    assert ev["title"] == "Enrollment session — Miramar High School" and ev["status"] == "Assigned"
    ag = as_user(agent)
    work = ag.get("/me/assigned-work").json()
    assert work["newCount"] == 1 and work["items"][0]["isNew"]
    ag.post("/assignments/ack", {"eventIds": []})
    assert ag.get("/me/assigned-work").json()["newCount"] == 0
    # Completing
    r = ag.post(f"/events/{ev['id']}/complete", {"completed": True})
    assert r.json()["status"] == "Completed"


def test_cal_permissions_and_visibility(world):
    t = world.team()
    leader = world.user("Lee Leader", role="team_leader", team=t)
    agent = world.user("Ann Agent", team=t)
    agent2 = world.user("Bea Agent", team=t)
    by_admin = world.event("sitevisit", [agent], assigned_by=world.admin)
    personal = world.event("other", [agent2], status=None)
    team_meeting = world.event("meeting", [], team=t, status=None)
    lead = as_user(leader)
    assert lead.patch(f"/events/{by_admin.id}", {"type": "sitevisit", "date": TODAY.isoformat(), "start": "09:00",
                                                 "end": "10:00", "agentId": str(agent.id)}).status_code == 403
    rng = f"/events?from={TODAY.isoformat()}&to={(TODAY + timedelta(days=6)).isoformat()}"
    ids = {e["id"] for e in as_user(agent).get(rng).json()["items"]}
    assert str(by_admin.id) in ids and str(team_meeting.id) in ids and str(personal.id) not in ids
    assert any(e["type"] == "holiday" for e in as_user(agent).get(
        "/events?from=2026-11-01&to=2026-11-30").json()["items"]) is False  # no holidays loaded in tests
    assert as_user(agent).get(rng + f"&userId={agent2.id}").status_code == 403


def test_cal_holidays_merge_and_read_only(world):
    from app.jobs import refresh_holidays
    refresh_holidays(use_network=False)
    t = world.team()
    agent = world.user("Ann Agent", team=t)
    items = as_user(agent).get("/events?from=2026-11-01&to=2026-11-30").json()["items"]
    hol = [e for e in items if e["type"] == "holiday"]
    assert {h["title"] for h in hol} == {"Veterans Day", "Thanksgiving Day"}
    assert all(h["readOnly"] and not h["canEdit"] for h in hol)


def test_cal08_reassign_resets_assigned_at(world):
    t = world.team()
    a1, a2 = world.user("Ann Agent", team=t), world.user("Bea Agent", team=t)
    api = as_user(world.admin)
    body = {"mode": "assign", "type": "followup", "agentId": str(a1.id), "date": TODAY.isoformat(),
            "start": "13:00", "end": "14:00"}
    ev = api.post("/events", body).json()
    from app import clock
    from datetime import datetime, timezone
    clock.freeze(clock.now() + timedelta(hours=2))
    ev2 = api.patch(f"/events/{ev['id']}", {**body, "agentId": str(a2.id)}).json()
    assert ev2["assignedAt"] != ev["assignedAt"] and ev2["userIds"] == [str(a2.id)]


def test_rule04_unscheduled_agents(world):
    t = world.team()
    busy, idle = world.user("Busy Agent", team=t), world.user("Idle Agent", team=t)
    world.event("enrollment", [busy], interviews=5, assigned_by=world.admin)
    world.event("timeoff", [idle], status=None)  # time off doesn't count
    names = [u["name"] for u in as_user(world.admin).get("/metrics/unscheduled").json()["items"]]
    assert names == ["Idle Agent"]


# ---------------- Dashboards: worked example through the API (§5.4) ----------------
def test_weekly_plan_worked_example_api(world):
    t = world.team()
    alyssa = world.user("Alyssa Johnson", team=t)
    acc = world.account()
    loc = world.location(acc)
    world.assign(loc, alyssa)
    # 17 interviews in the last 30 days, 9 enrolled, $7,596.30 AP (none this week, which started today)
    aps = ["844.03"] * 8 + ["844.06"]
    for i, ap in enumerate(aps):
        world.entry(alyssa, loc, d=TODAY - timedelta(days=1 + i), ap=ap)
    for i in range(8):
        world.entry(alyssa, loc, d=TODAY - timedelta(days=2 + i), status="Waived")
    for n in (10, 6, 10, 6):
        world.event("enrollment", [alyssa], interviews=n, assigned_by=world.admin)
    api = as_user(alyssa)
    api.put(f"/users/{alyssa.id}/weekly-goals/{TODAY.isoformat()}", {"apvGoal": 6000})
    p = api.get("/metrics/weekly-plan").json()
    assert p["weekNumber"] == 47 and p["basis"] == "agent"
    assert p["ppiUsed"] == 446.84 and round(p["closingRatioUsed"], 3) == 0.529
    assert p["remainingPeopleToSee"] == 14 and p["interviewsRemaining"] == 32 and p["projectedEnrollments"] == 17
    assert round(p["projectedPremium"]) == 7596
    k = api.get("/metrics/kpis?range=month").json()["kpis"]
    assert (k["seen"], k["closed"], k["totalAp"]) == (17, 9, 7596.30)


def test_mdash_region_attribution_by_account(world):
    """Region > Account > Location: activity counts in its account's region, whichever team the agent is on."""
    t_bro = world.team("Coastal Team", world.region)
    a_bro = world.user("Bro Agent", team=t_bro)
    bro_loc = world.location(world.account())                                        # Broward account
    mia_loc = world.location(world.account("Miami-Dade County Public Schools", region=world.region2), "Miami Senior High")
    world.entry(a_bro, bro_loc, ap="100")
    world.entry(a_bro, mia_loc, ap="300")      # a Broward-team agent working a Miami-Dade school
    api = as_user(world.admin)
    items = {r["regionName"]: r for r in api.get("/metrics/by-region").json()["items"]}
    assert items["Broward"]["totalAp"] == 100 and items["Miami-Dade"]["totalAp"] == 300
    assert items["Broward"]["agentCount"] == 1 and items["Miami-Dade"]["agentCount"] == 1
    assert items["Orange"]["agentCount"] == 0
    bro = api.get(f"/metrics/kpis?regionId={world.region.id}").json()["kpis"]
    mia = api.get(f"/metrics/kpis?regionId={world.region2.id}").json()["kpis"]
    assert bro["totalAp"] == 100 and mia["totalAp"] == 300


# ---------------- Imports ----------------
CSV = (b"Account Name,Account Type,Location Name,Region\n"
       b"Broward County Public Schools,School District,Miramar High School,Broward\n"
       b"Coastal Logistics Co.,Business,Pompano Distribution Center,bro\n"
       b",Business,No Account,Broward\n"
       b"Bad Type Co,Restaurant,Site,Broward\n"
       b"Acme,Business,,Broward\n"
       b"Acme,Business,Site,Nowhere\n")


def _wait_committed(api, jid):
    for _ in range(50):
        j = api.get(f"/imports/{jid}").json()
        if j["status"] in ("committed", "failed"):
            return j
    return j


def test_imp_preview_commit_and_idempotent(world):
    api = as_user(world.admin)
    j = api.post("/imports/locations", files={"file": ("locs.csv", CSV, "text/csv")}).json()
    errs = [r["error"] for r in j["rows"] if r["status"] == "Error"]
    assert errs == ["missing account name", "invalid account type", "missing location name", "unknown region"]
    assert j["readyRows"] == 2
    api.post(f"/imports/{j['id']}/commit", headers={"Idempotency-Key": "imp-1"})
    done = _wait_committed(api, j["id"])
    assert done["status"] == "committed" and done["importedRows"] == 2 and done["skippedRows"] == 4
    accs = {a["name"]: a for a in api.get("/accounts").json()["items"]}
    assert accs["Coastal Logistics Co."]["pdaFormat"] == "Generic"   # REQ-IMP-03
    again = api.post("/imports/locations", files={"file": ("locs.csv", CSV, "text/csv")}).json()
    assert again["duplicateOf"] == j["id"]
    report = api.get(f"/imports/{j['id']}/errors.csv").text
    assert "unknown region" in report


def test_usr07_roster_import(world):
    t = world.team("Coastal Team")
    world.user("Existing Agent", team=t)
    api = as_user(world.admin)
    csv = (b"Name,Email,Team,Role\nJane Doe,jane.doe@jmbenefits.com,Coastal Team,Agent\n"
           b"Dup,existing.agent@jmbenefits.com,Coastal Team,Agent\nNo Team,nt@jmbenefits.com,Nope,Agent\n"
           b"Bad Role,br@jmbenefits.com,Coastal Team,Boss\n")
    j = api.post("/users/import", files={"file": ("r.csv", csv, "text/csv")}).json()
    assert [r["error"] for r in j["rows"]] == [None, "duplicate email", "unknown team", "role must be Agent or Team Leader"]
    api.post(f"/imports/{j['id']}/commit")
    assert _wait_committed(api, j["id"])["importedRows"] == 1


# ---------------- Reports ----------------
def test_rpt_csv_export_no_ssn(world):
    _, agent, acc, loc, fmt = _bcsb_setup(world)
    as_user(agent).post("/activity-entries", _pda_body(acc, loc, fmt))
    api = as_user(world.admin)
    r = api.get("/reports/production?format=csv")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert "Alyssa Johnson" in r.text and "1234" not in r.text
    for name in ("leaderboard", "unworked", "referrals", "followups"):
        assert api.get(f"/reports/{name}").status_code == 200


def test_cal_admin_other_event_for_everyone_and_multi_day(world):
    t, t2 = world.team(), world.team("Metro Team")
    a1, a2 = world.user("Ann Agent", team=t), world.user("Bea Agent", team=t2)
    lead = world.user("Lee Leader", role="team_leader", team=t)
    api = as_user(world.admin)
    first, last = TODAY + timedelta(days=1), TODAY + timedelta(days=3)
    body = {"mode": "event", "type": "other", "who": "company", "title": "Company offsite",
            "date": first.isoformat(), "endDate": last.isoformat(), "start": "09:00", "end": "17:00"}
    ev = api.post("/events", body).json()
    assert ev["teamId"] is None and ev["userIds"] == [] and ev["endDate"] == last.isoformat() and not ev["allDay"]
    # Everyone sees it on every day it spans
    for u in (a1, a2, lead):
        for d in (first, TODAY + timedelta(days=2), last):
            items = as_user(u).get(f"/events?from={d.isoformat()}&to={d.isoformat()}").json()["items"]
            assert str(ev["id"]) in {e["id"] for e in items}
    # Only admins add company-wide "other"
    assert as_user(lead).post("/events", body).status_code == 403
    assert api.post("/events", {**body, "endDate": TODAY.isoformat()}).json()["code"] == "BAD_DATES"


def test_cal_assign_site_visit_no_longer_offered(world):
    t = world.team()
    agent = world.user("Ann Agent", team=t)
    loc = world.location(world.account())
    api = as_user(world.admin)
    body = {"mode": "assign", "type": "sitevisit", "agentId": str(agent.id), "locationId": str(loc.id),
            "date": TODAY.isoformat(), "start": "09:00", "end": "10:00"}
    assert api.post("/events", body).json()["code"] == "BAD_TYPE"
    old = world.event("sitevisit", [agent], assigned_by=world.admin, loc=loc)
    assert api.patch(f"/events/{old.id}", body).status_code == 200   # existing site visits stay editable


def test_admin_location_details_on_add_and_edit(world):
    acc = world.account()
    api = as_user(world.admin)
    body = {"accountId": str(acc.id), "name": "Northwood Elementary", "address": "1 Main St, Miami, FL",
            "contactPhone": "305-555-0100", "totalStaff": 85, "contactName": "Pat Lee", "contactEmail": "pat@school.example"}
    loc = api.post("/locations", body).json()
    assert (loc["address"], loc["contactName"], loc["contactPhone"], loc["contactEmail"], loc["totalStaff"]) == \
        ("1 Main St, Miami, FL", "Pat Lee", "305-555-0100", "pat@school.example", 85)
    assert api.post("/locations", {**body, "name": "X", "contactEmail": "nope"}).json()["code"] == "BAD_EMAIL"
    assert api.post("/locations", {**body, "name": "Y", "totalStaff": -1}).json()["code"] == "BAD_EMPLOYEES"
    r = api.patch(f"/locations/{loc['id']}", {"name": "Northwood Elem", "contactName": "", "totalStaff": 90}).json()
    assert r["name"] == "Northwood Elem" and r["contactName"] is None and r["totalStaff"] == 90
    assert r["address"] == "1 Main St, Miami, FL"   # fields not sent stay as they were
    agent = world.user("Ann Agent", team=world.team())
    assert as_user(agent).patch(f"/locations/{loc['id']}", {"totalStaff": 1}).status_code == 403


def test_assignment_notes_for_agents(world):
    t = world.team()
    agent = world.user("Ann Agent", team=t)
    acc = world.account()
    l1, l2 = world.location(acc), world.location(acc, "Second Site")
    api = as_user(world.admin)
    base = {"primaryAgentId": str(agent.id), "startDate": TODAY.isoformat()}
    api.post("/assignments", {**base, "locationIds": [str(l1.id)], "notes": " Ask for Ms. Diaz at the front desk "})
    mine = {x["id"]: x for x in as_user(agent).get("/locations/mine").json()["items"]}
    assert mine[str(l1.id)]["assignment"]["notes"] == "Ask for Ms. Diaz at the front desk"
    # Bulk assign with no notes keeps each location's notes
    api.post("/assignments", {**base, "locationIds": [str(l1.id), str(l2.id)]})
    board = {x["id"]: x for x in api.get("/assignments").json()["items"]}
    assert board[str(l1.id)]["assignment"]["notes"] == "Ask for Ms. Diaz at the front desk"
    assert board[str(l2.id)]["assignment"]["notes"] is None


def test_log_activity_payroll_deduction_rows(world):
    _, agent, acc, loc, _ = _bcsb_setup(world)
    admin = as_user(world.admin)
    chubb = admin.post("/carriers", {"name": "Chubb"}).json()
    aflac = admin.post("/carriers", {"name": "Aflac"}).json()
    accident = admin.post(f"/carriers/{chubb['id']}/products", {"name": "Accident"}).json()
    term = admin.post(f"/carriers/{chubb['id']}/products", {"name": "LifeTime Benefit Term"}).json()
    ghi = admin.post(f"/carriers/{aflac['id']}/products", {"name": "Group Hospital Indemnity"}).json()
    api = as_user(agent)
    opts = api.get("/activity/options").json()
    assert [c["name"] for c in opts["carriers"]] == ["Aflac", "Chubb"]
    assert opts["accounts"][0]["locations"][0]["cityState"] == "Miramar, FL"
    lines = [{"carrierProductId": accident["id"], "currentDeduction": 25, "changeDeduction": 0},
             {"carrierProductId": term["id"], "currentDeduction": 0, "changeDeduction": 15},
             {"carrierProductId": ghi["id"], "currentDeduction": 10, "changeDeduction": -10}]
    pda = {"employeeId": "DEMO-1042", "union": "UTD", "pdaDate": TODAY.isoformat(),
           "deductionStartDate": TODAY.isoformat(), "pdaStatus": "Signed", "signatureDate": TODAY.isoformat()}
    body = _pda_body(acc, loc, carrier=None, deductionAmount=None, productLines=lines, pdaForm=pda)
    e = api.post("/activity-entries", body).json()
    # $15 newly written x 20 pays; the existing $25 and the stopped $10 are left out
    assert e["totalAp"] == 300 and e["carrier"] == "Multiple"
    assert [(p["carrier"], p["product"], p["total"]) for p in e["productLines"]] == [
        ("Chubb", "Accident", 25), ("Chubb", "LifeTime Benefit Term", 15), ("Aflac", "Group Hospital Indemnity", 0)]
    assert e["pda"]["union"] == "UTD" and e["pda"]["pdaStatus"] == "Signed" and e["pda"]["employeeExtId"] == "DEMO-1042"
    bad = lambda **o: api.post("/activity-entries", {**body, **o}).json()["code"]
    assert bad(productLines=[lines[0], lines[0]]) == "DUPLICATE_PRODUCT"
    assert bad(productLines=[{**lines[0], "changeDeduction": -30}]) == "BAD_DEDUCTION"
    assert bad(productLines=[{**lines[0], "carrierProductId": str(acc.id)}]) == "BAD_PRODUCT"
    # Renaming the product later doesn't change the saved entry
    admin.patch(f"/carrier-products/{term['id']}", {"name": "Term Life"})
    assert api.get(f"/activity-entries/{e['id']}").json()["productLines"][1]["product"] == "LifeTime Benefit Term"


def test_admin_logs_anywhere_and_sees_all_activity(world):
    _, agent, acc, loc, _ = _bcsb_setup(world)
    other_acc = world.account("Miami-Dade County Public Schools", fmt="BCSB")
    other_loc = world.location(other_acc, "North Miami Elementary")           # assigned to nobody
    admin = as_user(world.admin)
    opts = admin.get("/activity/options").json()
    assert {l["name"] for a in opts["accounts"] for l in a["locations"]} == {"Miramar High School", "North Miami Elementary"}
    mine = admin.post("/activity-entries", _pda_body(other_acc, other_loc, employeeName="Admin Logged",
                                                     date=(TODAY - timedelta(days=1)).isoformat())).json()
    assert mine["agentId"] == str(world.admin.id) and admin.get(f"/activity-entries/{mine['id']}").json()["canChange"]
    theirs = as_user(agent).post("/activity-entries", _pda_body(acc, loc, employeeName="Agent Logged")).json()
    items = admin.get("/activity-entries").json()["items"]
    assert [e["employeeName"] for e in items] == ["Agent Logged", "Admin Logged"]             # newest activity date first
    assert [e["canChange"] for e in items] == [False, True]                                    # admin edits only their own
    assert [e["id"] for e in admin.get(f"/activity-entries?accountId={other_acc.id}").json()["items"]] == [mine["id"]]
    assert [e["id"] for e in admin.get(f"/activity-entries?agentId={agent.id}").json()["items"]] == [theirs["id"]]
    logged = admin.get("/activity-entries?sort=logged").json()["items"]
    assert [e["employeeName"] for e in logged] == ["Agent Logged", "Admin Logged"]
    assert admin.patch(f"/activity-entries/{theirs['id']}", _pda_body(acc, loc)).status_code == 403


def test_admin_exports_activity_logs_to_excel(world):
    import io
    import zipfile
    _, agent, acc, loc, _ = _bcsb_setup(world)
    admin = as_user(world.admin)
    as_user(agent).post("/activity-entries", _pda_body(acc, loc, employeeName="Exported <One> & Co"))
    r = admin.get(f"/activity-entries/export?agentId={agent.id}&sort=logged")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    assert ".xlsx" in r.headers["content-disposition"]
    z = zipfile.ZipFile(io.BytesIO(r.content))
    assert z.testzip() is None
    sheet = z.read("xl/worksheets/sheet1.xml").decode()
    assert "Exported &lt;One&gt; &amp; Co" in sheet and "Miramar High School" in sheet
    assert '<row r="2">' in sheet and '<row r="3">' not in sheet
    assert '<sheet name="Payroll Deductions"' in z.read("xl/workbook.xml").decode()
    # Agents export only what they can see.
    other = as_user(agent).get(f"/activity-entries/export?agentId={world.admin.id}")
    assert other.status_code == 403


def test_ap_breakdown_by_carrier_and_product_adds_up(world):
    _, agent, acc, loc, _ = _bcsb_setup(world)
    other = world.user("Other Agent", team=world.team("Other Team", world.region))
    admin = as_user(world.admin)
    chubb = admin.post("/carriers", {"name": "Chubb"}).json()
    aflac = admin.post("/carriers", {"name": "Aflac"}).json()
    term = admin.post(f"/carriers/{chubb['id']}/products", {"name": "Term Life"}).json()
    acc_p = admin.post(f"/carriers/{chubb['id']}/products", {"name": "Accident"}).json()
    ghi = admin.post(f"/carriers/{aflac['id']}/products", {"name": "Hospital"}).json()
    api = as_user(agent)
    row = lambda p, cur, ch: {"carrierProductId": p["id"], "currentDeduction": cur, "changeDeduction": ch}
    # $10.01 + $3.33 newly written x 20 pays = $266.80; the stopped Hospital deduction adds nothing
    api.post("/activity-entries", _pda_body(acc, loc, carrier=None, deductionAmount=None,
                                            productLines=[row(term, 0, 10.01), row(acc_p, 0, 3.33), row(ghi, 5, -5)]))
    api.post("/activity-entries", _pda_body(acc, loc, carrier=None, deductionAmount=None,
                                            productLines=[row(ghi, 0, 7)]))                       # $140
    api.post("/activity-entries", _pda_body(acc, loc, carrier="Colonial", deductionAmount=5))      # legacy: $100
    api.post("/activity-entries", _pda_body(acc, loc, status="Waived"))
    world.entry(other, loc, ap="1000")                                                             # not the agent's

    mine = api.get("/metrics/ap-breakdown?range=month").json()
    kpi = api.get("/metrics/kpis?range=month").json()["kpis"]["totalAp"]
    assert mine["totalAp"] == kpi == 506.80 and mine["enrollments"] == 3
    assert round(sum(c["totalAp"] for c in mine["carriers"]), 2) == kpi
    by = {c["carrier"]: c for c in mine["carriers"]}
    assert [c["carrier"] for c in mine["carriers"]] == ["Chubb", "Aflac", "Colonial"]
    assert by["Chubb"]["totalAp"] == 266.80 and by["Chubb"]["enrollments"] == 1
    assert [(p["product"], p["totalAp"]) for p in by["Chubb"]["products"]] == [("Term Life", 200.20), ("Accident", 66.60)]
    assert [(p["product"], p["totalAp"]) for p in by["Aflac"]["products"]] == [("Hospital", 140.0)]
    assert [(p["product"], p["totalAp"]) for p in by["Colonial"]["products"]] == [("Unspecified product", 100.0)]
    # An agent asking for someone else's numbers is refused; an admin sees everyone, and filters apply
    assert api.get(f"/metrics/ap-breakdown?agentId={other.id}").status_code == 403
    every = admin.get("/metrics/ap-breakdown").json()
    assert every["totalAp"] == admin.get("/metrics/kpis").json()["kpis"]["totalAp"] == 1506.80
    one = admin.get(f"/metrics/ap-breakdown?agentId={agent.id}").json()
    assert one["totalAp"] == 506.80 and one["filters"]["agentName"] == "Alyssa Johnson"
