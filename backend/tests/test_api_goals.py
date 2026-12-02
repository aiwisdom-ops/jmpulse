"""Company AP goal, and each agent's Monthly AP goal as an equal share of it."""
from tests.conftest import as_user


def _company(api) -> float:
    return api.get("/goals/company").json()["companyApGoal"]


def _setup(world):
    """Company goal 100,000 over 3 agents + 1 team leader = 25,000 each."""
    t = world.team()
    agents = [world.user(f"Agent {n}", team=t) for n in ("One", "Two", "Three")]
    world.user("Lead Person", role="team_leader", team=t)
    api = as_user(world.admin)
    assert api.patch("/config/COMPANY_AP_GOAL", {"value": "100000"}).status_code == 200
    return t, agents, api


def test_agent_goal_is_equal_share_of_company_goal(world):
    t, agents, api = _setup(world)
    g = api.get("/goals/company").json()
    assert g == {"companyApGoal": 100000, "fieldUsers": 4, "agentApGoal": 25000}
    assert as_user(agents[0]).get("/metrics/monthly-progress").json()["apGoal"] == 25000
    assert api.get(f"/users/{agents[1].id}/monthly-goals/2026-11-01").json()["apGoal"] == 25000
    # Editing the company goal in Configuration re-divides it.
    api.patch("/config/COMPANY_AP_GOAL", {"value": "90000"})
    assert as_user(agents[0]).get("/metrics/monthly-progress").json()["apGoal"] == 22500
    assert as_user(agents[0]).get("/goals/company").status_code == 403  # agents don't see the company view


def test_adding_and_removing_agents_adjusts_company_goal(world):
    t, agents, api = _setup(world)
    new = api.post("/users", {"name": "New Agent", "email": "new.agent@jmbenefits.com", "role": "agent",
                              "teamId": str(t.id)}).json()
    assert _company(api) == 125000 and api.get("/goals/company").json()["agentApGoal"] == 25000
    api.post("/users", {"name": "Second Admin", "email": "admin2@jmbenefits.com", "role": "admin"})
    assert _company(api) == 125000  # admins have no goal share
    api.post(f"/users/{new['id']}/disable")
    assert _company(api) == 100000
    api.post(f"/users/{new['id']}/enable")
    assert _company(api) == 125000
    api.patch(f"/users/{new['id']}", {"role": "admin"})
    assert _company(api) == 100000
    api.patch(f"/users/{new['id']}", {"role": "agent", "teamId": str(t.id)})
    assert _company(api) == 125000
    api.patch(f"/users/{new['id']}", {"name": "Renamed Agent"})
    assert _company(api) == 125000  # no change in who counts


def test_uneven_share_rounds_to_cents(world):
    t, agents, api = _setup(world)
    api.patch("/config/COMPANY_AP_GOAL", {"value": "100001"})
    api.post("/users", {"name": "Fifth", "email": "fifth@jmbenefits.com", "role": "agent", "teamId": str(t.id)})
    assert _company(api) == 125001.25
    assert api.get("/goals/company").json()["agentApGoal"] == 25000.25


def test_monthly_override_still_wins(world):
    t, agents, api = _setup(world)
    assert api.put(f"/users/{agents[0].id}/monthly-goals/2026-11-01",
                   {"apGoal": 40000, "employeesClosedGoal": 30}).status_code == 200
    assert as_user(agents[0]).get("/metrics/monthly-progress").json()["apGoal"] == 40000
    assert as_user(agents[1]).get("/metrics/monthly-progress").json()["apGoal"] == 25000
    assert _company(api) == 100000


def test_user_import_adds_one_share_per_field_user(world):
    t, agents, api = _setup(world)
    csv = (b"Name,Email,Team,Role\n"
           b"Imp One,imp.one@jmbenefits.com,Coastal Team,Agent\n"
           b"Imp Two,imp.two@jmbenefits.com,Coastal Team,Agent\n")
    j = api.post("/users/import", files={"file": ("u.csv", csv, "text/csv")}).json()
    assert j["readyRows"] == 2, j
    api.post(f"/imports/{j['id']}/commit")
    for _ in range(50):
        if api.get(f"/imports/{j['id']}").json()["status"] in ("committed", "failed"):
            break
    assert _company(api) == 150000


def test_weekly_goal_derived_from_monthly_goal(world):
    t, agents, api = _setup(world)  # 25,000 a month each -> 25,000 x 12 / 52 = 5,769.23 -> 5,769
    me = as_user(agents[0])
    plan = me.get("/metrics/weekly-plan").json()
    assert plan["goal"] == 5769 and plan["goalDerived"] is True
    g = api.get(f"/users/{agents[0].id}/weekly-goals/2026-11-15").json()
    assert g["apvGoal"] == 5769 and g["isDerived"] is True
    tab = {i["userId"]: i["goal"] for i in api.get("/metrics/weekly-plans").json()["items"]}
    assert tab[str(agents[1].id)] == 5769
    # It follows the company goal ...
    api.patch("/config/COMPANY_AP_GOAL", {"value": "52000"})  # 13,000 each -> 3,000 a week
    assert me.get("/metrics/weekly-plan").json()["goal"] == 3000
    # ... and a monthly override.
    api.put(f"/users/{agents[1].id}/monthly-goals/2026-11-01", {"apGoal": 26000, "employeesClosedGoal": 10})
    assert as_user(agents[1]).get("/metrics/weekly-plan").json()["goal"] == 6000


def test_weekly_goal_set_by_agent_wins(world):
    t, agents, api = _setup(world)
    me = as_user(agents[0])
    assert me.put(f"/users/{agents[0].id}/weekly-goals/2026-11-15", {"apvGoal": 7000}).status_code == 200
    plan = me.get("/metrics/weekly-plan").json()
    assert plan["goal"] == 7000 and plan["goalDerived"] is False
    api.patch("/config/COMPANY_AP_GOAL", {"value": "52000"})
    assert me.get("/metrics/weekly-plan").json()["goal"] == 7000  # their own goal no longer follows the company goal
    new = api.post("/users", {"name": "Brand New", "email": "brand.new@jmbenefits.com", "role": "agent",
                              "teamId": str(t.id)}).json()
    assert new["defaultWeeklyApvGoal"] is None  # new agents start on the derived goal
