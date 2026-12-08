"""Accounts & Assignment › Groups: admins confirm or reject the new groups agents add."""
from sqlalchemy import select

from app import models as M
from tests.conftest import TODAY, as_user

GROUP = {"business": "Gulfstream Marine", "employees": 45, "contactName": "Rita Ruiz", "contactTitle": "HR Manager",
         "phone": "305-555-0100", "email": "rita@gulfstream.com", "location": "1 Harbor Way, Miami, FL",
         "notes": "Lunch at noon"}


def _add(api, **over):
    r = api.post("/prospects", {**GROUP, **over})
    assert r.status_code == 201, r.text
    return r.json()


def test_new_group_is_pending_and_notifies_admins(world, db):
    t = world.team()
    agent = world.user("Ana Agent", team=t)
    other_admin = world.user("Second Admin", role="admin")
    g = _add(as_user(agent))
    assert g["reviewStatus"] == "Pending" and g["locationId"] is None
    notes = list(db.scalars(select(M.NotificationLog).where(M.NotificationLog.trigger == "new_group")))
    assert {n.user_id for n in notes} == {world.admin.id, other_admin.id}
    assert notes[0].title == "New group to review: Gulfstream Marine" and notes[0].url == "/admin/groups"
    assert notes[0].body == "Added by Ana Agent"
    # Shows in the admin's reminder feed
    feed = as_user(world.admin).get("/notifications").json()["items"]
    assert any(n["trigger"] == "new_group" for n in feed)


def test_admin_list_shows_creator_and_counts(world):
    t = world.team()
    agent = world.user("Ana Agent", team=t)
    _add(as_user(agent))
    admin = as_user(world.admin)
    body = admin.get("/groups").json()
    assert body["counts"] == {"Pending": 1, "Confirmed": 0, "Rejected": 0}
    g = body["items"][0]
    assert g["agentName"] == "Ana Agent" and g["teamName"] == "Coastal Team" and g["agentId"] == str(agent.id)
    assert admin.get("/groups/pending-count").json() == {"pending": 1}
    assert as_user(agent).get("/groups").status_code == 403


def test_confirm_creates_referral_location_assigned_to_creator(world, db):
    t = world.team()
    agent = world.user("Ana Agent", team=t)
    a_api = as_user(agent)
    g = _add(a_api)
    admin = as_user(world.admin)
    r = admin.post(f"/groups/{g['id']}/confirm", {}, headers={"If-Match": f'"{g["version"]}"'})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["assigned"] is True
    grp = out["group"]
    assert grp["reviewStatus"] == "Confirmed" and grp["accountName"] == "Referral" and grp["locationName"] == "Gulfstream Marine"
    assert grp["reviewedByName"] == world.admin.name and grp["agentName"] == "Ana Agent"

    acct = db.scalar(select(M.Account).where(M.Account.name == "Referral"))
    assert acct.region_id == world.region.id and acct.type == "Other"
    loc = db.get(M.Location, __import__("uuid").UUID(grp["locationId"]))
    assert (loc.address, loc.contact_name, loc.contact_phone, loc.contact_email, loc.total_staff, loc.location_notes) == \
        ("1 Harbor Way, Miami, FL", "Rita Ruiz", "305-555-0100", "rita@gulfstream.com", 45, "Lunch at noon")
    la = db.scalar(select(M.LocationAssignment).where(M.LocationAssignment.location_id == loc.id))
    assert la.primary_agent_id == agent.id and la.start_date == TODAY and la.is_current

    # The agent sees it under Assigned Locations and the group as Confirmed
    assert [x["name"] for x in a_api.get("/locations/mine").json()["items"]] == ["Gulfstream Marine"]
    assert a_api.get("/prospects").json()["items"][0]["reviewStatus"] == "Confirmed"

    # A second confirmed group reuses the same Referral account; a clashing name is refused
    g2 = _add(a_api)
    r = admin.post(f"/groups/{g2['id']}/confirm", {})
    assert r.status_code == 409 and r.json()["code"] == "LOCATION_NAME_TAKEN"
    r = admin.post(f"/groups/{g2['id']}/confirm", {"locationName": "Gulfstream Marine - North"})
    assert r.status_code == 200, r.text
    assert len(list(db.scalars(select(M.Account).where(M.Account.name == "Referral")))) == 1
    assert admin.post(f"/groups/{g['id']}/confirm", {}).json()["code"] == "ALREADY_CONFIRMED"


def test_confirm_for_disabled_creator_leaves_location_unassigned(world, db):
    t = world.team()
    agent = world.user("Ana Agent", team=t)
    g = _add(as_user(agent))
    agent.status = "Disabled"
    db.commit()
    out = as_user(world.admin).post(f"/groups/{g['id']}/confirm", {}).json()
    assert out["assigned"] is False and out["group"]["reviewStatus"] == "Confirmed"


def test_reject_then_confirm_later(world):
    t = world.team()
    agent = world.user("Ana Agent", team=t)
    a_api = as_user(agent)
    g = _add(a_api)
    admin = as_user(world.admin)
    r = admin.post(f"/groups/{g['id']}/reject", {"reason": "Already a client"})
    assert r.status_code == 200 and r.json()["group"]["reviewStatus"] == "Rejected"
    mine = a_api.get("/prospects").json()["items"][0]
    assert mine["reviewStatus"] == "Rejected" and mine["reviewNote"] == "Already a client"
    assert admin.post(f"/groups/{g['id']}/reject", {}).json()["code"] == "NOT_PENDING"
    assert admin.get("/groups?status=Rejected").json()["counts"]["Rejected"] == 1
    # An admin can still confirm a rejected group if they change their mind
    out = admin.post(f"/groups/{g['id']}/confirm", {}).json()
    assert out["group"]["reviewStatus"] == "Confirmed" and out["group"]["reviewNote"] is None


def test_disabled_referral_account_blocks_confirm(world, db):
    t = world.team()
    agent = world.user("Ana Agent", team=t)
    g = _add(as_user(agent))
    db.add(M.Account(name="Referral", type="Other", region_id=world.region2.id, pda_format_id=world.fmt["Generic"].id,
                     status="Disabled"))
    db.commit()
    r = as_user(world.admin).post(f"/groups/{g['id']}/confirm", {})
    assert r.status_code == 409 and r.json()["code"] == "REFERRAL_ACCOUNT_DISABLED"
