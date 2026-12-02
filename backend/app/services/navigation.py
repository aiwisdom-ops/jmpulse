"""Sidebar by role (PRD §2). Returned by /auth/me so the client renders exactly what the API allows."""

NAV = {
    "agent": [
        {"to": "/dashboard", "label": "Dashboard", "icon": "dashboard"},
        {"to": "/log-activity", "label": "Log Activity", "icon": "edit"},
        {"to": "/my-activity", "label": "My Activity", "icon": "clipboard"},
        {"to": "/my-locations", "label": "My Locations", "icon": "pin"},
        {"to": "/calendar", "label": "My Calendar", "icon": "calendar", "badge": "assignments"},
    ],
    "team_leader": [
        {"to": "/dashboard", "label": "My Dashboard", "icon": "dashboard"},
        {"to": "/log-activity", "label": "Log Activity", "icon": "edit"},
        {"to": "/my-activity", "label": "My Activity", "icon": "clipboard"},
        {"to": "/my-locations", "label": "My Locations", "icon": "pin"},
        {"to": "/calendar", "label": "Team Calendar", "icon": "calendar", "badge": "assignments"},
        {"to": "/management", "label": "Team Dashboard", "icon": "barchart"},
    ],
    "admin": [
        {"to": "/management", "label": "Management Dashboard", "icon": "barchart"},
        {"to": "/calendar", "label": "Company Calendar", "icon": "calendar"},
        {"id": "accounts-assignment", "label": "Accounts & Assignment", "icon": "building", "children": [
            {"to": "/admin/regions", "label": "Regions", "icon": "globe"},          # Region > Account > Location
            {"to": "/admin/accounts", "label": "Accounts", "icon": "building"},
            {"to": "/admin/locations", "label": "Locations", "icon": "pin"},
            {"to": "/admin/assignment", "label": "Location Assignment", "icon": "clipboard"},
        ]},
        {"id": "user-management", "label": "Management", "icon": "users", "children": [
            {"to": "/admin/agents", "label": "Agents", "icon": "user"},
            {"to": "/admin/teams", "label": "Teams", "icon": "users"},
            {"to": "/admin/config", "label": "Configuration", "icon": "settings"},
        ]},
        {"to": "/admin/import", "label": "Data Import", "icon": "upload"},
        {"to": "/reports", "label": "Reports", "icon": "report"},
    ],
}


def nav_for(role: str) -> list[dict]:
    return NAV.get(role, NAV["agent"])
