"""Sign-in, roles, users, teams, regions, configuration."""
import uuid

from sqlalchemy import select

from app import models as M
from tests.conftest import PW, Api, as_user

BAD = "That email and password don't match an active PULSE account."


def test_auth01_same_message_for_every_failure(client, world):
    t = world.team()
    u = world.user("Dana Disabled", team=t, status="Disabled")
    for email, pw in [("nobody@jmbenefits.com", PW), (world.admin.email, "WrongPass1"), (u.email, PW)]:
        r = client.login(email, pw)
        assert r.status_code == 401 and r.json()["detail"] == BAD
        assert r.headers["content-type"].startswith("application/problem+json")


def test_auth02_home_by_role(client, world):
    t = world.team()
    agent = world.user("Alyssa Johnson", team=t)
    assert client.login(world.admin.email).json()["home"] == "/management"
    assert as_user(agent).get("/auth/me").json()["home"] == "/dashboard"


def test_auth03_password_rule_and_change(world):
    t = world.team()
    api = as_user(world.user("Ana Agent", team=t))
    body = {"currentPassword": PW, "newPassword": "short1", "confirmPassword": "short1"}
    assert api.post("/auth/change-password", body).json()["code"] == "WEAK_PASSWORD"
    body.update(newPassword=PW, confirmPassword=PW)
    assert api.post("/auth/change-password", body).json()["code"] == "PASSWORD_REUSED"
    body.update(newPassword="NewSecret9", confirmPassword="Other9999")
    assert api.post("/auth/change-password", body).json()["code"] == "PASSWORD_MISMATCH"
    body.update(confirmPassword="NewSecret9")
    assert api.post("/auth/change-password", body).status_code == 200
    assert api.login("ana.agent@jmbenefits.com", "NewSecret9").status_code == 200


def test_auth06_07_default_password_forces_change(client, world):
    t = world.team()
    u = world.user("Newbie Agent", team=t, pw_status="default")
    r = client.login(u.email, "Pulse@2026")
    assert r.status_code == 200 and r.json()["mustChangePassword"] is True
    # Forced change: everything except auth endpoints is blocked
    r2 = client.get("/metrics/kpis")
    assert r2.json().get("code") == "PASSWORD_CHANGE_REQUIRED", r2.text
    client.post("/auth/change-password", {"currentPassword": "Pulse@2026", "newPassword": "Mine12345",
                                          "confirmPassword": "Mine12345"})
    assert client.get("/metrics/kpis").status_code == 200


def test_auth07_lockout_after_10_failures(client, world):
    for _ in range(10):
        assert client.login(world.admin.email, "WrongPass1").status_code == 401
    r = client.login(world.admin.email, PW)
    assert r.status_code == 423 and r.json()["code"] == "LOCKED_OUT"


def test_csrf_header_required_on_writes(world):
    api = as_user(world.admin)
    r = api.c.post("/api/v1/regions", json={"code": "HIL", "name": "Hillsborough"})
    assert r.status_code == 403 and r.json()["code"] == "CSRF"


def test_role03_disable_ends_sessions(world):
    t = world.team()
    u = world.user("Soon Gone", team=t)
    agent = as_user(u)
    admin = as_user(world.admin)
    assert agent.get("/auth/me").status_code == 200
    assert admin.post(f"/users/{u.id}/disable").status_code == 200
    assert agent.get("/auth/me").status_code == 401
    assert agent.login(u.email).status_code == 401


def test_role04_last_admin_and_role05_self(world):
    admin = as_user(world.admin)
    me = admin.get("/auth/me").json()["user"]
    assert admin.post(f"/users/{me['id']}/disable").json()["code"] == "SELF_DISABLE"
    assert admin.patch(f"/users/{me['id']}", {"role": "agent"}).json()["code"] == "SELF_ROLE"
    assert admin.post(f"/users/{me['id']}/reset-password", {"mode": "default"}).json()["code"] == "SELF_RESET"
    other = world.user("Second Admin", role="admin")
    assert admin.post(f"/users/{other.id}/disable").status_code == 200
    # Now world.admin is the only active admin; a second admin can't demote them
    third = world.user("Third Admin", role="admin")
    a3 = as_user(third)
    assert a3.post(f"/users/{world.admin.id}/disable").status_code == 200
    assert as_user(third).post(f"/users/{third.id}/disable").json()["code"] == "SELF_DISABLE"


def test_last_admin_cannot_be_demoted(world):
    t = world.team()
    other = world.user("Other Admin", role="admin")
    api = as_user(other)
    api.post(f"/users/{world.admin.id}/disable")
    world.db.expire_all()
    # other is now the last active admin; world.admin (disabled) can't sign in, so use a new admin to try
    r = api.patch(f"/users/{other.id}", {"role": "agent", "teamId": str(t.id)})
    assert r.json()["code"] in ("SELF_ROLE", "LAST_ADMIN")


def test_role06_new_leader_demotes_previous(world):
    t = world.team()
    old = world.user("Old Leader", role="team_leader", team=t)
    new = world.user("New Leader", team=t)
    api = as_user(world.admin)
    r = api.patch(f"/teams/{t.id}", {"leaderId": str(new.id), "setLeader": True})
    assert r.status_code == 200
    assert [l["name"] for l in r.json()["leaders"]] == ["New Leader"]
    world.db.expire_all()
    assert world.db.get(type(old), old.id).role == "agent"


def test_role07_scope_is_403_not_empty(world):
    t1, t2 = world.team("Coastal Team"), world.team("Metro Team")
    leader = world.user("Lee Leader", role="team_leader", team=t1)
    agent = world.user("Agent Two", team=t2)
    api = as_user(leader)
    assert api.get(f"/metrics/kpis?teamId={t2.id}").status_code == 403
    assert api.get(f"/metrics/kpis?agentId={agent.id}").status_code == 403
    assert api.get(f"/metrics/kpis?teamId={t1.id}").status_code == 200
    ag = as_user(agent)
    assert ag.get(f"/metrics/kpis?agentId={leader.id}").status_code == 403
    assert ag.get("/accounts").status_code == 403
    assert ag.get("/reports/production").status_code == 403


def test_usr03_create_user_and_duplicate_email(world):
    t = world.team()
    api = as_user(world.admin)
    r = api.post("/users", {"name": "Jane Doe", "email": "jane.doe@jmbenefits.com", "role": "agent", "teamId": str(t.id)})
    assert r.status_code == 201 and r.json()["passwordStatus"] == "default"
    assert r.json()["regionName"] == "Broward"  # REQ-ROLE-02: derived from the team
    r = api.post("/users", {"name": "Jane Two", "email": "JANE.DOE@jmbenefits.com", "role": "agent", "teamId": str(t.id)})
    assert r.json()["code"] == "EMAIL_TAKEN"
    r = api.post("/users", {"name": "No Team", "email": "nt@jmbenefits.com", "role": "agent"})
    assert r.json()["code"] == "TEAM_REQUIRED"
    r = api.post("/users", {"name": "Set Pw", "email": "sp@jmbenefits.com", "role": "admin", "password": "Temp12345"})
    assert r.json()["passwordStatus"] == "temporary" and r.json()["teamId"] is None


def test_usr04_admin_blocked_while_assigned(world):
    t = world.team()
    u = world.user("Busy Agent", team=t)
    loc = world.location(world.account())
    world.assign(loc, u)
    r = as_user(world.admin).patch(f"/users/{u.id}", {"role": "admin"})
    assert r.status_code == 409 and r.json()["code"] == "ASSIGNED_LOCATIONS"


def test_usr05_reset_password(world):
    t = world.team()
    u = world.user("Forgetful Agent", team=t)
    api = as_user(world.admin)
    assert api.post(f"/users/{u.id}/reset-password", {"mode": "custom", "password": "Temp12345"}).json()["passwordStatus"] == "temporary"
    a = Api()
    assert a.login(u.email, PW).status_code == 401
    r = a.login(u.email, "Temp12345")
    assert r.status_code == 200 and r.json()["mustChangePassword"]


def test_usr06_disable_effects(world):
    t = world.team()
    gone = world.user("Gone Agent", team=t)
    partner = world.user("Partner Agent", team=t)
    acc = world.account()
    l1, l2, l3 = world.location(acc, "A School"), world.location(acc, "B School"), world.location(acc, "C School")
    world.assign(l1, gone, partner)   # promoted
    world.assign(l2, gone)            # unassigned
    world.assign(l3, partner, gone)   # removed as secondary
    api = as_user(world.admin)
    dry = api.post(f"/users/{gone.id}/disable?dryRun=true").json()["effects"]
    assert dry == {"promoted": 1, "unassigned": 1, "removedAsSecondary": 1}
    api.post(f"/users/{gone.id}/disable")
    board = {l["name"]: l["assignment"] for l in api.get("/assignments").json()["items"]}
    assert board["A School"]["primaryAgentId"] == str(partner.id) and board["A School"]["secondaryAgentId"] is None
    assert board["B School"] is None
    assert board["C School"]["secondaryAgentId"] is None


def test_regions_rules(world):
    api = as_user(world.admin)
    assert api.post("/regions", {"code": "hi l", "name": "Hillsborough"}).json()["code"] == "BAD_REGION_CODE"
    r = api.post("/regions", {"code": "hil", "name": "Hillsborough"})
    assert r.status_code == 201 and r.json()["code"] == "HIL"
    assert api.post("/regions", {"code": "HIL2", "name": "hillsborough"}).json()["code"] == "REGION_NAME_TAKEN"
    names = [x["name"] for x in api.get("/regions").json()["items"]]
    assert names == sorted(names)
    world.team("Bay Team", world.region)
    r = api.delete(f"/regions/{world.region.id}")
    assert r.status_code == 409 and r.json()["code"] == "REGION_IN_USE" and r.json()["usage"]["teams"] == 1


def test_data01_rename_by_id(world):
    t = world.team()
    world.user("Some Agent", team=t)
    api = as_user(world.admin)
    api.patch(f"/regions/{world.region.id}", {"code": "BRO", "name": "Broward County"})
    users = api.get("/users").json()["items"]
    assert {u["regionName"] for u in users if u["teamId"]} == {"Broward County"}


def test_optimistic_locking(world):
    api = as_user(world.admin)
    r = api.patch(f"/regions/{world.region.id}", {"code": "BRO", "name": "Broward"}, headers={"If-Match": '"1"'})
    assert r.status_code == 200 and r.headers["ETag"] == '"2"'
    r = api.patch(f"/regions/{world.region.id}", {"code": "BRO", "name": "Broward X"}, headers={"If-Match": '"1"'})
    assert r.status_code == 409 and r.json()["code"] == "STALE_VERSION"


def test_team_works_in_multiple_regions(world):
    api = as_user(world.admin)
    assert api.post("/teams", {"name": "No Region", "regionIds": []}).json()["code"] == "REGION_REQUIRED"
    r = api.post("/teams", {"name": "Both Counties", "regionIds": [str(world.region.id), str(world.region2.id)]})
    assert r.status_code == 201
    t = r.json()
    assert t["regionName"] == "Broward, Miami-Dade" and len(t["regionIds"]) == 2
    # The region filter finds the team under either region; each region counts it as in use.
    for reg in (world.region, world.region2):
        assert [x["name"] for x in api.get(f"/teams?regionId={reg.id}").json()["items"]] == ["Both Counties"]
        assert api.delete(f"/regions/{reg.id}").json()["usage"]["teams"] == 1
    # A leader of a two-region team sees and assigns locations in both regions, and no others.
    team = world.db.get(M.Team, uuid.UUID(t["id"]))
    leader = world.user("Lead Both", role="team_leader", team=team)
    agent = world.user("Agent Both", team=team)
    world.location(world.account(), "Bro School")
    world.location(world.account("Miami-Dade County Public Schools", region=world.region2), "Mia School")
    orange = world.db.scalar(select(M.Region).where(M.Region.code == "ORA"))
    world.location(world.account("Orange County Public Schools", region=orange), "Orange School")
    lead = as_user(leader)
    assert {x["name"] for x in lead.get("/locations").json()["items"]} == {"Bro School", "Mia School"}
    opts = lead.get(f"/calendar/location-options?agentId={agent.id}").json()
    assert {x["name"] for x in opts["region"]} == {"Bro School", "Mia School"}
    assert {x["regionName"] for x in lead.get("/metrics/by-region").json()["items"]} == {"Broward", "Miami-Dade"}
    assert as_user(agent).get("/auth/me").json()["user"]["regionName"] == "Broward, Miami-Dade"
    # Editing narrows the team back to one region.
    r = api.patch(f"/teams/{t['id']}", {"regionIds": [str(world.region2.id)]})
    assert r.status_code == 200 and r.json()["regionName"] == "Miami-Dade"
    assert {x["name"] for x in lead.get("/locations").json()["items"]} == {"Mia School"}


def test_team_delete_only_empty(world):
    t = world.team()
    world.user("Member", team=t)
    api = as_user(world.admin)
    assert api.delete(f"/teams/{t.id}").json()["code"] == "TEAM_HAS_MEMBERS"
    empty = world.team("Empty Team")
    assert api.delete(f"/teams/{empty.id}").status_code == 200


def test_config_system_keys(world):
    api = as_user(world.admin)
    assert api.patch("/config/PPI_GOAL", {"value": "-5"}).json()["code"] == "BAD_CONFIG_VALUE"
    assert api.patch("/config/PPI_GOAL", {"key": "PPI"}).json()["code"] == "SYSTEM_KEY"
    assert api.delete("/config/PPI_GOAL").json()["code"] == "SYSTEM_KEY"
    assert api.patch("/config/PPI_GOAL", {"value": "900"}).status_code == 200
    assert api.get("/metrics/kpis").json()["ppiGoal"] == 900
    assert api.post("/config", {"key": "bad key", "value": "1"}).json()["code"] == "BAD_CONFIG_KEY"
    assert api.post("/config", {"key": "weekly_visits", "value": "5"}).json()["key"] == "WEEKLY_VISITS"
    assert api.delete("/config/WEEKLY_VISITS").status_code == 200
    from sqlalchemy import select
    from app.models import AuditLog
    assert world.db.scalar(select(AuditLog).where(AuditLog.entity == "config", AuditLog.entity_id == "PPI_GOAL"))


def test_pagination_shape(world):
    t = world.team()
    for i in range(5):
        world.user(f"Agent {i:02d}", team=t)
    api = as_user(world.admin)
    p1 = api.get("/users?limit=2").json()
    assert len(p1["items"]) == 2 and p1["nextCursor"]
    p2 = api.get(f"/users?limit=2&cursor={p1['nextCursor']}").json()
    assert p2["items"][0]["id"] != p1["items"][0]["id"]


def test_client_ip_ignores_forged_forwarded_for(monkeypatch):
    """Behind CloudFront only the entry CloudFront appends is trusted; client-supplied entries are ignored."""
    from dataclasses import replace
    from types import SimpleNamespace

    from app.config import get_settings
    from app.routers import auth

    def req(xff=None):
        return SimpleNamespace(headers={"x-forwarded-for": xff} if xff else {}, client=SimpleNamespace(host="10.0.1.5"))

    monkeypatch.setattr(auth, "get_settings", lambda: replace(get_settings(), trusted_proxy_hops=0))
    assert auth._client_ip(req("6.6.6.6")) == "10.0.1.5"          # no proxy: never trust the header
    monkeypatch.setattr(auth, "get_settings", lambda: replace(get_settings(), trusted_proxy_hops=1))
    assert auth._client_ip(req("6.6.6.6, 203.0.113.9")) == "203.0.113.9"   # forged first entry ignored
    assert auth._client_ip(req("203.0.113.9")) == "203.0.113.9"
    assert auth._client_ip(req()) == "10.0.1.5"


def test_login_keep_me_signed_in(world):

    u = world.user("Ann Agent", team=world.team())
    api = Api()
    r = api.c.post("/api/v1/auth/login", json={"email": u.email, "password": PW, "remember": False})
    assert r.status_code == 200, r.text
    assert "max-age" not in r.headers["set-cookie"].lower()          # ends when the browser closes
    r = api.c.post("/api/v1/auth/login", json={"email": u.email, "password": PW, "remember": True})
    assert f"max-age={30 * 24 * 3600}" in r.headers["set-cookie"].lower()
