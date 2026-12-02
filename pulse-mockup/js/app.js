/* PULSE shared app logic: session, KPI math, nav rendering, formatting. */
(function (global) {
  const D = global.PULSE_DATA;

  // Mock persistence: admin edits to teams and users (ADM 02), and agent edits to locations (LOC 01),
  // are kept in this browser's localStorage so every page shows the current names and statuses.
  const ORG_KEY = 'pulse_org_v1';
  const LOC_EDITS_KEY = 'pulse_location_edits_v1';
  try {
    const org = JSON.parse(localStorage.getItem(ORG_KEY));
    if (org && Array.isArray(org.teams) && Array.isArray(org.users)) {
      D.teams.splice(0, D.teams.length, ...org.teams);
      D.users.splice(0, D.users.length, ...org.users);
    }
  } catch (e) {}
  try {
    const edits = JSON.parse(localStorage.getItem(LOC_EDITS_KEY)) || {};
    D.locations.forEach(l => { if (edits[l.id]) Object.assign(l, edits[l.id]); });
  } catch (e) {}
  function saveOrg() {
    try { localStorage.setItem(ORG_KEY, JSON.stringify({ teams: D.teams, users: D.users })); } catch (e) {}
  }

  // Regions (Management → Regions). Stored list replaces the seed list; seed accounts/locations follow renames by region id.
  const REGIONS_KEY = 'pulse_regions_v1';
  try {
    const stored = JSON.parse(localStorage.getItem(REGIONS_KEY));
    if (Array.isArray(stored)) {
      const seedNameById = {};
      D.regions.forEach(r => { seedNameById[r.id] = r.name; });
      const renamed = {};
      stored.forEach(r => { if (seedNameById[r.id] && seedNameById[r.id] !== r.name) renamed[seedNameById[r.id]] = r.name; });
      D.accounts.forEach(a => { if (renamed[a.region]) a.region = renamed[a.region]; });
      D.locations.forEach(l => { if (renamed[l.region]) l.region = renamed[l.region]; });
      D.regions.splice(0, D.regions.length, ...stored);
    }
  } catch (e) {}
  function syncRegionNames() {
    D.regions.sort((a, b) => a.name.localeCompare(b.name));
    D.REGIONS.splice(0, D.REGIONS.length, ...D.regions.map(r => r.name));
  }
  syncRegionNames();
  function saveRegions() {
    syncRegionNames();
    try { localStorage.setItem(REGIONS_KEY, JSON.stringify(D.regions)); } catch (e) {}
  }
  // Where a region name is in use.
  function regionUsage(name) {
    return {
      teams: D.teams.filter(t => t.region === name).length,
      accounts: D.accounts.filter(a => a.region === name).length,
      locations: D.locations.filter(l => l.region === name).length,
    };
  }
  // Rename a region everywhere it is referenced.
  function renameRegion(oldName, newName) {
    if (oldName === newName) return;
    [D.teams, D.users, D.accounts, D.locations].forEach(list => list.forEach(x => { if (x.region === oldName) x.region = newName; }));
    saveOrg();
  }
  // Configuration (Management → Configuration): global key/value constants.
  // System keys are read by the app; their value can change but the key can't be renamed or deleted.
  const CONFIG_KEY = 'pulse_config_v1';
  const SYSTEM_CONFIG = [
    { key: 'PPI_GOAL', value: '800', type: 'number', description: 'PPI goal for each agent: target premium per interview, in dollars.' },
  ];
  function loadConfig() {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(CONFIG_KEY)); } catch (e) {}
    const list = Array.isArray(stored) ? stored.filter(c => c && c.key) : [];
    SYSTEM_CONFIG.forEach(sys => {
      const found = list.find(c => c.key === sys.key);
      if (found) Object.assign(found, { system: true, type: sys.type });
      else list.unshift({ ...sys, system: true });
    });
    return list;
  }
  function saveConfig(list) {
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(list.map(({ key, value, description }) => ({ key, value, description })))); } catch (e) {}
    applyConfig();
  }
  function getConfig(key, fallback) {
    const c = loadConfig().find(x => x.key === key);
    return c && c.value !== '' ? c.value : fallback;
  }
  function applyConfig() {
    D.goals.companyPPI = Number(getConfig('PPI_GOAL', 800)) || 800;
  }
  applyConfig();

  // Region dropdown options. `selected` is a region name.
  function regionOptions(selected) {
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return D.REGIONS.map(r => `<option value="${esc(r)}"${r === selected ? ' selected' : ''}>${esc(r)}</option>`).join('');
  }
  const LOCATION_EDITABLE = ['address', 'contactName', 'contactPhone', 'locationStatus', 'locationNotes'];
  function saveLocationEdit(locId, fields) {
    const loc = D.locations.find(l => l.id === locId);
    if (!loc) return;
    let edits = {};
    try { edits = JSON.parse(localStorage.getItem(LOC_EDITS_KEY)) || {}; } catch (e) {}
    const clean = {};
    LOCATION_EDITABLE.forEach(k => { if (k in fields) clean[k] = fields[k]; });
    clean.updatedAt = new Date().toISOString();
    edits[locId] = Object.assign(edits[locId] || {}, clean);
    Object.assign(loc, clean);
    try { localStorage.setItem(LOC_EDITS_KEY, JSON.stringify(edits)); } catch (e) {}
  }

  // Group prospects (GRP 01)
  const PROSPECT_KEY = 'pulse_prospects_v1';
  const prospects = {
    all() {
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(PROSPECT_KEY)); } catch (e) {}
      if (Array.isArray(saved)) return saved;
      return D.prospects.map((p, i) => i < 2 ? Object.assign({}, p, { agentId: DEMO_USERS.agent.id }) : p);
    },
    save(p) {
      const list = prospects.all();
      const i = list.findIndex(x => x.id === p.id);
      p.updatedAt = new Date().toISOString().slice(0, 10);
      if (i >= 0) list[i] = p; else list.unshift(p);
      try { localStorage.setItem(PROSPECT_KEY, JSON.stringify(list)); } catch (e) {}
    },
  };

  function busiestAgent(role) {
    const counts = {};
    D.activityEntries.forEach(e => { counts[e.agentId] = (counts[e.agentId] || 0) + 1; });
    return D.users.filter(u => u.role === role).sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0))[0];
  }
  // The demo agent works at least one school account, so Log Activity shows a PDA layout (ACT 04).
  function demoAgent() {
    const counts = {};
    D.activityEntries.forEach(e => { counts[e.agentId] = (counts[e.agentId] || 0) + 1; });
    const pdaAgent = u => D.locations.some(l => (l.assignedAgentId === u.id || l.secondaryAgentId === u.id) &&
      (D.accounts.find(a => a.id === l.accountId) || {}).pdaFormat !== 'Generic');
    const pool = D.users.filter(u => u.role === 'agent' && pdaAgent(u));
    return (pool.length ? pool : D.users.filter(u => u.role === 'agent')).sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0))[0];
  }
  const DEMO_USERS = {
    agent: demoAgent(),
    team_leader: busiestAgent('team_leader'),
    admin: D.users.find(u => u.role === 'admin'),
  };

  function getCurrentUser() {
    const id = localStorage.getItem('pulse_user_id');
    return D.users.find(u => u.id === id) || DEMO_USERS.agent;
  }
  function setCurrentUser(userId) {
    localStorage.setItem('pulse_user_id', userId);
  }

  function fmtCurrency(n) {
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function fmtPercent(n) {
    if (!isFinite(n)) return '—';
    return Math.round(n * 100) + '%';
  }
  function fmtNumber(n) {
    return Math.round(n).toLocaleString('en-US');
  }
  function fmtDate(iso) {
    const d = new Date(iso + 'T00:00:00');
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function daysUntil(iso) {
    const target = new Date(iso + 'T00:00:00');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return Math.round((target - today) / 86400000);
  }

  function rangeStart(rangeKey, customStart) {
    const now = new Date(); now.setHours(0, 0, 0, 0);
    if (rangeKey === 'today') return now;
    if (rangeKey === 'week') { const d = new Date(now); d.setDate(d.getDate() - 6); return d; }
    if (rangeKey === 'month') { const d = new Date(now); d.setDate(d.getDate() - 29); return d; }
    if (rangeKey === 'year') { const d = new Date(now); d.setDate(d.getDate() - 364); return d; }
    if (rangeKey === 'custom' && customStart) return new Date(customStart + 'T00:00:00');
    const d = new Date(now); d.setDate(d.getDate() - 29); return d;
  }

  function filterEntries(opts) {
    opts = opts || {};
    const start = rangeStart(opts.range || 'month', opts.customStart);
    const end = opts.customEnd ? new Date(opts.customEnd + 'T23:59:59') : new Date();
    return D.activityEntries.filter(e => {
      const d = new Date(e.date + 'T00:00:00');
      if (d < start || d > end) return false;
      if (opts.agentId && e.agentId !== opts.agentId) return false;
      if (opts.teamId) {
        const u = D.users.find(u => u.id === e.agentId);
        if (!u || u.teamId !== opts.teamId) return false;
      }
      if (opts.region) {
        const u = D.users.find(u => u.id === e.agentId);
        if (!u || u.region !== opts.region) return false;
      }
      if (opts.accountId && e.accountId !== opts.accountId) return false;
      if (opts.locationId && e.locationId !== opts.locationId) return false;
      return true;
    });
  }

  function computeKPIs(entries) {
    const seen = entries.length;
    const closed = entries.filter(e => e.status === 'Enrolled').length;
    const totalAP = entries.reduce((s, e) => s + (e.status === 'Enrolled' ? e.totalAP : 0), 0);
    const referrals = entries.reduce((s, e) => s + e.numReferrals, 0);
    const followUps = entries.filter(e => e.status === 'Follow-Up').length;
    return {
      seen, closed,
      closingRatio: seen ? closed / seen : 0,
      totalAP,
      ppe: seen ? totalAP / seen : 0,
      referrals,
      followUps,
    };
  }

  // A location has a primary agent (assignedAgentId) and an optional secondary agent (secondaryAgentId); both can work it.
  function isAssignedTo(loc, userId) {
    return !!userId && (loc.assignedAgentId === userId || loc.secondaryAgentId === userId);
  }
  function assignmentRole(loc, userId) {
    if (loc.assignedAgentId === userId) return 'primary';
    if (loc.secondaryAgentId === userId) return 'secondary';
    return null;
  }
  function clearAssignment(loc) {
    loc.assignedAgentId = null; loc.secondaryAgentId = null; loc.assignmentStart = null; loc.assignmentEnd = null;
    loc.targetAP = null; loc.targetEnrollments = null;
  }
  // Table cell: primary agent name, with the secondary agent (if any) underneath.
  function renderAgentsCell(loc, emptyText) {
    const primary = loc.assignedAgentId && D.users.find(u => u.id === loc.assignedAgentId);
    if (!primary) return `<span class="faint">${emptyText || '— Not assigned —'}</span>`;
    const secondary = loc.secondaryAgentId && D.users.find(u => u.id === loc.secondaryAgentId);
    return `<div style="white-space:nowrap;">${primary.name} <span class="badge badge-blue">Primary</span></div>` +
      (secondary ? `<div class="muted" style="font-size:12.5px; margin-top:4px; white-space:nowrap;">${secondary.name} <span class="badge badge-gray">Secondary</span></div>` : '');
  }

  // Progress toward a location's target: enrolled AP and enrollments logged by its primary and secondary agents at that location.
  function locationProgress(loc) {
    const enrolled = D.activityEntries.filter(e => e.locationId === loc.id && isAssignedTo(loc, e.agentId) && e.status === 'Enrolled');
    return { ap: enrolled.reduce((s, e) => s + e.totalAP, 0), enrollments: enrolled.length };
  }
  function hasTarget(loc) { return !!(loc.targetAP || loc.targetEnrollments); }
  function targetMet(loc, progress) {
    const p = progress || locationProgress(loc);
    return hasTarget(loc) && (!loc.targetAP || p.ap >= loc.targetAP) && (!loc.targetEnrollments || p.enrollments >= loc.targetEnrollments);
  }
  // Table cell: one compact progress bar per target that is set (green once met).
  function renderTargetCell(loc, progress) {
    if (!hasTarget(loc)) return '<span class="faint">No target</span>';
    const p = progress || locationProgress(loc);
    const bar = (label, actual, target, fmt) => {
      const pct = Math.min(1, actual / target);
      return `<div class="target-line">
          <div class="target-line-head"><span class="muted">${label}</span><span class="mono"><strong>${fmt(actual)}</strong> / ${fmt(target)}</span></div>
          <div class="progress-track sm"><div class="progress-fill ${pct >= 1 ? 'over' : ''}" style="width:${pct * 100}%"></div></div>
        </div>`;
    };
    return `<div class="target-cell">
        ${loc.targetAP ? bar('AP', p.ap, loc.targetAP, fmtCurrency) : ''}
        ${loc.targetEnrollments ? bar('Enrolled', p.enrollments, loc.targetEnrollments, fmtNumber) : ''}
      </div>`;
  }

  function initials(name) {
    return name.split(' ').map(p => p[0]).join('').slice(0, 2).toUpperCase();
  }

  const ICON_PATHS = {
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    barchart: '<path d="M3 3v18h18"/><rect x="7" y="12" width="3" height="6"/><rect x="12" y="8" width="3" height="10"/><rect x="17" y="5" width="3" height="13"/>',
    building: '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 21v-4h6v4"/><path d="M8 7h.01M12 7h.01M16 7h.01M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01"/>',
    clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><rect x="9" y="2" width="6" height="4" rx="1"/><path d="M9 12l2 2 4-4"/>',
    users: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.2c2.4.4 4.5 2.4 4.5 5.8"/>',
    upload: '<path d="M12 16V4"/><path d="M6 10l6-6 6 6"/><path d="M4 20h16"/>',
    report: '<path d="M6 3h9l5 5v13H6z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6M9 9h2"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/>',
    key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 20 3"/><path d="M16 7l3 3"/><path d="M14 9l2 2"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4M16 3v4"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18Z"/>',
    settings: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    menu: '<path d="M3 6h18"/><path d="M3 12h18"/><path d="M3 18h18"/>',
    chevron: '<path d="M15 6l-6 6 6 6"/>',
    chevrondown: '<path d="M6 9l6 6 6-6"/>',
    sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.4M12 19.1v2.4M4.4 4.4l1.7 1.7M17.9 17.9l1.7 1.7M2.5 12h2.4M19.1 12h2.4M4.4 19.6l1.7-1.7M17.9 6.1l1.7-1.7"/>',
    moon: '<path d="M20.5 13.4A8.5 8.5 0 1 1 10.6 3.5a6.8 6.8 0 0 0 9.9 9.9Z"/>',
  };
  function icon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name] || ''}</svg>`;
  }

  // JM Benefits monogram; strokes follow currentColor, letters follow --mark-ink.
  const BRAND_MARK = `<svg viewBox="0 0 80 80" aria-hidden="true">
    <circle cx="40" cy="40" r="37" fill="none" stroke="currentColor" stroke-width="3.2"/>
    <path d="M15 33 Q40 4 65 33" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
    <text x="40" y="54" text-anchor="middle" font-family="Cinzel, Georgia, 'Times New Roman', serif" font-size="27" font-weight="600" style="fill: var(--mark-ink, currentColor)">JM</text>
  </svg>`;

  // Dark is the default theme; only an explicit "light" choice switches it off.
  const THEME_KEY = 'pulse_theme';
  function getTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }
  function setTheme(theme) {
    if (theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
  }

  const NAV = {
    agent: [
      { href: 'agent-dashboard.html', label: 'Dashboard', icon: 'dashboard' },
      { href: 'activity-entry.html', label: 'Log Activity', icon: 'edit' },
      { href: 'agent-locations.html', label: 'My Locations', icon: 'pin' },
      { href: 'team-calendar.html', label: 'My Calendar', icon: 'calendar' },
    ],
    team_leader: [
      { href: 'agent-dashboard.html', label: 'My Dashboard', icon: 'dashboard' },
      { href: 'activity-entry.html', label: 'Log Activity', icon: 'edit' },
      { href: 'agent-locations.html', label: 'My Locations', icon: 'pin' },
      { href: 'team-calendar.html', label: 'Team Calendar', icon: 'calendar' },
      { href: 'management-dashboard.html', label: 'Team Dashboard', icon: 'barchart' },
    ],
    admin: [
      { href: 'management-dashboard.html', label: 'Management Dashboard', icon: 'barchart' },
      { href: 'team-calendar.html', label: 'Company Calendar', icon: 'calendar' },
      { id: 'accounts-assignment', label: 'Accounts & Assignment', icon: 'building', children: [
        { href: 'admin-accounts.html', label: 'Accounts', icon: 'building' },
        { href: 'admin-locations.html', label: 'Locations', icon: 'pin' },
        { href: 'admin-assignment.html', label: 'Location Assignment', icon: 'clipboard' },
      ] },
      { id: 'user-management', label: 'Management', icon: 'users', children: [
        { href: 'admin-users.html', label: 'Agents', icon: 'user' },
        { href: 'admin-teams.html', label: 'Teams', icon: 'users' },
        { href: 'admin-regions.html', label: 'Regions', icon: 'globe' },
        { href: 'admin-config.html', label: 'Configuration', icon: 'settings' },
      ] },
      { href: 'admin-data-import.html', label: 'Data Import', icon: 'upload' },
      { href: 'reports.html', label: 'Reports', icon: 'report' },
    ],
  };

  const SIDEBAR_COLLAPSE_KEY = 'pulse_sidebar_collapsed';
  function navGroupKey(id) { return 'pulse_navgroup_' + id + '_open'; }

  function renderNavLinks(links, activeHref) {
    return links.map(l => {
      if (l.children) {
        const isActiveGroup = l.children.some(c => c.href === activeHref);
        const stored = localStorage.getItem(navGroupKey(l.id));
        const isOpen = isActiveGroup || stored === null || stored === 'true';
        return `
          <div class="sidebar-group ${isOpen ? 'open' : ''}" data-group="${l.id}">
            <button type="button" class="sidebar-link sidebar-group-header ${isActiveGroup ? 'active' : ''}" title="${l.label}">
              ${icon(l.icon)}<span class="sidebar-link-label">${l.label}</span>
              <span class="sidebar-group-chevron">${icon('chevrondown')}</span>
            </button>
            <div class="sidebar-group-children">
              ${l.children.map(c => `<a href="${c.href}" class="sidebar-link sidebar-sublink ${activeHref === c.href ? 'active' : ''}" title="${c.label}">${icon(c.icon)}<span class="sidebar-link-label">${c.label}</span></a>`).join('')}
            </div>
          </div>`;
      }
      return `<a href="${l.href}" class="sidebar-link ${activeHref === l.href ? 'active' : ''}" title="${l.label}">${icon(l.icon)}<span class="sidebar-link-label">${l.label}</span></a>`;
    }).join('');
  }

  function renderNav(activeHref) {
    const user = getCurrentUser();
    const mount = document.getElementById('pulse-nav');
    if (!mount) return;
    document.body.classList.add('has-sidebar');
    const links = NAV[user.role] || NAV.agent;
    const roleLabel = { agent: 'Agent', team_leader: 'Team Leader', admin: 'Administrator' }[user.role];
    let collapsed = localStorage.getItem(SIDEBAR_COLLAPSE_KEY);
    if (collapsed === null) collapsed = (window.innerWidth < 900) ? 'true' : 'false';
    if (collapsed === 'true') mount.classList.add('collapsed');

    mount.innerHTML = `
      <div class="sidebar-header">
        <a class="nav-brand" href="${user.role === 'admin' ? 'management-dashboard.html' : 'agent-dashboard.html'}">
          <span class="nav-brand-mark">${BRAND_MARK}</span>
          <span class="nav-brand-text"><small>Benefits</small><strong>PULSE</strong></span>
        </a>
      </div>
      <nav class="sidebar-links">
        ${renderNavLinks(links, activeHref)}
      </nav>
      <button class="sidebar-toggle" id="sidebar-toggle" title="${collapsed === 'true' ? 'Expand' : 'Collapse'} sidebar">${icon('chevron')}<span class="sidebar-toggle-label">Collapse</span></button>
      <div class="sidebar-footer">
        <select id="demo-role-switch" class="role-switch" title="Demo: switch logged-in user">
          <option value="${DEMO_USERS.agent.id}" ${user.id === DEMO_USERS.agent.id ? 'selected' : ''}>Demo: Agent — ${DEMO_USERS.agent.name}</option>
          <option value="${DEMO_USERS.team_leader.id}" ${user.id === DEMO_USERS.team_leader.id ? 'selected' : ''}>Demo: Team Leader — ${DEMO_USERS.team_leader.name}</option>
          <option value="${DEMO_USERS.admin.id}" ${user.id === DEMO_USERS.admin.id ? 'selected' : ''}>Demo: Admin — ${DEMO_USERS.admin.name}</option>
        </select>
        <div class="sidebar-user">
          <div class="nav-avatar" title="${user.name} — ${roleLabel}">${initials(user.name)}</div>
          <div class="sidebar-user-meta"><strong>${user.name}</strong><span>${roleLabel}</span></div>
        </div>
        <button type="button" class="nav-logout" id="change-password-link" title="Change password">${icon('key')}<span class="nav-logout-label">Change password</span></button>
        <a class="nav-logout" href="index.html" title="Sign out">${icon('logout')}<span class="nav-logout-label">Sign out</span></a>
      </div>`;

    const toggleBtn = document.getElementById('sidebar-toggle');
    toggleBtn.addEventListener('click', () => {
      const isCollapsed = mount.classList.toggle('collapsed');
      localStorage.setItem(SIDEBAR_COLLAPSE_KEY, isCollapsed ? 'true' : 'false');
      toggleBtn.title = (isCollapsed ? 'Expand' : 'Collapse') + ' sidebar';
    });
    mount.querySelectorAll('.sidebar-group-header').forEach(btn => {
      btn.addEventListener('click', () => {
        if (mount.classList.contains('collapsed')) {
          mount.classList.remove('collapsed');
          localStorage.setItem(SIDEBAR_COLLAPSE_KEY, 'false');
          toggleBtn.title = 'Collapse sidebar';
          return;
        }
        const groupEl = btn.closest('.sidebar-group');
        const isOpen = groupEl.classList.toggle('open');
        localStorage.setItem(navGroupKey(groupEl.dataset.group), isOpen ? 'true' : 'false');
      });
    });
    document.getElementById('demo-role-switch').addEventListener('change', function (e) {
      setCurrentUser(e.target.value);
      const u = D.users.find(x => x.id === e.target.value);
      const dest = (u.role === 'admin') ? 'management-dashboard.html' : 'agent-dashboard.html';
      window.location.href = dest;
    });

    // --- Mobile drawer (hidden by default; opened via the topbar hamburger button) ---
    let backdrop = document.getElementById('sidebar-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'sidebar-backdrop';
      backdrop.className = 'sidebar-backdrop';
      mount.parentNode.insertBefore(backdrop, mount.nextSibling);
    }
    function closeMobileDrawer() {
      mount.classList.remove('mobile-open');
      backdrop.classList.remove('show');
    }
    backdrop.addEventListener('click', closeMobileDrawer);
    mount.querySelectorAll('.sidebar-link:not(.sidebar-group-header)').forEach(el => el.addEventListener('click', closeMobileDrawer));
    window.addEventListener('resize', () => { if (window.innerWidth > 768) closeMobileDrawer(); });

    refreshCalendarBadge();
    renderTopbar(user);
    runReminders(user);
    document.getElementById('change-password-link').addEventListener('click', () => { closeMobileDrawer(); openChangePassword(); });
    renderPasswordBanner(user);
  }

  const PAGE_TITLES = {
    'agent-dashboard.html': 'Dashboard',
    'activity-entry.html': 'Log Activity',
    'agent-locations.html': 'My Locations',
    'management-dashboard.html': 'Management Dashboard',
    'admin-accounts.html': 'Accounts',
    'admin-locations.html': 'Locations',
    'admin-assignment.html': 'Location Assignment',
    'admin-users.html': 'Agents',
    'admin-teams.html': 'Teams',
    'admin-regions.html': 'Regions',
    'admin-config.html': 'Configuration',
    'admin-data-import.html': 'Data Import',
    'reports.html': 'Reports',
    'team-calendar.html': 'Team Calendar',
  };

  function renderTopbar(user) {
    const pageEl = document.querySelector('.page');
    if (!pageEl) return;
    let wrap = document.getElementById('pulse-content');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'pulse-content';
      pageEl.parentNode.insertBefore(wrap, pageEl);
      wrap.appendChild(pageEl);
      const topbar = document.createElement('div');
      topbar.id = 'pulse-topbar';
      wrap.insertBefore(topbar, pageEl);
    }
    const topbar = document.getElementById('pulse-topbar');
    const page = window.location.pathname.split('/').pop();
    const title = (page === 'team-calendar.html' && user.role === 'agent') ? 'My Calendar' : (PAGE_TITLES[page] || '');
    const theme = getTheme();
    topbar.innerHTML = `
      <div class="topbar-left">
        <button class="topbar-menu-btn" id="topbar-menu-btn" title="Open menu" aria-label="Open menu">${icon('menu')}</button>
        <div class="topbar-crumb">${title}</div>
      </div>
      <div class="topbar-right">
        ${notify.supported() ? `<button class="theme-toggle" id="notify-toggle" title="${{ granted: 'Reminders are on. Turn them off in your browser\'s site settings.', denied: 'Reminders are blocked in your browser\'s site settings.' }[notify.permission()] || 'Get push reminders for assigned work and scheduling alerts'}">
          ${icon('bell')}<span class="theme-toggle-label">${{ granted: 'Reminders on', denied: 'Reminders blocked' }[notify.permission()] || 'Turn on reminders'}</span>
        </button>` : ''}
        <button class="theme-toggle" id="theme-toggle" title="Switch to ${theme === 'dark' ? 'light' : 'dark'} mode">
          ${icon(theme === 'dark' ? 'sun' : 'moon')}
          <span class="theme-toggle-label">${theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
        </button>
      </div>`;
    const nt = document.getElementById('notify-toggle');
    if (nt) nt.addEventListener('click', () => {
      if (notify.permission() !== 'default') return;
      notify.enable().then(() => { renderTopbar(user); runReminders(user); });
    });
    document.getElementById('theme-toggle').addEventListener('click', () => {
      const next = getTheme() === 'dark' ? 'light' : 'dark';
      setTheme(next);
      renderTopbar(user);
    });
    const menuBtn = document.getElementById('topbar-menu-btn');
    const sidebarEl = document.getElementById('pulse-nav');
    const backdropEl = document.getElementById('sidebar-backdrop');
    if (menuBtn && sidebarEl && backdropEl) {
      menuBtn.addEventListener('click', () => {
        sidebarEl.classList.add('mobile-open');
        backdropEl.classList.add('show');
      });
    }
  }

  /**
   * Renders a Today/Week/Month/Year/Custom range control into mountEl.
   * opts: { initial: 'month', onChange(state) } where state = { range, customStart, customEnd, label }.
   * Returns { getState() }.
   */
  function mountRangeControl(mountEl, opts) {
    opts = opts || {};
    let range = opts.initial || 'month';
    let customStart = null, customEnd = null;

    function todayISO() { return new Date().toISOString().slice(0, 10); }
    function defaultCustomStart() {
      const d = rangeStart('month');
      return d.toISOString().slice(0, 10);
    }

    mountEl.innerHTML = `
      <div class="range-tabs-wrap">
        <div class="range-tabs" id="rc-tabs">
          <button type="button" data-range="today">Today</button>
          <button type="button" data-range="week">Week</button>
          <button type="button" data-range="month">Month</button>
          <button type="button" data-range="year">Year</button>
          <button type="button" data-range="custom" id="rc-custom-btn">Custom</button>
        </div>
        <div class="custom-range-popover" id="rc-popover">
          <div class="field-group" style="margin-bottom:10px;">
            <label>Start Date</label>
            <input type="date" id="rc-start">
          </div>
          <div class="field-group" style="margin-bottom:6px;">
            <label>End Date</label>
            <input type="date" id="rc-end">
          </div>
          <div class="hint" id="rc-error" style="color:var(--red); display:none; margin-bottom:8px;">End date must be on or after the start date.</div>
          <div style="display:flex; gap:8px; justify-content:flex-end; margin-top:8px;">
            <button type="button" class="btn btn-secondary btn-sm" id="rc-cancel">Cancel</button>
            <button type="button" class="btn btn-primary btn-sm" id="rc-apply">Apply</button>
          </div>
        </div>
      </div>`;

    const tabsEl = mountEl.querySelector('#rc-tabs');
    const popover = mountEl.querySelector('#rc-popover');
    const customBtn = mountEl.querySelector('#rc-custom-btn');
    const startInput = mountEl.querySelector('#rc-start');
    const endInput = mountEl.querySelector('#rc-end');
    const errorEl = mountEl.querySelector('#rc-error');
    startInput.max = todayISO(); endInput.max = todayISO();

    function setActiveButton() {
      tabsEl.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.range === range));
    }
    function emit() {
      setActiveButton();
      if (typeof opts.onChange === 'function') {
        opts.onChange({ range, customStart, customEnd, label: customLabel() });
      }
    }
    function customLabel() {
      if (range !== 'custom' || !customStart || !customEnd) return 'Custom';
      return fmtDate(customStart) + ' – ' + fmtDate(customEnd);
    }
    function openPopover() {
      startInput.value = customStart || defaultCustomStart();
      endInput.value = customEnd || todayISO();
      errorEl.style.display = 'none';
      popover.classList.add('open');
    }
    function closePopover() { popover.classList.remove('open'); }

    tabsEl.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn.dataset.range === 'custom') {
          if (popover.classList.contains('open')) closePopover(); else openPopover();
          return;
        }
        closePopover();
        range = btn.dataset.range;
        emit();
      });
    });
    mountEl.querySelector('#rc-cancel').addEventListener('click', (e) => { e.stopPropagation(); closePopover(); });
    mountEl.querySelector('#rc-apply').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!startInput.value || !endInput.value || endInput.value < startInput.value) {
        errorEl.style.display = 'block';
        return;
      }
      customStart = startInput.value; customEnd = endInput.value; range = 'custom';
      customBtn.textContent = customLabel();
      closePopover();
      emit();
    });
    popover.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => closePopover());

    setActiveButton();
    return { getState: () => ({ range, customStart, customEnd }) };
  }

  let uidCounter = 1000;
  function uid(prefix) { return prefix + '_' + (uidCounter++) + '_' + Math.floor(Math.random() * 1e4); }

  /* Minimal CSV parsing — comma-delimited, first row = headers. No quoted-comma support (documented in each upload UI). */
  function parseCSV(text) {
    const lines = text.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(l => l.length);
    if (!lines.length) return { headers: [], rows: [] };
    const headers = lines[0].split(',').map(h => h.trim());
    const rows = lines.slice(1).map(line => {
      const cells = line.split(',').map(c => c.trim());
      const row = {};
      headers.forEach((h, i) => { row[h] = cells[i] !== undefined ? cells[i] : ''; });
      return row;
    });
    return { headers, rows };
  }

  function downloadCSV(filename, headers, rows) {
    const esc = (v) => {
      const s = String(v == null ? '' : v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [headers.join(',')].concat(rows.map(r => headers.map(h => esc(r[h])).join(',')));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // --- Passwords (mock only: kept in this browser's localStorage so it carries across pages) ---
  // Admin sets one default password. New agents, and agents an admin resets, sign in with it and are asked to change it.
  const PW_KEY = 'pulse_passwords';
  const FALLBACK_DEFAULT_PASSWORD = 'Pulse@2026';
  function savePasswords(store) {
    try { localStorage.setItem(PW_KEY, JSON.stringify(store)); } catch (e) {}
  }
  function loadPasswords() {
    let store = null;
    try { store = JSON.parse(localStorage.getItem(PW_KEY)); } catch (e) {}
    if (!store || !store.users) {
      // Seed: about two thirds of the roster have already set their own password. The demo users start on the default.
      const demoIds = Object.values(DEMO_USERS).map(u => u.id);
      store = { defaultPassword: FALLBACK_DEFAULT_PASSWORD, defaultSetAt: null, users: {} };
      D.users.forEach((u, i) => {
        if (u.role !== 'admin' && !demoIds.includes(u.id) && i % 3 !== 0) store.users[u.id] = { status: 'changed', password: null, at: null };
      });
      savePasswords(store);
    }
    return store;
  }
  function getDefaultPassword() { return loadPasswords().defaultPassword; }
  function setDefaultPassword(pw) {
    const store = loadPasswords();
    store.defaultPassword = pw; store.defaultSetAt = new Date().toISOString().slice(0, 10);
    savePasswords(store);
  }
  // 'default' = still on the admin's default password; 'temporary' = an admin set a password just for them;
  // 'changed' = the user set their own. 'default' and 'temporary' users are asked to change it.
  function passwordStatus(userId) {
    const rec = loadPasswords().users[userId];
    if (rec && (rec.status === 'changed' || rec.status === 'temporary')) return rec.status;
    return 'default';
  }
  function mustChangePassword(userId) { return passwordStatus(userId) !== 'changed'; }
  function checkPassword(userId, pw) {
    const store = loadPasswords();
    const rec = store.users[userId];
    if (rec && rec.status === 'temporary') return rec.password === pw;
    if (rec && rec.status === 'changed') return rec.password === null || rec.password === pw; // seeded users have no known password
    return pw === store.defaultPassword;
  }
  // Admin sets a specific password for one user. They sign in with it and are asked to change it.
  function setUserPassword(userId, pw) {
    const store = loadPasswords();
    store.users[userId] = { status: 'temporary', password: pw, at: new Date().toISOString().slice(0, 10) };
    savePasswords(store);
  }
  function findUserByEmail(email) {
    const e = String(email || '').trim().toLowerCase();
    return D.users.find(u => u.email.toLowerCase() === e && u.status === 'active') || null;
  }
  function homeFor(user) {
    return user.role === 'admin' ? 'management-dashboard.html' : 'agent-dashboard.html';
  }
  function changePassword(userId, pw) {
    const store = loadPasswords();
    store.users[userId] = { status: 'changed', password: pw, at: new Date().toISOString().slice(0, 10) };
    savePasswords(store);
  }
  function resetPassword(userId) {
    const store = loadPasswords();
    delete store.users[userId];
    savePasswords(store);
  }
  // Returns an error message, or '' when the password is acceptable.
  function passwordProblem(pw) {
    if (pw.length < 8) return 'Password must be at least 8 characters.';
    if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must include at least one letter and one number.';
    return '';
  }

  function flashToast(text) {
    let t = document.getElementById('toast');
    if (!t) {
      t = document.createElement('div');
      t.className = 'toast'; t.id = 'toast';
      t.innerHTML = '<span class="dot"></span><span id="toast-text"></span>';
      document.body.appendChild(t);
    }
    document.getElementById('toast-text').textContent = text;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2800);
  }

  function openChangePassword() {
    const user = getCurrentUser();
    let modal = document.getElementById('change-password-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal-overlay'; modal.id = 'change-password-modal';
      modal.innerHTML = `
        <div class="modal" style="max-width:420px;">
          <div class="modal-header">
            <h3>Change Password</h3>
            <button class="close-x" data-cp-close>✕</button>
          </div>
          <div class="modal-body">
            <p class="sub" id="cp-intro"></p>
            <div class="field-group">
              <label>Current Password</label>
              <input type="password" id="cp-current" autocomplete="current-password">
            </div>
            <div class="field-group">
              <label>New Password</label>
              <input type="password" id="cp-new" autocomplete="new-password">
              <span class="hint">At least 8 characters, with a letter and a number.</span>
            </div>
            <div class="field-group">
              <label>Confirm New Password</label>
              <input type="password" id="cp-confirm" autocomplete="new-password">
            </div>
            <p class="field-error" id="cp-error" style="display:none;"></p>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" data-cp-close>Cancel</button>
            <button class="btn btn-primary" id="cp-save">Update Password</button>
          </div>
        </div>`;
      document.body.appendChild(modal);
      modal.querySelectorAll('[data-cp-close]').forEach(b => b.addEventListener('click', () => modal.classList.remove('open')));
      document.getElementById('cp-save').addEventListener('click', () => {
        const u = getCurrentUser();
        const cur = document.getElementById('cp-current').value;
        const next = document.getElementById('cp-new').value;
        const confirm = document.getElementById('cp-confirm').value;
        const errEl = document.getElementById('cp-error');
        let err = '';
        if (!checkPassword(u.id, cur)) err = 'Current password is incorrect.';
        else if (passwordProblem(next)) err = passwordProblem(next);
        else if (next !== confirm) err = 'New passwords do not match.';
        else if (next === cur) err = 'New password must be different from your current password.';
        if (err) { errEl.textContent = err; errEl.style.display = ''; return; }
        changePassword(u.id, next);
        modal.classList.remove('open');
        const banner = document.getElementById('password-banner');
        if (banner) banner.remove();
        flashToast('Password updated');
      });
    }
    ['cp-current', 'cp-new', 'cp-confirm'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('cp-error').style.display = 'none';
    document.getElementById('cp-intro').textContent = mustChangePassword(user.id)
      ? 'You are signed in with a password your administrator set. Choose a new password only you know.'
      : 'Enter your current password, then choose a new one.';
    modal.classList.add('open');
    document.getElementById('cp-current').focus();
  }

  function renderPasswordBanner(user) {
    const pageEl = document.querySelector('.page');
    if (!pageEl || !mustChangePassword(user.id)) return;
    if (user.role === 'admin' && passwordStatus(user.id) === 'default') return;
    try { if (sessionStorage.getItem('pulse_pw_banner_dismissed') === 'true') return; } catch (e) {}
    const banner = document.createElement('div');
    banner.className = 'notice-banner'; banner.id = 'password-banner';
    banner.innerHTML = `
      <span>${icon('key')}</span>
      <span class="notice-text">You're using a password your administrator set. Please change it to one only you know.</span>
      <button class="btn btn-primary btn-sm" id="banner-change-pw">Change Password</button>
      <button class="close-x" id="banner-dismiss" title="Remind me later">✕</button>`;
    pageEl.insertBefore(banner, pageEl.firstChild);
    document.getElementById('banner-change-pw').addEventListener('click', openChangePassword);
    document.getElementById('banner-dismiss').addEventListener('click', () => {
      try { sessionStorage.setItem('pulse_pw_banner_dismissed', 'true'); } catch (e) {}
      banner.remove();
    });
  }

  // --- Weeks follow the US (North American) calendar: Sunday through Saturday (GOAL 01 / CAL 01). ---
  // Week 1 is the week that contains January 1, so the last days of December can fall in Week 1 of the next year.
  // Calculated in the browser's local time.
  function weekStart(d) {
    const x = new Date(d || new Date()); x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() - x.getDay());
    return x;
  }
  function weekNumber(d) {
    const s = weekStart(d);
    const sat = new Date(s); sat.setDate(sat.getDate() + 6);
    const week1 = weekStart(new Date(sat.getFullYear(), 0, 1)); // the week holding Jan 1 of the year this week ends in
    return 1 + Math.round((s - week1) / (7 * 86400000));
  }
  function weekLabel(d) {
    const s = weekStart(d), e = new Date(s); e.setDate(e.getDate() + 6);
    const f = x => x.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return 'Week ' + weekNumber(s) + ' · ' + f(s) + ' – ' + f(e);
  }

  // --- Weekly goals and activity targets (GOAL 02 / GOAL 03) ---
  // APV = annualized premium value (the same premium basis as Total AP). An interview = one employee seen (one activity entry).
  // PPI = APV ÷ interviews. Closing ratio = enrolled ÷ interviews. Both come from the trailing 30 days; when an agent has
  // fewer than 5 interviews in that window, the team's averages are used instead (then the company's).
  const GOALS_KEY = 'pulse_weekly_goals_v1';
  function getWeeklyGoal(userId) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(GOALS_KEY)) || {}; } catch (e) {}
    if (userId in saved) return saved[userId];
    return (D.agentGoals[userId] || {}).weeklyAP || 0;
  }
  function setWeeklyGoal(userId, amount) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(GOALS_KEY)) || {}; } catch (e) {}
    saved[userId] = Math.max(0, Math.round(amount) || 0);
    try { localStorage.setItem(GOALS_KEY, JSON.stringify(saved)); } catch (e) {}
  }
  function weekToDateEntries(userId) {
    const s = weekStart();
    const end = new Date(s); end.setDate(end.getDate() + 7);
    return D.activityEntries.filter(e => e.agentId === userId && new Date(e.date + 'T00:00:00') >= s && new Date(e.date + 'T00:00:00') < end);
  }
  // Interviews booked on the agent's calendar for the current Sunday–Saturday week:
  // an enrollment session counts its `interviews` number; a follow-up visit counts as 1. Site visits, meetings etc. don't count.
  function interviewsForEvent(ev) {
    if (ev.type === 'enrollment') return Math.max(0, Number(ev.interviews) || 0);
    if (ev.type === 'followup') return 1;
    return 0;
  }
  function scheduledInterviews(userId) {
    const s = weekStart(), e = new Date(s); e.setDate(e.getDate() + 6);
    const from = isoLocal(s), to = isoLocal(e);
    const evs = calendar.allEvents().filter(ev => ev.userIds && ev.userIds.includes(userId) && ev.date >= from && ev.date <= to && interviewsForEvent(ev) > 0);
    const total = evs.reduce((n, ev) => n + interviewsForEvent(ev), 0);
    const done = evs.filter(ev => ev.status === 'Completed').reduce((n, ev) => n + interviewsForEvent(ev), 0);
    return { total, done, remaining: total - done, events: evs.length };
  }
  function weeklyPlan(userId) {
    const u = D.users.find(x => x.id === userId) || {};
    const goal = getWeeklyGoal(userId);
    const own = computeKPIs(filterEntries({ range: 'month', agentId: userId }));
    let basis = 'Your last 30 days', ppi = own.ppe, closing = own.closingRatio;
    if (own.seen < 5) {
      const team = u.teamId ? computeKPIs(filterEntries({ range: 'month', teamId: u.teamId })) : null;
      if (team && team.seen >= 5) { basis = 'Team average (not enough of your own data yet)'; ppi = team.ppe; closing = team.closingRatio; }
      else { const co = computeKPIs(filterEntries({ range: 'month' })); basis = 'Company average'; ppi = co.ppe; closing = co.closingRatio; }
    }
    const wtd = computeKPIs(weekToDateEntries(userId));
    const valid = ppi > 0;
    const peopleToSee = goal && valid ? Math.ceil(goal / ppi) : null;
    const remainingAP = Math.max(0, goal - wtd.totalAP);
    // Interviews remaining = interviews booked on the agent's calendar this week that aren't marked completed yet.
    const scheduled = scheduledInterviews(userId);
    const remainingInterviews = scheduled.remaining;
    const projectedEnrollments = remainingInterviews != null ? Math.round(remainingInterviews * closing) : null;
    // Projected premium closure = projected enrollments × PPI (as specified by the business).
    const projectedPremium = valid ? projectedEnrollments * ppi : null;
    return {
      goal, wtd, ppi: valid ? ppi : null, closing, basis, peopleToSee, remainingAP, remainingInterviews, scheduled,
      projectedEnrollments, projectedPremium,
      week: weekNumber(), weekLabel: weekLabel(),
    };
  }

  // --- National holidays (CAL 03) ---
  // US federal holidays are calculated locally so the calendar always has them; when online, the list is refreshed
  // from the public Nager.Date holiday API (read-only, one-way). Nothing about the user is sent.
  const HOLIDAY_KEY = 'pulse_holidays_v1';
  function nthWeekday(y, m, wd, n) { const d = new Date(y, m, 1); d.setDate(1 + ((wd - d.getDay() + 7) % 7) + (n - 1) * 7); return d; }
  function lastWeekday(y, m, wd) { const d = new Date(y, m + 1, 0); d.setDate(d.getDate() - ((d.getDay() - wd + 7) % 7)); return d; }
  function computedHolidays(y) {
    return [
      [new Date(y, 0, 1), "New Year's Day"], [nthWeekday(y, 0, 1, 3), 'Martin Luther King, Jr. Day'], [nthWeekday(y, 1, 1, 3), "Washington's Birthday"],
      [lastWeekday(y, 4, 1), 'Memorial Day'], [new Date(y, 5, 19), 'Juneteenth'], [new Date(y, 6, 4), 'Independence Day'],
      [nthWeekday(y, 8, 1, 1), 'Labor Day'], [nthWeekday(y, 9, 1, 2), 'Columbus Day'], [new Date(y, 10, 11), 'Veterans Day'],
      [nthWeekday(y, 10, 4, 4), 'Thanksgiving Day'], [new Date(y, 11, 25), 'Christmas Day'],
    ].map(([d, name]) => ({ date: isoLocal(d), name }));
  }
  function holidayList() {
    const y = new Date().getFullYear();
    let cached = {};
    try { cached = JSON.parse(localStorage.getItem(HOLIDAY_KEY)) || {}; } catch (e) {}
    return [y - 1, y, y + 1].flatMap(yr => cached[yr] || computedHolidays(yr));
  }
  function holidayEvents() {
    return holidayList().map(h => ({
      id: 'hol_' + h.date, type: 'holiday', title: h.name, date: h.date, allDay: true, teamId: null, userIds: [], notes: 'US national holiday', createdBy: null,
    }));
  }
  function loadLiveHolidays() {
    if (!global.fetch) return Promise.resolve(false);
    const y = new Date().getFullYear();
    let cached = {};
    try { cached = JSON.parse(localStorage.getItem(HOLIDAY_KEY)) || {}; } catch (e) {}
    const need = [y, y + 1].filter(yr => !cached[yr]);
    if (!need.length) return Promise.resolve(false);
    return Promise.all(need.map(yr => fetch('https://date.nager.at/api/v3/PublicHolidays/' + yr + '/US')
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(list => { cached[yr] = list.filter(h => h.global !== false).map(h => ({ date: h.date, name: h.name })); })))
      .then(() => { try { localStorage.setItem(HOLIDAY_KEY, JSON.stringify(cached)); } catch (e) {} return true; })
      .catch(() => false);
  }

  // --- Calendar events (mock: user changes are kept in this browser's localStorage so every page sees them) ---
  const CAL_KEY = 'pulse_calendar_v1';
  const SEEN_KEY = 'pulse_seen_assignments';
  function calStore() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(CAL_KEY)); } catch (e) {}
    return (s && s.added) ? s : { added: [], edited: {}, deleted: [] };
  }
  function calPersist(s) { try { localStorage.setItem(CAL_KEY, JSON.stringify(s)); } catch (e) {} }
  const calendar = {
    allEvents() {
      const s = calStore();
      const base = D.calendarEvents.filter(e => !s.deleted.includes(e.id)).map(e => s.edited[e.id] || e);
      return base.concat(s.added.filter(e => !s.deleted.includes(e.id))).concat(holidayEvents());
    },
    WORK_TYPES: ['enrollment', 'followup', 'sitevisit'],
    // NOT 01: "scheduled work" = an enrollment, follow-up or site visit for the agent in the given Sunday–Saturday week.
    // Holidays, meetings, training and time off don't count.
    unscheduledAgents(teamId, refDate) {
      const s = weekStart(refDate), e = new Date(s); e.setDate(e.getDate() + 6);
      const from = isoLocal(s), to = isoLocal(e);
      const work = calendar.allEvents().filter(ev => calendar.WORK_TYPES.includes(ev.type) && ev.date <= to && (ev.endDate || ev.date) >= from);
      return D.users.filter(u => (u.role === 'agent' || u.role === 'team_leader') && u.status === 'active' && (!teamId || u.teamId === teamId))
        .filter(u => !work.some(ev => ev.userIds.includes(u.id)))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    // Events a person sees on their own calendar: theirs, plus team-wide and company-wide ones.
    forUser(u) {
      return calendar.allEvents().filter(ev => ev.teamId === null || ev.userIds.includes(u.id) || (ev.teamId === u.teamId && !ev.userIds.length));
    },
    forTeam(teamId) {
      return calendar.allEvents().filter(ev => ev.teamId === null || ev.teamId === teamId);
    },
    saveEvent(ev) {
      const s = calStore();
      const i = s.added.findIndex(e => e.id === ev.id);
      if (i >= 0) s.added[i] = ev;
      else if (D.calendarEvents.some(e => e.id === ev.id)) s.edited[ev.id] = ev;
      else s.added.push(ev);
      calPersist(s);
    },
    deleteEvent(id) { const s = calStore(); s.deleted.push(id); calPersist(s); },
    // Open work someone else assigned to this user, from today on (plus anything overdue).
    assignedWork(userId) {
      return calendar.allEvents().filter(e => e.assignedBy && e.assignedBy !== userId && e.userIds.includes(userId) && e.status === 'Assigned')
        .sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
    },
    seenIds(userId) {
      let s = {};
      try { s = JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch (e) {}
      return s[userId] || [];
    },
    // Assignments made in the last 7 days, still upcoming, that this user hasn't acknowledged yet.
    newAssignments(userId) {
      const seen = calendar.seenIds(userId);
      const todayStr = isoLocal(new Date());
      const cutoff = Date.now() - 7 * 86400000;
      return calendar.assignedWork(userId).filter(e =>
        !seen.includes(e.id) && (e.endDate || e.date) >= todayStr && e.assignedAt && new Date(e.assignedAt).getTime() >= cutoff);
    },
    acknowledge(userId, ids) {
      let s = {};
      try { s = JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch (e) {}
      s[userId] = Array.from(new Set((s[userId] || []).concat(ids)));
      try { localStorage.setItem(SEEN_KEY, JSON.stringify(s)); } catch (e) {}
      refreshCalendarBadge();
    },
  };
  function isoLocal(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function fmtTime(t) {
    if (!t) return '';
    let [h, m] = t.split(':').map(Number);
    const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
    return h + (m ? ':' + String(m).padStart(2, '0') : '') + ' ' + ap;
  }
  // --- Push reminders (NOT 01). Uses the browser's Notification API; the user turns them on from the top bar. ---
  const notify = {
    supported: () => 'Notification' in global,
    permission: () => ('Notification' in global) ? Notification.permission : 'unsupported',
    enable() { return notify.supported() ? Notification.requestPermission() : Promise.resolve('unsupported'); },
    // Sends once per tag per browser session.
    send(tag, title, body, url) {
      if (notify.permission() !== 'granted') return false;
      let sent = [];
      try { sent = JSON.parse(sessionStorage.getItem('pulse_notified') || '[]'); } catch (e) {}
      if (sent.includes(tag)) return false;
      try {
        const n = new Notification(title, { body, tag });
        if (url) n.onclick = () => { global.focus(); global.location.href = url; };
      } catch (e) { return false; }
      sent.push(tag);
      try { sessionStorage.setItem('pulse_notified', JSON.stringify(sent)); } catch (e) {}
      return true;
    },
  };
  // Reminders checked on each page load: new assignments and work starting within 24 hours (agents and team leaders),
  // and agents with no scheduled work this week (admins: everyone; team leaders: their team).
  function runReminders(user) {
    if (notify.permission() !== 'granted') return;
    if (user.role !== 'admin') {
      calendar.newAssignments(user.id).forEach(ev => notify.send('new_' + ev.id, 'New work assigned', ev.title + ' — ' + ev.date + (ev.start ? ' at ' + fmtTime(ev.start) : ''), 'team-calendar.html?ev=' + ev.id));
      const now = Date.now();
      calendar.assignedWork(user.id).forEach(ev => {
        const at = new Date(ev.date + 'T' + (ev.start || '08:00') + ':00').getTime();
        if (at > now && at - now < 86400000) notify.send('soon_' + ev.id, 'Coming up: ' + ev.title, ev.date + (ev.start ? ' at ' + fmtTime(ev.start) : ''), 'team-calendar.html?ev=' + ev.id);
      });
    }
    if (user.role === 'admin' || user.role === 'team_leader') {
      const idle = calendar.unscheduledAgents(user.role === 'admin' ? null : user.teamId);
      if (idle.length) notify.send('idle_' + isoLocal(new Date()), idle.length + ' agent' + (idle.length === 1 ? ' has' : 's have') + ' no work scheduled this week',
        idle.slice(0, 4).map(u => u.name).join(', ') + (idle.length > 4 ? ' and ' + (idle.length - 4) + ' more' : ''), 'management-dashboard.html');
    }
  }

  // --- Week-at-a-glance calendar for the dashboards (CAL 01): one Sunday–Saturday week. ---
  // opts: { events: () => [...], title, assign: bool, emptyText }
  function mountWeekCalendar(el, opts) {
    let offset = 0;
    const color = { enrollment: 'var(--wk-enrollment)', followup: 'var(--wk-followup)', sitevisit: 'var(--wk-sitevisit)', meeting: 'var(--wk-meeting)', training: 'var(--wk-training)', timeoff: 'var(--wk-timeoff)', holiday: 'var(--wk-holiday)', other: 'var(--wk-other)' };
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    function draw() {
      const ref = new Date(); ref.setDate(ref.getDate() + offset * 7);
      const s = weekStart(ref);
      const todayStr = isoLocal(new Date());
      const events = opts.events();
      let cols = '';
      for (let i = 0; i < 7; i++) {
        const d = new Date(s); d.setDate(d.getDate() + i);
        const k = isoLocal(d);
        const evs = events.filter(ev => ev.date <= k && k <= (ev.endDate || ev.date))
          .sort((a, b) => (a.allDay === b.allDay ? 0 : a.allDay ? -1 : 1) || (a.start || '').localeCompare(b.start || ''));
        const shown = evs.slice(0, 4);
        cols += `<div class="wk-col ${k === todayStr ? 'today' : ''}">
          <div class="wk-head"><span>${d.toLocaleDateString('en-US', { weekday: 'short' })}</span><strong>${d.getDate()}</strong></div>
          <div class="wk-body">${shown.map(ev => `<a class="wk-ev ${ev.status === 'Completed' ? 'done' : ''}" href="team-calendar.html?ev=${encodeURIComponent(ev.id)}" style="--c:${color[ev.type] || color.other}" title="${esc(ev.title)}">
              <span class="t">${ev.allDay ? (ev.type === 'holiday' ? 'Holiday' : 'All day') : fmtTime(ev.start)}</span>${esc(ev.title)}</a>`).join('')}
            ${evs.length > shown.length ? `<a class="wk-more" href="team-calendar.html">+${evs.length - shown.length} more</a>` : ''}
          </div>
        </div>`;
      }
      el.innerHTML = `
        <div class="card-header wk-header">
          <div class="wk-title"><h3>${esc(opts.title || 'This Week')}</h3><span class="count">${weekLabel(s)}</span></div>
          <div class="wk-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-wk="-1" aria-label="Previous week">‹</button>
            <button type="button" class="btn btn-secondary btn-sm" data-wk="0">This week</button>
            <button type="button" class="btn btn-secondary btn-sm" data-wk="1" aria-label="Next week">›</button>
            ${opts.assign ? '<a class="btn btn-primary btn-sm" href="team-calendar.html?assign=1">+ Assign Work</a>' : ''}
            <a class="btn btn-ghost btn-sm" href="team-calendar.html">Full calendar →</a>
          </div>
        </div>
        <div class="wk-grid">${cols}</div>`;
      el.querySelectorAll('[data-wk]').forEach(b => b.addEventListener('click', () => {
        const v = Number(b.dataset.wk); offset = v === 0 ? 0 : offset + v; draw();
      }));
    }
    draw();
    return { redraw: draw };
  }
  function mapsUrl(address) { return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address); }

  // Unread-assignment count on the calendar link in the sidebar.
  function refreshCalendarBadge() {
    const link = document.querySelector('#pulse-nav a.sidebar-link[href="team-calendar.html"]');
    if (!link) return;
    const user = getCurrentUser();
    const n = user.role === 'admin' ? 0 : calendar.newAssignments(user.id).length;
    let badge = link.querySelector('.nav-badge');
    if (!n) { if (badge) badge.remove(); return; }
    if (!badge) { badge = document.createElement('span'); badge.className = 'nav-badge'; link.appendChild(badge); }
    badge.textContent = n;
    badge.title = n + ' new work assignment' + (n > 1 ? 's' : '');
  }

  global.Pulse = {
    calendar, fmtTime, isoLocal, refreshCalendarBadge,
    saveOrg, saveLocationEdit, saveRegions, regionUsage, renameRegion, regionOptions, loadConfig, saveConfig, getConfig, interviewsForEvent, prospects, weekStart, weekNumber, weekLabel, getWeeklyGoal, setWeeklyGoal, weeklyPlan,
    loadLiveHolidays, notify, runReminders, mountWeekCalendar, mapsUrl,
    data: D,
    getCurrentUser, setCurrentUser, DEMO_USERS,
    fmtCurrency, fmtPercent, fmtNumber, fmtDate, daysUntil,
    filterEntries, computeKPIs, rangeStart, initials, renderNav,
    uid, parseCSV, downloadCSV, mountRangeControl,
    locationProgress, hasTarget, targetMet, renderTargetCell,
    isAssignedTo, assignmentRole, clearAssignment, renderAgentsCell,
    getDefaultPassword, setDefaultPassword, passwordStatus, mustChangePassword, setUserPassword, resetPassword, passwordProblem, openChangePassword,
    checkPassword, findUserByEmail, homeFor, getTheme, setTheme, BRAND_MARK,
  };
})(window);
