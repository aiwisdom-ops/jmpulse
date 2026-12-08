"""Management › Agents: licensing and contact details, including the Long Term Care certificate number."""
from tests.conftest import as_user

DETAILS = {"chubbWritingNumber": "CH-12345", "nlgWritingNumber": "NLG987", "fl215LicenseNumber": "W123456",
           "npn": "19876543", "cellPhone": "954.555.0101",
           "address": {"line1": "100 Main St", "line2": "Apt 4", "city": "Miramar", "state": "fl", "zip": "33025"},
           "ltcCertificateNumber": " LTC-2026-0042 "}
PDF = b"%PDF-1.4\n% test certificate\n"


def _cert(api, user_id, data=PDF, name="ltc.pdf", ctype="application/pdf"):
    return api.c.put(f"/api/v1/users/{user_id}/ltc-certificate", files={"file": (name, data, ctype)},
                     headers={"x-pulse-client": "web"})


def test_create_agent_with_details(world):
    t = world.team()
    api = as_user(world.admin)
    r = api.post("/users", {"name": "Jane Doe", "email": "jane.doe@jmbenefits.com", "role": "agent",
                            "teamId": str(t.id), "details": DETAILS})
    assert r.status_code == 201, r.text
    d = r.json()["details"]
    assert d["chubbWritingNumber"] == "CH-12345" and d["nlgWritingNumber"] == "NLG987"
    assert d["fl215LicenseNumber"] == "W123456" and d["npn"] == "19876543"
    assert d["cellPhone"] == "(954) 555-0101"
    assert d["address"] == {"line1": "100 Main St", "line2": "Apt 4", "city": "Miramar", "state": "FL", "zip": "33025"}
    assert d["ltcCertificateNumber"] == "LTC-2026-0042"


def test_details_validation(world):
    t = world.team()
    api = as_user(world.admin)
    base = {"name": "Bad Data", "email": "bad@jmbenefits.com", "role": "agent", "teamId": str(t.id)}
    for details, code in [({"npn": "12AB"}, "BAD_NPN"), ({"npn": "12345678901"}, "BAD_DETAILS"),
                          ({"cellPhone": "555-0101"}, "BAD_PHONE"), ({"address": {"state": "Florida"}}, "BAD_DETAILS"),
                          ({"address": {"state": "F1"}}, "BAD_STATE"), ({"address": {"zip": "3302"}}, "BAD_ZIP")]:
        r = api.post("/users", {**base, "details": details})
        assert r.status_code == 400 and r.json()["code"] == code, (details, r.text)


def test_patch_updates_only_sent_details(world):
    t = world.team()
    api = as_user(world.admin)
    u = api.post("/users", {"name": "Pat Agent", "email": "pat@jmbenefits.com", "role": "agent", "teamId": str(t.id),
                            "details": DETAILS}).json()
    r = api.patch(f"/users/{u['id']}", {"details": {"npn": "555", "address": {"line2": ""}}},
                  headers={"If-Match": f'"{u["version"]}"'})
    assert r.status_code == 200, r.text
    d = r.json()["details"]
    assert d["npn"] == "555" and d["address"]["line2"] is None
    assert d["chubbWritingNumber"] == "CH-12345" and d["address"]["city"] == "Miramar"


def test_details_hidden_from_teammates_visible_to_self(world):
    t = world.team()
    a = world.user("Ann Agent", team=t)
    b = world.user("Bob Agent", team=t)
    as_user(world.admin).patch(f"/users/{a.id}", {"details": DETAILS})
    api_b = as_user(b)
    assert "details" not in api_b.get(f"/users/{a.id}").json()
    assert all("details" not in x for x in api_b.get("/users").json()["items"])
    assert as_user(a).get(f"/users/{a.id}").json()["details"]["npn"] == "19876543"
    assert as_user(world.admin).get(f"/users/{a.id}").json()["details"]["npn"] == "19876543"
