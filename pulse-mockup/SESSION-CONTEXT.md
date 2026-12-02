# PULSE mockup — session context

Saved 2026-11-15 (updated end of day) so work can resume later. This is a static front-end mockup of **JM Benefits PULSE**: plain HTML, CSS and JavaScript, with no build step and no backend. Open any `.html` file in a browser. The demo user is switched from the dropdown at the bottom of the sidebar (Agent / Team Leader / Admin).

Requirements source: `D:\Projects\JM Benefits Pulse Requirements\JM_Pulse_Developer_Requirements.pdf` ("JM Pulse Revisions and Additions", Oct 20 2026). Every item in it has been implemented. See the decisions and open questions below.

---

## Files

| File | What it is |
|---|---|
| `js/mock-data.js` | Seeded, deterministic demo data → `window.PULSE_DATA`: regions (counties), teams, users, accounts (with `pdaFormat`), locations (address, contact, `locationStatus`), activity entries, follow-ups, goals (`agentGoals[id].weeklyAP`), prospects, calendar events. Calendar events use their own seed (`crand`). |
| `js/app.js` | Shared `window.Pulse` API: session/demo users, KPI math, nav and top bar, range control, passwords, **calendar store**, holidays, weekly goals, notifications, week-calendar widget, org/location persistence, prospects. |
| `css/styles.css` | All shared styles. Dark theme is the default; light theme via `data-theme`. |
| `index.html` | Login. |
| `agent-dashboard.html` | Agent dashboard; team leaders also see it as "My Dashboard". Includes the new-assignment alert, My Assigned Work, KPIs (PPI; target from `PPI_GOAL`), weekly goal snapshot (incl. Interviews Remaining + Projected Premium Closure), locations, follow-ups, recent activity. |
| `management-dashboard.html` | Admin dashboard; team leaders see it as "Team Dashboard", scoped to their team. Includes the week pill, filters, KPIs, unscheduled-agent alert, Production by Region (Pie default / Bar / Ranked), goal progress, and tabs: Agent / Team / Regional Performance / **Weekly Goals** (editable forecast, with Interviews Remaining and Projected Premium columns). **No week calendar** on either dashboard (removed at user request; `Pulse.mountWeekCalendar` still exists but is unused). |
| `team-calendar.html` | Full calendar: Month / Week / Agenda, weeks Sunday–Saturday (US). Supports Add Event, Assign Work (admin + leader), event detail, mark complete, holidays, directions. URL params: `?ev=<id>` opens an event; `?assign=1` or `?assign=<userId>` opens Assign Work. Sidebar label: admin "Company Calendar", leader "Team Calendar", agent "My Calendar" (page h1/top bar still say "Team Calendar" for admin and leader). KPI cards: **Interviews Scheduled** (sum of `Pulse.interviewsForEvent` over the period/filters), Assigned Work, Completed, Overdue, Time Off. Enrollment sessions have an **Interviews scheduled** field (`ev.interviews`, required on Assign Work). |
| `agent-locations.html` | My Locations. Tabs: Assigned Locations (Update status/details) and Group Prospects (**+ New Group**). `?view=prospects` opens that tab. |
| `activity-entry.html` | Log Activity. Account/location filtered to the agent; DOB/email/cell fields; PDA layout per account (BCSB / Sunshine United / CTA-Orange County / Generic); 20 Pay available for **all** PDA formats (Generic defaults to Bi-Weekly); AP auto-calculation. |
| `admin-users.html` | Management → Agents (all roles; add/edit/role/team/disable/CSV). Add User: choose default password or **set a password**. Row **Reset**: reset to default or set a new password (`Pulse.setUserPassword` → status `temporary`, must change at next sign-in). Password column: Default / Set by admin / Changed. Formerly `admin-agents.html`; file name kept. |
| `admin-regions.html` | Management → Regions (add/edit code + name, delete if unused). `D.regions` = `{id, code, name}`; `D.REGIONS` = sorted names used by every region dropdown (`Pulse.regionOptions()`). Stored in `pulse_regions_v1`; renames cascade to teams/users/accounts/locations. |
| `admin-config.html` | Management → Configuration: global key/value settings (`pulse_config_v1`). System keys (value editable, key fixed, not deletable): `PPI_GOAL` (default 800) → `D.goals.companyPPI`. Custom keys can be added/edited/deleted; read with `Pulse.getConfig(key, fallback)`. |
| `admin-teams.html` | Management → Teams (add/edit name, region, leader; delete if empty). `admin-users.html?team=<id>` filters Users to a team. |
| `admin-accounts.html` | Accounts. Types: School District, Union, Business, Other. **PDA Format** column and select. |
| `admin-locations.html`, `admin-assignment.html`, `admin-data-import.html`, `reports.html` | Admin pages. Location Assignment's table was compacted so it doesn't scroll sideways. |

Nav config is `NAV` in `js/app.js`. Page titles are `PAGE_TITLES` in the same file.

---

## Persistence (mock — browser localStorage only)

| Key | Holds |
|---|---|
| `pulse_user_id` | Current demo user |
| `pulse_theme`, `pulse_sidebar_collapsed`, `pulse_navgroup_*` | UI preferences |
| `pulse_org_v1` | **Teams and users** saved by the Users/Teams pages. Loaded over the mock data at startup. |
| `pulse_location_edits_v1` | Agent edits to locations (status, address, contact, phone, notes) |
| `pulse_prospects_v1` | Group prospects (seed: first 2 belong to the demo agent) |
| `pulse_calendar_v1` | Calendar changes `{added, edited, deleted}` layered over generated events |
| `pulse_seen_assignments` | Per-user acknowledged assignment ids (drives alerts and badge) |
| `pulse_weekly_goals_v1` | Weekly APV goal overrides per user |
| `pulse_regions_v1` | Region list `{id, code, name}` (seed ids r1–r4; seed accounts/locations follow renames by id) |
| `pulse_config_v1` | Configuration key/value settings |
| `pulse_holidays_v1` | Holidays cached from the Nager.Date API |
| `pulse_passwords` | Mock password store: default password + per-user status `default` / `temporary` (admin-set, must change) / `changed` |
| `pulse_region_chart_type`, `pulse_calendar_view` | Chart and calendar view preferences |

To reset the demo, clear the site's localStorage. Note: `pulse_org_v1` freezes teams and users once saved. Clear it if `mock-data.js` users or teams change.

Accounts, locations (other than the agent-editable fields) and activity entries are **not** persisted. Admin edits to those last until reload, as in the original mockup.

---

## Key behaviour and rules

**Roles and calendar visibility**
- **Agent:** sees only their own calendar. That means events they're on, plus team-wide and company-wide events. Work assigned to them on another team's location still shows. Team and Person filters are hidden. The page is called "My Calendar".
- **Team leader:** sees their own calendar and their team's. The Person filter offers Whole team / My calendar / a member. Leaders can assign work within their team, but can't edit work the admin assigned.
- **Admin:** sees everything and can assign to anyone.
- Holidays are read-only.

**Assigned work**
- Event types `enrollment`, `followup` and `sitevisit` have `status` Assigned/Completed, plus `assignedBy` and `assignedAt`.
- **New** = assigned by someone else in the last 7 days, not past, not acknowledged.
- New work shows as an alert on the dashboard, a red badge on the sidebar calendar link, and a NEW tag on the calendar. Opening the item or clicking "Got it" acknowledges it.
- Reassigning to a different agent resets `assignedAt`, so the new agent is alerted.

**Unscheduled-agent alert (NOT 01)**
- Active agents and leaders with no enrollment, follow-up or site visit in the current Sunday–Saturday week.
- Shown on the management dashboard: admin sees everyone, a leader sees their team. Each name has an Assign link.

**Weekly goal maths (GOAL 02/03), from `Pulse.weeklyPlan(userId)`**
- PPI = Total AP ÷ employees seen. Closing ratio = enrolled ÷ seen. Both use the trailing 30 days.
- If the agent has fewer than 5 interviews, the team average is used, then the company average.
- People to see = ceil(goal ÷ PPI).
- Interviews remaining = interviews scheduled on the agent's calendar this week and not yet Completed (`plan.scheduled`): enrollment sessions count their `interviews` field (set on Assign Work; seeded 4–10), follow-up visits count 1, other event types 0.
- Projected enrollments = round(interviews remaining × closing ratio).
- Projected premium closure = projected enrollments × PPI (business-specified formula).

**Weeks:** US (North American) week numbers: Sunday–Saturday, Week 1 = the week containing Jan 1; browser local time (`Pulse.weekStart`, `weekNumber`, `weekLabel`).

**Holidays:** US federal holidays are computed locally (`computedHolidays`, 11 holidays, last/this/next year). They're refreshed read-only from `https://date.nager.at/api/v3/PublicHolidays/{year}/US` when online (nationwide only; cached per year). Weekend **observed** days are not handled. `agent-dashboard.html` still calls `loadLiveHolidays()` though it no longer shows a calendar.

**Notifications:** browser Notification API, opt-in via **Turn on reminders** in the top bar. `Pulse.runReminders` runs on every page load and covers new assignments, work within 24 hours, and the unscheduled-agents alert for admins and leaders. Each notification is sent once per session.

**PDA formats (ACT 04)**
- `D.PDA_FORMATS` holds the rules (20 Pay allowed for every format; default frequency 20 Pay for BCSB / Sunshine United / CTA, Bi-Weekly for Generic). `PDA_LAYOUTS` in `activity-entry.html` holds the fields and products.
- For the PDA layouts, AP = sum of New/Change per pay period × periods.
- When Enrolled, these are required: DOB, email or cell; plus Employee ID, SSN last 4, start date and at least one product change for the PDA formats.

**Demo agent:** the busiest agent who works at least one non-Generic (school) account, currently Alyssa Johnson. Defined by `demoAgent()` in `app.js`.

---

## Decisions made where the PDF says "Decision needed" — confirm with JM Benefits

1. **Goal formula conflict.** I used the PDF's proposed formula, goal ÷ PPI. The PDF's spreadsheet (reference image 8) uses goal ÷ (PPI × closing ratio), which gives roughly twice the interviews. Needs a decision.
2. Regions are now admin-managed (Management → Regions). Seed: Broward (BRO), Miami-Dade (MIA), Orange (ORA), Palm Beach (PBC) — codes were invented; confirm.
3. Agents can edit location status, address, site contact, phone and notes with no review step. I took "No Vendor" to mean the site has no payroll deduction or benefits vendor set up.
4. Prospects:
   - Required: business name, contact, and phone or email.
   - Location is a free-text address.
   - Agents see their own prospects; leaders can view the team's.
   - **There is no admin prospect view, and no prospect-to-account conversion.**
5. 20 Pay is allowed for all PDA formats (user request). Its premium effect = per-period amount × 20.
6. PDA product lists were copied from the reference images; the Sunshine list was blurry. **The CTA / Orange County template wasn't provided**, so that layout is a placeholder and the UI flags it. The scope is on-screen forms only, with no PDF export.
7. Definitions: APV = Total AP; interview = employee seen; history window = 30 days; agents set their own weekly goal; admins and leaders set it on the Weekly Goals tab.
8. Team leaders can assign work to their team. Agents can edit only entries they created themselves.
9. The holiday source is Nager.Date, US federal holidays, one-way. There's no Google or Outlook sync.
10. Push reminders work only while PULSE is open. Real push needs a backend and service worker.
11. Location services are limited to Google Maps directions links. No check-in or tracking.
12. The extra team-leader metrics in reference image 9 (UPs, ITVs, PRA, etc.) were not added, pending confirmation.

---

## Earlier requests in this session (all done)

1. Production by Region chart: Pie (default) / Bar / Ranked, with the choice remembered.
2. Team Calendar for all roles (later: agents see only their own; leaders see theirs and their team's).
3. Admin (and leader) **Assign Work** from the calendar.
4. Assigned work shows on the agent dashboard, with an alert and sidebar badge.
5. **Management** section: Agents, Teams, Regions and Configuration.
6. All of the PDF requirements (above).
7. Sidebar labels wrap instead of being cut off, there's no horizontal scroll, and over-wide tables were compacted.

---

## Changes made 2026-11-15 (later session)

1. Nav: "User Management" → **Management**; "Users" → **Agents**. Management now holds Agents, Teams, **Regions**, **Configuration**. Admin's "Team Calendar" menu → **Company Calendar**.
2. Agents page: admin can set a specific password when adding a user, reset any other user's password (to default or a chosen one), and disable/enable (already existed).
3. **Regions** screen (code + name only; add/edit/delete-if-unused). All region dropdowns/filters (Teams, Accounts, Location Assignment, Management Dashboard) and Data Import validation (name or code) read from it.
4. Log Activity: 20 Pay allowed for every PDA format.
5. Weeks switched to the **US system** (Sun–Sat; Week 1 contains Jan 1, so late-December days can be Week 1 of the next year — Excel WEEKNUM would say 53; user not yet asked to change).
6. **Configuration** screen: key/value settings; `PPI_GOAL` (800) is a system key driving the PPI target on both dashboards (agent dashboard no longer hardcodes $800).
7. Weekly plan: **Interviews Remaining** = interviews scheduled on the calendar this week, not completed; new **Projected Premium Closure** = projected enrollments × PPI. Flagged to the user: this applies the closing ratio twice (PPI is per interview); remaining × PPI or enrollments × (AP ÷ closed) would be the usual alternatives — awaiting a decision.
8. Company Calendar: **Interviews Scheduled** KPI card.
9. Removed the week calendar card from the Management/Team Dashboard and the agent (and leader "My Dashboard") dashboard.

**Open items from this session**
- Projected Premium formula (see 7).
- Logging activity does not reduce Interviews Remaining; only marking the calendar event Complete does.
- Demo login buttons use the default password; if an admin sets a custom password for a demo user, that button fails until reset.
- Calendar page h1/top bar still say "Team Calendar" for admin.
- PDA "Region" radio (North/Central/South) on Log Activity is not linked to the Regions list.
- Accounts added on the Accounts page aren't persisted, so region usage counts drop after reload.
- Seed data gives some agents duplicate enrollment sessions on the same day/location, and ~9 agents have nothing scheduled this week.
- Holidays: no weekend observed-day handling.

## How I tested (to repeat after changes)

Scripts are in the session scratchpad and may be gone. The approach:
- Copy the page into a temp folder alongside `js/` and `css/`. Inject a `window.onerror` collector, set `pulse_user_id` to `Pulse.DEMO_USERS[role].id`, and append a `setTimeout` test that writes results to a hidden `<pre id="o">`.
- Run `chrome.exe --headless=new --disable-gpu --user-data-dir=<tmp> --window-size=1366,900 --virtual-time-budget=4000 --dump-dom file:///…` and parse the `<pre>`.
- Sweep checks:
  - page `scrollWidth > innerWidth`
  - any element inside `#pulse-nav` overflowing
  - any `.sidebar-link-label` past the nav's edge
  - any `.table-wrap` scrolling sideways
  - JS errors
- Run the sweep at 500, 1280 and 1366 widths, for every page and role.
- Headless Chrome won't go narrower than about 500px. Claude in Chrome wasn't connected during this session.

## Possible next steps
- Get answers to the decisions above, especially the goal formula and the CTA template.
- Admin view of all group prospects; convert a prospect into an account and location.
- PDA form PDF export, if it's in scope.
- Team-leader metrics from reference image 9.
- Persist accounts, locations and activity entries like teams and users, if the demo needs it.
