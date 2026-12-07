"""Management > Carriers & Products."""
from tests.conftest import as_user


def test_carriers_and_products_crud(world):
    api = as_user(world.admin)
    chubb = api.post("/carriers", {"name": "Chubb"}).json()
    aflac = api.post("/carriers", {"name": " Aflac "}).json()
    assert aflac["name"] == "Aflac" and aflac["products"] == []
    assert api.post("/carriers", {"name": "chubb"}).json()["code"] == "CARRIER_NAME_TAKEN"
    assert api.post("/carriers", {"name": "  "}).status_code == 400

    for n in ("Accident", "LifeTime Benefit Term", "Group Hospital Indemnity"):
        assert api.post(f"/carriers/{chubb['id']}/products", {"name": n}).status_code == 201
    assert api.post(f"/carriers/{chubb['id']}/products", {"name": "accident"}).json()["code"] == "PRODUCT_NAME_TAKEN"
    acc = api.post(f"/carriers/{aflac['id']}/products", {"name": "Accident"}).json()   # same name, other carrier is fine

    items = api.get("/carriers").json()["items"]
    assert [c["name"] for c in items] == ["Aflac", "Chubb"]
    assert [p["name"] for p in items[1]["products"]] == ["Accident", "Group Hospital Indemnity", "LifeTime Benefit Term"]

    r = api.patch(f"/carrier-products/{acc['id']}", {"name": "Accident Plus"})
    assert r.status_code == 200 and r.json()["name"] == "Accident Plus"
    assert api.delete(f"/carrier-products/{acc['id']}").status_code == 200
    assert api.patch(f"/carriers/{chubb['id']}", {"name": "Chubb Ltd"}).json()["name"] == "Chubb Ltd"
    assert api.delete(f"/carriers/{chubb['id']}").status_code == 200
    items = api.get("/carriers").json()["items"]
    assert [(c["name"], c["products"]) for c in items] == [("Aflac", [])]
    # The name can be reused after a delete
    assert api.post("/carriers", {"name": "Chubb"}).status_code == 201


def test_carriers_admin_only(world):
    agent = world.user("Ann Agent", team=world.team())
    a = as_user(agent)
    assert a.get("/carriers").status_code == 200
    assert a.post("/carriers", {"name": "Chubb"}).status_code == 403
