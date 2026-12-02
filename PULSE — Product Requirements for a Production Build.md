# PULSE — Product Requirements for a Production Build

Nov 15, 2026 · @Viswas

## 1. Purpose and scope

Build PULSE as a production, multi-user web application for JM Benefits. Field agents log worksite enrollment activity. Team leaders and admins plan work, assign locations and track production against goals. The behaviour to reproduce is the static HTML mockup in `pulse-mockup/`, as it stood on 2026-11-15. Where this document and the mockup disagree, this document wins.

**How an AI build agent should use this document**

- Treat every **REQ-xxx** line as a testable requirement. Write an automated test for each one before marking it done.
- Treat section 5 (business rules) as the single source for all formulas. Implement them once, server-side, in a shared domain module. The UI must never recompute them differently.
- Replace everything the mockup keeps in browser `localStorage` with server-side persistence (section 7).
- Items in section 9 marked *Decision needed* must stay configurable or behind a flag until JM Benefits confirms them.
- Do not copy the mockup's seeded demo data, demo-user switcher or plaintext password store into production.

**In scope:** sign-in and passwords; agent, team and management dashboards; Log Activity with payroll deduction (PDA) layouts; My Locations and group prospects; a shared calendar with assigned work; and admin management of accounts, locations, location assignment, data import, agents, teams, regions and configuration. Reports and CSV exports are also in scope.

**Out of scope (for now):** payroll file generation, PDF export of PDA forms, carrier integrations, two-way calendar sync, GPS check-in and native mobile apps.

**Glossary**

| Term | Meaning |
| --- | --- |
| Agent | Field user who meets employees at worksites and logs each interview |
| Team Leader | An agent who also leads a team; sees and plans for their team |
| Admin | Back-office user with full access |
| Account | An employer or group (School District, Union, Business, Other) |
| Location | A worksite under an account where agents enroll employees |
| Region | A sales territory (currently Florida counties); has a code and a name |
| Interview | One employee seen = one activity entry |
| Enrolled / Waived / Follow-Up | Outcome of an interview |
| AP / APV | Annualized premium: deduction per pay period × pay periods per year |
| PPI | Premium per interview = total AP ÷ interviews |
| Closing ratio | Enrolled ÷ interviews |
| PDA | Payroll deduction authorization form; its layout depends on the account's PDA format |
| 20 Pay | A deduction frequency of 20 pay periods per year |
| Assigned work | A calendar event of type enrollment, follow-up or site visit, given to an agent |

## 2. Users, roles and permissions

PULSE has three roles. Every user has exactly one role, one status (Active or Disabled) and, except admins, exactly one team. Authorization must be enforced in the API, not only by hiding UI.

- **REQ-ROLE-01** Roles are `agent`, `team_leader` and `admin`. A team leader is a field user with extra team rights; they also log their own activity.
- **REQ-ROLE-02** Admins belong to no team and no region. Agents and team leaders take their region from their team.
- **REQ-ROLE-03** A Disabled user cannot sign in, and all their sessions end immediately.
- **REQ-ROLE-04** The system must always keep at least one Active admin. Block disabling or demoting the last one.
- **REQ-ROLE-05** A user cannot change their own role, disable themselves, or reset their own password from the admin screen. They change their own password from the sidebar.
- **REQ-ROLE-06** A team can have more than one team leader. Assigning a new leader through the Teams screen demotes the previous leader(s) of that team to agent.

**Sidebar by role**

| Agent | Team Leader | Admin |
| --- | --- | --- |
| Dashboard | My Dashboard | Management Dashboard |
| Log Activity | Log Activity | Company Calendar |
| My Locations | My Locations | Accounts & Assignment › Accounts, Locations, Location Assignment |
| My Calendar | Team Calendar | Management › Agents, Teams, Regions, Configuration |
|  | Team Dashboard | Data Import |
|  |  | Reports |

**Permission matrix** (Own = records the user is on; Team = records for the user's team; All = everything)

| Capability | Agent | Team Leader | Admin |
| --- | --- | --- | --- |
| Log activity (interviews) | Own | Own | No |
| View KPIs and activity | Own | Own + Team | All |
| Set weekly APV goal | Own | Own + Team | All |
| View and update assigned locations (status, address, contact, notes) | Own | Own | All (via admin screens) |
| Group prospects: create, edit | Own | Own; view Team | No view in mockup (gap) |
| Calendar: view | Own + team-wide + company-wide | Own + Team | All |
| Calendar: add personal events (follow-up, site visit, time off, other) | Own | Own; meetings for Team | Training, meetings, time off, other for anyone |
| Calendar: assign work (enrollment, follow-up, site visit) | No | Team members only | Anyone |
| Calendar: edit or delete an event | Events they created, unless it is assigned work | Any event of their team, except work an admin assigned | All |
| Mark assigned work Completed | Own | Own + Team | All |
| Accounts, locations, location assignment, data import | No | No | Yes |
| Agents, teams, regions, configuration | No | No | Yes |
| Reports and CSV export | No | No | Yes |

- **REQ-ROLE-07** Every list and aggregate endpoint applies the row scope above on the server. For example, a team leader asking for another team's KPIs gets 403, not an empty list.
- **REQ-ROLE-08** Holidays are read-only for everyone.

## 3. Domain data model

Use a relational database (PostgreSQL). Every table has `id` (UUID), `created_at`, `updated_at`, `created_by` and `updated_by`. Use soft-delete (`deleted_at`) for anything the UI can delete, so reports stay reproducible. Money is stored as `numeric(12,2)` in US dollars. Dates without times are `date`; timestamps are UTC `timestamptz`.

**Organisation**

| Entity | Key fields | Rules |
| --- | --- | --- |
| Region | code, name | code: 1–10 chars `[A-Z0-9]`, unique; name unique (case-insensitive). Delete only when no team, account or location uses it. Seed: BRO Broward, MIA Miami-Dade, ORA Orange, PBC Palm Beach |
| Team | name, region\_id | name unique (case-insensitive). Delete only when it has no members |
| User | name, email, role, team\_id, status, start\_date | email unique (case-insensitive), must be a valid address; team\_id required unless role = admin; status Active / Disabled. Region is derived from the team, never stored separately |
| Credential | user\_id, password\_hash, password\_status, set\_at | password\_status: `default` / `temporary` (set by an admin) / `changed` (set by the user). Hash with Argon2id |
| ConfigSetting | key, value, description, is\_system, value\_type | key `^[A-Z][A-Z0-9_]*$`, unique, max 50. System keys cannot be renamed or deleted. Seed: `PPI_GOAL` = 800 (number > 0) |

**Accounts and locations**

| Entity | Key fields | Rules |
| --- | --- | --- |
| Account | name, type, region\_id, pda\_format, status | type: School District / Union / Business / Other. pda\_format: BCSB / Sunshine United / CTA-Orange County / Generic. Disabling an account disables and unassigns all its locations |
| Location | account\_id, name, region\_id, status, address, contact\_name, contact\_phone, location\_status, location\_notes | region defaults to the account's. location\_status: Not Started / Scheduled / Contacted / Follow Up / No Vendor |
| LocationAssignment | location\_id, primary\_agent\_id, secondary\_agent\_id, start\_date, end\_date, target\_ap, target\_enrollments | At most one current assignment per location. Secondary is optional and must differ from primary. Default window 21 days. Keep history rows; never overwrite |
| Prospect | agent\_id, business, employees, contact\_name, contact\_title, phone, email, location (free text), payment\_method, status, notes | status: Contacted / Appointment Set / Appointment Follow-up / Enrollment Scheduled / Enrollment Completed. payment\_method: Payroll / Direct Bank Draft. Requires business, contact, and phone or email |

**Activity**

| Entity | Key fields | Rules |
| --- | --- | --- |
| ActivityEntry (interview) | date, agent\_id, account\_id, location\_id, account\_kind, meeting\_mode, employee\_name, employee\_dob, employee\_email, employee\_cell, status, carrier, deduction\_frequency, deduction\_amount, total\_ap, referral, notes | date ≤ today. location must be assigned to the agent on that date. status: Enrolled / Waived / Follow-Up. account\_kind New / Existing; meeting\_mode In-Person / Virtual. total\_ap computed server-side, 0 unless Enrolled |
| PdaDetails | entry\_id, employee\_ext\_id, ssn\_last4, employer\_group\_number, pda\_region, deduction\_start\_date | Only for non-Generic formats. ssn\_last4 is PII: encrypt at rest, mask in every UI and export |
| PdaProductLine | entry\_id, product, current\_deduction, change\_deduction | product from the format's product list; total = current + change |
| Referral | entry\_id, agent\_id, type, name, contact, status | type Individual / Group; status New / Contacted / Converted |
| FollowUp | entry\_id, agent\_id, employee\_name, location\_id, status, notes | Created automatically when an entry is saved as Follow-Up. status Open / Resolved |

**Planning**

| Entity | Key fields | Rules |
| --- | --- | --- |
| CalendarEvent | type, title, date, end\_date, all\_day, start\_time, end\_time, team\_id, location\_id, notes, status, assigned\_by, assigned\_at, interviews | type: enrollment / followup / sitevisit / meeting / training / timeoff / other. team\_id null = company-wide. status (Assigned / Completed) only for the three work types. interviews (integer ≥ 1) required for enrollment |
| EventAttendee | event\_id, user\_id, role | role primary / secondary. No attendees = whole team (or company when team\_id is null) |
| AssignmentAck | user\_id, event\_id, acknowledged\_at | Drives the "new assignment" alert and badge |
| WeeklyGoal | user\_id, week\_start, apv\_goal | One row per user per week; falls back to the user's default goal |
| MonthlyGoal | user\_id, month, ap\_goal, employees\_closed\_goal | Used by the agent dashboard's monthly progress bars |
| Holiday | date, name, source | source: computed / nager. Read-only to users |
| AuditLog | actor\_id, action, entity, entity\_id, before, after, at | Append-only; written for every admin change, assignment, password reset and disable |

- **REQ-DATA-01** Renaming a region, team or account updates every screen at once because records reference ids, never names. (The mockup stores names; do not copy that.)
- **REQ-DATA-02** Region filters and the Production by Region chart attribute an entry to the region of the agent's team at query time (as the mockup does). Region is never copied onto entries.

## 4. Functional requirements by screen

Each screen below is one mockup page. Every list supports search, the filters named, sorting by name, and an empty state. Every destructive action asks for confirmation. Every save shows a short success toast.

### 4.1 Sign-in and passwords (`index.html`, sidebar)

- **REQ-AUTH-01** Sign in with company email and password. Wrong email, wrong password and disabled account all show the same message: "That email and password don't match an active PULSE account."
- **REQ-AUTH-02** After sign-in, admins land on Management Dashboard; agents and team leaders land on their Dashboard.
- **REQ-AUTH-03** Password rule: at least 8 characters, with at least one letter and one number. The new password must differ from the current one.
- **REQ-AUTH-04** A user whose password status is `default` or `temporary` sees a dismissible banner on every page asking them to change it. Dismissal lasts for the browser session.
- **REQ-AUTH-05** Change Password (sidebar) asks for current, new and confirm-new password.
- **REQ-AUTH-06** Admins set one **default password** (Agents screen › Default Password). New users and users reset to default sign in with it. The dialog shows how many active users are still on it.
- **REQ-AUTH-07** Production adds: SSO via Microsoft Entra ID (preferred) or email-and-password; rate-limited sign-in; account lockout after 10 failures in 15 minutes; forced change on first sign-in instead of only a banner. Remove the mockup's demo-login buttons and role switcher.

### 4.2 Agent dashboard (`agent-dashboard.html`) — agents; team leaders as "My Dashboard"

- **REQ-ADASH-01** Header shows the US week number pill ("Week 47") and team · region.
- **REQ-ADASH-02** New-assignment alert lists work assigned to the user by someone else in the last 7 days that is not past and not acknowledged. "Got it" acknowledges all.
- **REQ-ADASH-03** My Assigned Work lists upcoming assigned work with date, type, location and Mark Complete.
- **REQ-ADASH-04** KPI cards for the chosen range (Today / Week / Month / Year / Custom; default Month = last 30 days): Employees Seen, Employees Closed, Closing Ratio, Total AP, PPI (with target from `PPI_GOAL`), Referrals, Follow-Ups.
- **REQ-ADASH-05** Weekly Goal panel (section 5.4): Weekly APV Goal (editable), APV This Week with progress bar, APV Remaining, People to See, Interviews Remaining, Projected Premium Closure, plus a line naming the PPI and closing ratio used and their basis.
- **REQ-ADASH-06** Monthly goal bars: Monthly AP goal and Employees Closed goal, month to date.
- **REQ-ADASH-07** My Assigned Locations (window end, status), Open Follow-Ups, and Recent Activity tables, each with a link to the full page.
- **REQ-ADASH-08** No calendar widget on this dashboard (removed by request).

### 4.3 Management dashboard (`management-dashboard.html`) — admin; team leaders as "Team Dashboard"

- **REQ-MDASH-01** Team leaders see the same page locked to their team, titled Team Dashboard.
- **REQ-MDASH-02** Filters: range control, Region, Team, Agent, Clear Filters. All cards, charts and tables follow them.
- **REQ-MDASH-03** KPI cards as in REQ-ADASH-04, aggregated over the filter.
- **REQ-MDASH-04** Unscheduled-agent alert: active agents and leaders with no enrollment, follow-up or site visit in the current Sunday–Saturday week, each with an Assign link that opens Assign Work for that person.
- **REQ-MDASH-05** Production by Region chart: Total AP per region, switchable Pie (default) / Bar / Ranked; remember the choice per user.
- **REQ-MDASH-06** Company Goal Progress: Total AP vs company AP goal, PPI vs `PPI_GOAL`.
- **REQ-MDASH-07** Tabs: Agent Performance, Team Performance, Regional Performance (Seen, Closed, Closing Ratio, Total AP, PPI, Referrals, Follow-Ups) and Weekly Goals.
- **REQ-MDASH-08** Weekly Goals tab: per agent — editable Weekly APV Goal, APV This Week, PPI Used, Closing Ratio Used, Basis (Agent actual / Team average / Company average), People to See, Interviews Remaining (or "None scheduled" / "All done"), Projected Premium.
- **REQ-MDASH-09** No calendar widget on this dashboard (removed by request).

### 4.4 Log Activity (`activity-entry.html`)

- **REQ-ACT-01** Meeting details: Date (default today, not in the future), Account (only accounts where the user has an assigned location), Location (only the user's assigned locations under that account), Account Type New/Existing, Meeting Format In-Person/Virtual.
- **REQ-ACT-02** The account's PDA format drives the layout and shows a banner naming it. CTA / Orange County is flagged "Template pending confirmation".
- **REQ-ACT-03** Employee: name (required), date of birth, email, cell phone, Status Enrolled / Waived / Follow-Up.
- **REQ-ACT-04** Enrollment fields appear only when Enrolled. Generic format: Carrier (Aflac, Chubb, Colonial, Other), Deduction Frequency, Deduction Amount. PDA formats: Employee ID, SSN last 4, read-only Employer / Union / Location / Agent name-number, Employer Group Number (BCSB), Region North/Central/South (Sunshine), Payroll Deduction Start Date, and a product grid with Current, New/Change and Total per product plus column totals.
- **REQ-ACT-05** Deduction Frequency: Weekly (52), Bi-Weekly (26), Semi-Monthly (24), Monthly (12), 20 Pay (20). 20 Pay is available for every PDA format. The default is the format's default frequency (20 Pay for school formats, Bi-Weekly for Generic).
- **REQ-ACT-06** Total Annualized Premium is read-only and recalculates live (section 5.2). The server recalculates and ignores any client value.
- **REQ-ACT-07** Validation when Enrolled: DOB required and not in the future; email or 10-digit cell required; Generic needs deduction > 0; PDA formats need Employee ID, 4-digit SSN last 4, start date, and at least one positive New/Change amount. Email and cell are validated whenever entered.
- **REQ-ACT-08** Referrals: a toggle, then one or more rows of Type (Individual / Group), Name, Phone or email.
- **REQ-ACT-09** Special Notes (optional). Saving a Follow-Up also creates an Open follow-up record. The page lists the entries saved in this session.
- **REQ-ACT-10** Users with no assigned locations see "You have no assigned locations. Contact your manager." and cannot save.
- **REQ-ACT-11** Production adds: edit and delete of the user's own entries within a configurable window (default 7 days); offline draft saving on mobile.

### 4.5 My Locations and Group Prospects (`agent-locations.html`)

- **REQ-LOC-01** Assigned Locations tab: each location the user is primary or secondary on, with My Role, account, window, last visit, AP, target progress and activity badge: Not Worked (no entries), Expiring Soon (≤ 4 days left), Worked, or Ended.
- **REQ-LOC-02** Filters: All / Worked / Not Worked / Expiring Soon; search by location or account.
- **REQ-LOC-03** Update Location lets the agent edit Location Status, Address, Site Contact, Contact Phone and Notes, with no approval step. Address shows a Google Maps directions link.
- **REQ-LOC-04** Target column: one progress bar per target set (AP and/or enrollments), green once met. Progress counts Enrolled entries by the primary or secondary agent at that location.
- **REQ-LOC-05** Group Prospects tab: list with search, and **+ New Group** / Edit with Business Name, Number of Employees, Point of Contact, Contact Title, Phone, Email, Location (free text), Payment Method (Payroll / Direct Bank Draft), Status, Notes.

### 4.6 Calendar (`team-calendar.html`) — Company Calendar (admin), Team Calendar (leader), My Calendar (agent)

- **REQ-CAL-01** Month, Week and Agenda (28 days) views; Today, previous and next; weeks run Sunday–Saturday. Remember the view per user.
- **REQ-CAL-02** Filters: Team (admin), Person, and event-type chips (Enrollment, Follow-Up, Site Visit, Team Meeting, Training, Time Off, Other, Holiday).
- **REQ-CAL-03** KPI cards for the visible period and filters: **Interviews Scheduled** (with completed count), Assigned Work, Completed (% of assigned), Overdue (past date, not complete), Time Off.
- **REQ-CAL-04** Add Event types by role (section 2). Time Off spans a date range and is all-day; others need date, start and end with end after start.
- **REQ-CAL-05** Assign Work (admin, team leader): type Enrollment / Follow-Up / Site Visit, agent, optional second agent (enrollment only), location (required except follow-up), date and times, notes. Enrollment requires **Interviews scheduled** (integer ≥ 1). Locations offered are the agent's assigned ones, then others in the agent's region.
- **REQ-CAL-06** Event detail shows type, time, who, team, location with address and directions, interviews, assigned by, notes; actions Edit, Delete and Mark Complete per section 2.
- **REQ-CAL-07** Assigned work shows NEW until acknowledged, and Overdue styling when past and not complete. The sidebar calendar link carries a red badge with the count of new assignments.
- **REQ-CAL-08** Reassigning to a different agent resets `assigned_at` so the new agent is alerted.
- **REQ-CAL-09** Deep links: `?ev=<id>` opens an event; `?assign=1` or `?assign=<userId>` opens Assign Work.

### 4.7 Accounts (`admin-accounts.html`)

- **REQ-ACC-01** List with search, Type, Region and Status (All / Active / Disabled) filters; columns Account, Type, Region, PDA Format, Locations, Status.
- **REQ-ACC-02** Add Account: name, type, region, PDA format. Rename. Disable / Enable.
- **REQ-ACC-03** Disabling an account disables all its locations and clears their assignments.
- **REQ-ACC-04** Delete is blocked when any of its locations has activity: "Disable it instead to preserve reporting data."

### 4.8 Locations (`admin-locations.html`)

- **REQ-ADLOC-01** List with search and status filter; columns Location, Account, Region, Assigned Agents, Status.
- **REQ-ADLOC-02** Add Location under an account (inherits the account's region); Rename; Disable / Enable; Delete blocked when it has activity.

### 4.9 Location Assignment (`admin-assignment.html`)

- **REQ-ASG-01** Table of locations with Agent, Region and status filters (All / Unassigned / Not Worked / Expiring Soon / Disabled): Location/Account, Assigned Agents, Window / Last Visit, Target, Status.
- **REQ-ASG-02** Assign / Reassign one or many locations: Primary Agent, optional Secondary Agent, Start Date, End Date (default start + 21 days), Target AP ($) and Target Enrollments (optional).
- **REQ-ASG-03** Only active agents and team leaders can be assigned. End date must be on or after start date.

### 4.10 Data Import (`admin-data-import.html`)

- **REQ-IMP-01** Upload a CSV with columns Account Name, Account Type, Location Name, Region. Offer a template download.
- **REQ-IMP-02** Preview every row as Ready or Error (missing account name, invalid type, missing location name, unknown region). Region matches a region name or code, case-insensitive.
- **REQ-IMP-03** Import only Ready rows; an existing account name gets the location added under it; new accounts default to PDA format Generic. Show Recently Imported and a count of imported and skipped.
- **REQ-IMP-04** Production adds: idempotent imports (re-uploading the same file creates no duplicates), files up to 10,000 rows processed as a background job, and a downloadable error report.

### 4.11 Agents (`admin-users.html`) — Management › Agents

- **REQ-USR-01** Summary cards: Agents, Team Leaders, Admins, Disabled. Filters: search, Team, Status (default Active), Role (All / Agents / Team Leaders / Admins). `?team=<id>` pre-filters a team.
- **REQ-USR-02** Columns: Name/Email ("You" badge), Team, Region, Role, Added, Password (Default / Set by admin / Changed + Reset), Status, Edit, Disable/Enable.
- **REQ-USR-03** Add User: Full Name, Email, Role (with a description of each role), Team (hidden for Admin; warns when the team already has a leader), Start Date, Password: "Use default password" or "Set a password".
- **REQ-USR-04** Edit User: name, email, role, team. Making someone an admin is blocked while they are assigned to any location.
- **REQ-USR-05** Reset password: "Reset to default" or "Set a new password"; the old password stops working and the user must change it at next sign-in.
- **REQ-USR-06** Disabling an agent: where they are primary and a secondary exists, the secondary becomes primary; where primary with no secondary, the location is unassigned; where secondary, they are removed. The confirmation states these effects with counts.
- **REQ-USR-07** Upload CSV roster: Name, Email, Team, Role (Agent / Team Leader); preview with errors (missing name/email, duplicate email, unknown team, bad role); import Ready rows.

### 4.12 Teams (`admin-teams.html`)

- **REQ-TEAM-01** Summary cards: Teams, Regions Covered (x / total), Teams Without a Leader, Avg. Team Size. Filters: search, Region.
- **REQ-TEAM-02** Columns: Team, Region, Team Leader (or "No leader"), Members, Assigned Locations, Total AP (30 days); actions View members, Edit, Delete.
- **REQ-TEAM-03** Add: name and region. Edit: name, region (moves all members' region) and leader (chosen from members).
- **REQ-TEAM-04** Delete only an empty team.

### 4.13 Regions (`admin-regions.html`)

- **REQ-REG-01** Summary cards: Regions, In Use, Without a Team. Columns: Code, Region Name, Teams, Accounts, Locations, Edit, Delete.
- **REQ-REG-02** Add and Edit take only Region Code and Region Name (rules in section 3). Editing a name warns how many teams, accounts and locations will show it.
- **REQ-REG-03** Delete is blocked while any team, account or location uses the region, with a message giving the counts.
- **REQ-REG-04** Every region dropdown and filter in the system reads this list, sorted by name. Adding a team or account with no regions defined tells the admin to create one first.

### 4.14 Configuration (`admin-config.html`)

- **REQ-CFG-01** Table of settings: Key, Value, Description, Type (System / Custom), Edit, Delete (custom only); search.
- **REQ-CFG-02** Add Setting: Key (rules in section 3), Value (required), Description (optional). System settings: value and description editable, key fixed, typed validation (`PPI_GOAL` number > 0).
- **REQ-CFG-03** Changes take effect on the next page load for every user. Every change is written to the audit log.

### 4.15 Reports (`reports.html`)

- **REQ-RPT-01** Pre-built reports over the same data as the dashboards, each with Export CSV: Production Summary by Agent (Agent, Team, Region, Seen, Closed, Closing Ratio, Total AP, PPI), Closing Ratio Leaderboard, Unworked Locations, Follow-Up Aging, Referral Report.
- **REQ-RPT-02** Reports respect the range control. Exports never include SSN digits.

### 4.16 Cross-cutting UI

- **REQ-UI-01** Light and dark themes (dark default), remembered per user.
- **REQ-UI-02** Collapsible sidebar with collapsible groups; mobile drawer under 768 px; no horizontal page scroll at 360 px and up.
- **REQ-UI-03** WCAG 2.1 AA: keyboard reachable controls, visible focus, labelled fields, 4.5:1 text contrast.

## 5. Business rules and calculations

Implement every rule here once, in a server-side domain module with unit tests that use the worked example in 5.4. Dates are evaluated in the organisation's time zone, America/New\_York (the mockup uses the browser's local time).

### 5.1 Date ranges

| Range | Covers |
| --- | --- |
| Today | Today only |
| Week | Last 7 days including today |
| Month (default) | Last 30 days including today |
| Year | Last 365 days including today |
| Custom | Chosen start and end dates, inclusive |

### 5.2 Annualized premium (AP) for one interview

AP is 0 unless the status is Enrolled. Pay periods per year: Weekly 52, Bi-Weekly 26, Semi-Monthly 24, Monthly 12, 20 Pay 20.

```latex
\text{AP}_{\text{Generic}} = \text{deduction amount} \times \text{periods per year}
```

```latex
\text{AP}_{\text{PDA}} = \max\Big(0, \sum_{\text{products}} \text{New/Change}\Big) \times \text{periods per year}
```

Current deductions are shown for context only and do not add to AP.

### 5.3 KPIs over a set of interviews

| KPI | Formula |
| --- | --- |
| Employees Seen (interviews) | Count of entries |
| Employees Closed | Count of Enrolled entries |
| Closing Ratio | Closed ÷ Seen (0 when Seen = 0) |
| Total AP | Sum of AP |
| PPI | Total AP ÷ Seen (0 when Seen = 0) |
| Referrals | Sum of referral counts |
| Follow-Ups | Count of Follow-Up entries |

The PPI target shown everywhere is the `PPI_GOAL` setting (800). The company AP goal is a separate figure (see 9).

### 5.4 Weekly plan per agent

1. **Basis.** Use the agent's last 30 days. If they have fewer than 5 interviews, use their team's last 30 days; if the team also has fewer than 5, use the whole company's.
2. **PPI used** and **Closing ratio used** come from that basis.
3. **People to See** = ceil(weekly APV goal ÷ PPI used). Blank when there is no goal or PPI is 0.
4. **APV This Week** = Total AP of the agent's entries dated in the current Sunday–Saturday week.
5. **APV Remaining** = max(0, goal − APV This Week).
6. **Interviews Scheduled** = for the agent's calendar events in the current week: each enrollment session counts its `interviews`; each follow-up counts 1; other types count 0. **Interviews Remaining** = those on events not marked Completed.
7. **Projected Enrollments** = round(Interviews Remaining × closing ratio used).
8. **Projected Premium Closure** = Projected Enrollments × PPI used (business-specified; see 9).

Worked example (test fixture), Alyssa Johnson, week of Nov 15–21 2026:

| Input or output | Value |
| --- | --- |
| Weekly APV goal | $6,000 |
| Last 30 days | 17 interviews, 9 enrolled, $7,596.30 AP |
| PPI used / closing ratio used | $446.84 / 52.9% (own basis) |
| People to See | ceil(6,000 ÷ 446.84) = 14 |
| Calendar this week | 4 enrollment sessions: 10 + 6 + 10 + 6, none completed |
| Interviews Remaining | 32 |
| Projected Enrollments | round(32 × 0.529) = 17 |
| Projected Premium Closure | 17 × 446.84 = $7,596 |

### 5.5 Weeks

- **REQ-WEEK-01** Weeks run Sunday to Saturday (US system).
- **REQ-WEEK-02** Week 1 is the week that contains January 1. All days of a week share one number, so Dec 27–31 2026 are Week 1 of 2027.
- **REQ-WEEK-03** Test cases: 2026-01-03 → 1; 2026-01-04 → 2; 2026-11-14 → 46; 2026-11-15 → 47; 2026-12-27 → 1.

### 5.6 Assignments, locations and alerts

- **REQ-RULE-01** A location's activity badge for its agent: Ended when the window end has passed; Not Worked when the agent has no entries there; Expiring Soon when 4 or fewer days remain; otherwise Worked.
- **REQ-RULE-02** Location target progress = Enrolled entries (count and AP) at that location by its current primary or secondary agent. Met when every target that is set is reached.
- **REQ-RULE-03** An assignment is **new** for a user when someone else assigned it, `assigned_at` is within 7 days, its date is today or later, and the user has not acknowledged it. Opening it or "Got it" acknowledges it.
- **REQ-RULE-04** An agent is **unscheduled** when, in the current week, they are on no enrollment, follow-up or site visit. Holidays, meetings, training and time off do not count.
- **REQ-RULE-05** An event is **overdue** when its status is Assigned and its end date is before today.

### 5.7 Holidays

- **REQ-HOL-01** Compute the 11 US federal holidays for last, this and next year: New Year's Day (Jan 1), Martin Luther King Jr. Day (3rd Mon Jan), Washington's Birthday (3rd Mon Feb), Memorial Day (last Mon May), Juneteenth (Jun 19), Independence Day (Jul 4), Labor Day (1st Mon Sep), Columbus Day (2nd Mon Oct), Veterans Day (Nov 11), Thanksgiving (4th Thu Nov), Christmas Day (Dec 25).
- **REQ-HOL-02** A nightly job refreshes them from Nager.Date (`/api/v3/PublicHolidays/{year}/US`, nationwide entries only), falling back to the computed list. Clients never call Nager.Date directly.
- **REQ-HOL-03** Holidays appear as read-only all-day events visible to everyone; they never count as work or interviews.

### 5.8 PDA formats

| Format | Default frequency | Identification fields | Products |
| --- | --- | --- | --- |
| BCSB | 20 Pay | Employee ID, SSN last 4, Employer, Employer Group Number, Location, start date | Accident, Life, Critical Illness (Chubb combined) |
| Sunshine United | 20 Pay | Employee ID, SSN last 4, Employer, Union, School Name, Region (North / Central / South), Agent name and number, start date | Chubb Accident, Chubb Cancer / Critical Illness, Chubb Hospital, Chubb Disability, Chubb LifeTime Benefit Term, Dental, Vision, US Legal Services, Pet Membership, Aflac Group Accident, Aflac Group Critical Illness with Cancer, Aflac Group Hospital Indemnity |
| CTA / Orange County (placeholder) | 20 Pay | Employee ID, SSN last 4, Employer, School / Worksite, start date | Accident, Critical Illness, Hospital Indemnity, Disability, Life |
| Generic | Bi-Weekly | None | Single deduction amount with carrier |

- **REQ-PDA-01** Store formats and their product lists as data (a `PdaFormat` table), not code, so admins can add products without a release.

## 6. Notifications and alerts

The mockup shows in-page alerts and, after the user opts in with **Turn on reminders**, browser notifications while PULSE is open. Production keeps the in-page alerts and adds server-sent push so reminders arrive with the app closed.

| Trigger | Who | In-app | Push (opt-in) | Email (optional) |
| --- | --- | --- | --- | --- |
| Work assigned to me by someone else (REQ-RULE-03) | Assignee(s) | Dashboard alert, sidebar badge, NEW tag | Immediately | Daily digest |
| My assigned work starts within 24 hours | Assignee(s) | — | Once, 24 h before | No |
| Agents with no work scheduled this week (REQ-RULE-04) | Admins (all), team leaders (their team) | Management dashboard alert | Monday 08:00 local | Monday digest |
| Location window ends within 4 days | Primary and secondary agent | Expiring Soon badge | Once | No |
| Password is default or temporary | That user | Banner (REQ-AUTH-04) | — | — |

- **REQ-NOT-01** Each notification is sent at most once per trigger per user; store sends in a `NotificationLog` keyed by user, trigger and target id.
- **REQ-NOT-02** Users manage push and email preferences in their profile; push uses the Web Push API with a service worker.
- **REQ-NOT-03** Notification text never includes employee PII.

## 7. Non-functional requirements and architecture

Target a stateless web API behind a load balancer, one PostgreSQL database, a job queue for imports, notifications and holiday refresh, and a single-page web client. This handles the expected scale (hundreds of field users, about a million interviews a year) without sharding, and scales out by adding API instances.

&#91;embedded content: target architecture · 8 components\]

The client only talks to the API; imports, notifications, holiday refresh and exports run on workers so no request waits on them.

**Targets**

| Area | Requirement |
| --- | --- |
| Scale | 500 active users, 2,000 accounts, 20,000 locations, 1 million interviews per year; design to 10× without schema change |
| Performance | p95 API read ≤ 300 ms, write ≤ 500 ms; dashboards ≤ 1.5 s at 1 year of data; Log Activity usable on 4G |
| Availability | 99.9% monthly; zero-downtime deploys; RPO ≤ 15 min, RTO ≤ 4 h |
| Security | HTTPS only; SSO or Argon2id passwords; role and row scope checked server-side on every request; OWASP ASVS level 2; secrets in a vault |
| Privacy | DOB, email, cell and SSN last 4 are PII: field-level encryption for SSN last 4, masked in UI and exports, access audited; data retention per JM Benefits policy (to be confirmed) |
| Audit | Append-only audit log of admin changes, assignments, password resets, disables and configuration changes, kept 7 years |
| Concurrency | Optimistic locking (version column) on locations, events, users and settings; a stale save returns 409 and the UI asks to reload |
| Time | Store UTC; compute day and week boundaries in America/New\_York |
| Observability | Structured logs with request id; metrics and traces (OpenTelemetry); alerts on error rate and latency |
| Accessibility | WCAG 2.1 AA |
| Browsers | Last 2 versions of Chrome, Edge, Safari (incl. iOS) and Firefox; responsive from 360 px |

**Recommended stack** (an AI agent may substitute equivalents)

| Layer | Choice |
| --- | --- |
| Web client | React + TypeScript, Vite, TanStack Query, a component library with dark mode |
| API | TypeScript (NestJS) or Python (FastAPI), REST + OpenAPI 3.1 contract generated from code |
| Database | PostgreSQL 16 with migrations (Prisma / Alembic); row scope enforced in a repository layer |
| Jobs | Redis-backed queue (BullMQ / Celery) for CSV imports, notifications, holiday refresh, report exports |
| Auth | OIDC (Microsoft Entra ID) with a local-password fallback |
| Files | Object storage (S3-compatible) for uploaded CSVs and generated exports |
| Hosting | Containers on a managed platform (AWS ECS / Azure Container Apps), managed Postgres, CDN for the client |
| CI/CD | Lint, type-check, unit + API + end-to-end (Playwright) tests on every pull request; staging environment with seeded demo data |

## 8. API surface

Expose a versioned REST API at `/api/v1`, described by an OpenAPI 3.1 file that is the contract between client and server. Lists are paginated (`?cursor=&limit=`, max 200), filterable by the screen's filters, and return `{items, nextCursor}`. Errors use RFC 9457 problem JSON with a `code` (e.g. `LAST_ADMIN`, `REGION_IN_USE`, `STALE_VERSION`).

| Resource | Endpoints | Notes |
| --- | --- | --- |
| Auth | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/change-password` | `me` returns user, role, team, nav and password status |
| Users | `GET/POST /users`, `GET/PATCH /users/{id}`, `POST /users/{id}/disable`, `/enable`, `/reset-password`, `POST /users/import` (CSV) | Disable returns the location effects it applied |
| Default password | `GET/PUT /settings/default-password` | Admin only; GET returns count still on default, never the value in production |
| Teams | `GET/POST /teams`, `PATCH/DELETE /teams/{id}` | PATCH accepts `leaderId` |
| Regions | `GET/POST /regions`, `PATCH/DELETE /regions/{id}`, `GET /regions/{id}/usage` | DELETE → 409 `REGION_IN_USE` with counts |
| Config | `GET/POST /config`, `PATCH/DELETE /config/{key}` | System keys: PATCH value only |
| Accounts | `GET/POST /accounts`, `PATCH/DELETE /accounts/{id}`, `POST /accounts/{id}/disable`, `/enable` |  |
| Locations | `GET/POST /locations`, `PATCH/DELETE /locations/{id}`, `PATCH /locations/{id}/field-details` (agent-editable fields) |  |
| Assignments | `GET /assignments`, `POST /assignments` (bulk: location ids, primary, secondary, dates, targets), `DELETE /assignments/{id}` |  |
| Imports | `POST /imports/locations` (upload) → job id; `GET /imports/{id}` (preview, status, errors); `POST /imports/{id}/commit` |  |
| Activity | `GET/POST /activity-entries`, `GET/PATCH/DELETE /activity-entries/{id}` | Server computes AP and validates PDA rules |
| Follow-ups, referrals | `GET /follow-ups`, `PATCH /follow-ups/{id}`; `GET /referrals`, `PATCH /referrals/{id}` |  |
| Prospects | `GET/POST /prospects`, `PATCH /prospects/{id}` |  |
| Calendar | `GET /events?from=&to=&teamId=&userId=&types=`, `POST /events`, `PATCH/DELETE /events/{id}`, `POST /events/{id}/complete`, `POST /assignments/ack` | GET merges holidays |
| Goals | `GET/PUT /users/{id}/weekly-goals/{weekStart}`, `GET/PUT /users/{id}/monthly-goals/{month}` |  |
| Metrics | `GET /metrics/kpis`, `GET /metrics/by-region`, `GET /metrics/by-agent`, `GET /metrics/by-team`, `GET /metrics/weekly-plan?userId=`, `GET /metrics/unscheduled` | All take range + region/team/agent filters; computed by the domain module |
| Reports | \`GET /reports/{name}?format=json | csv\` |
| Holidays | `GET /holidays?year=` | Read-only |
| Notifications | `GET /notifications`, `POST /notifications/subscribe` (Web Push), `PUT /me/notification-preferences` |  |

- **REQ-API-01** Every write takes an `If-Match` version and returns the new version.
- **REQ-API-02** Bulk and import endpoints are idempotent via an `Idempotency-Key` header.

## 9. Open decisions, known gaps and build plan

Build these as the mockup behaves today, but keep each one configurable or isolated in one function until JM Benefits decides.

| # | Topic | Mockup behaviour | Decision needed |
| --- | --- | --- | --- |
| D1 | People to See formula | goal ÷ PPI | The requirements spreadsheet used goal ÷ (PPI × closing ratio), about twice the interviews |
| D2 | Projected Premium Closure | enrollments × PPI | Applies the closing ratio twice; alternatives are remaining interviews × PPI, or enrollments × (AP ÷ enrolled) |
| D3 | Interviews Remaining | Only Completed calendar events reduce it | Should logging an interview at that location also reduce it? |
| D4 | Year-end week numbers | Late-December days are Week 1 of the next year | Or Week 53 of the current year (Excel WEEKNUM) |
| D5 | Holidays | Federal list, no weekend observed days | Add observed days and company days (e.g. day after Thanksgiving)? |
| D6 | CTA / Orange County PDA | Placeholder layout | Approved template and product list |
| D7 | Sunshine product list | Copied from a blurry image | Confirm |
| D8 | Region codes | BRO, MIA, ORA, PBC invented | Confirm codes and completeness |
| D9 | Sunshine PDA "Region" | North / Central / South radio, not linked to Regions | Keep separate or map to Regions? |
| D10 | Prospects | Agents own; leaders view team; no admin view; no conversion | Admin view and prospect-to-account conversion? |
| D11 | Company AP goal | Derived from demo data | Where it is set (a Configuration key?) |
| D12 | Team-leader metrics (UPs, ITVs, PRA) | Not built | Definitions |
| D13 | Agent edits to locations | Saved with no review | Is approval needed? |
| D14 | PII retention | Not defined | Retention period and deletion process |

**Build plan** (each phase ends with its acceptance tests passing in staging)

1. **Foundation:** repository, CI, auth (SSO + passwords), roles and row scope, audit log, Regions, Teams, Agents, Configuration.
2. **Book of business:** Accounts, Locations, Location Assignment, Data Import (background jobs).
3. **Field work:** Log Activity with all PDA layouts and server-side AP; follow-ups, referrals; My Locations; Prospects.
4. **Planning:** Calendar with assign work, interviews scheduled, acknowledgements, holidays job.
5. **Insight:** metrics domain module, agent and management dashboards, weekly plan, reports and CSV export.
6. **Notifications and hardening:** push and email, performance tests at 10× data, security review, accessibility audit, data migration from the current spreadsheet, go-live.

**Definition of done for every REQ:** an automated test proves it; the API enforces its permission; it works at 360 px and in both themes; it is listed in the release notes.
