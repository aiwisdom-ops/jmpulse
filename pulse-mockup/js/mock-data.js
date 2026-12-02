/* PULSE mock data generator — deterministic (seeded) so all pages see identical data. */
(function (global) {
  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rand = mulberry32(20260915);
  function pick(arr) { return arr[Math.floor(rand() * arr.length)]; }
  function pickWeighted(pairs) {
    const total = pairs.reduce((s, p) => s + p[1], 0);
    let r = rand() * total;
    for (const [val, w] of pairs) { if (r < w) return val; r -= w; }
    return pairs[0][0];
  }
  function randInt(min, max) { return Math.floor(rand() * (max - min + 1)) + min; }
  function randFloat(min, max, dp) { const v = rand() * (max - min) + min; const m = Math.pow(10, dp || 2); return Math.round(v * m) / m; }
  function daysAgo(n) { const d = new Date(); d.setHours(9, 0, 0, 0); d.setDate(d.getDate() - n); return d; }
  function addDays(date, n) { const d = new Date(date); d.setDate(d.getDate() + n); return d; }
  function iso(d) { return d.toISOString().slice(0, 10); }

  // ADM 01: regions are the Florida counties JM Benefits operates in. Admins manage them on Management → Regions.
  // `regions` holds { id, code, name }; REGIONS is the list of names that records (teams, accounts, locations) refer to.
  const regions = [
    { id: 'r1', code: 'BRO', name: 'Broward' },
    { id: 'r2', code: 'MIA', name: 'Miami-Dade' },
    { id: 'r3', code: 'ORA', name: 'Orange' },
    { id: 'r4', code: 'PBC', name: 'Palm Beach' },
  ];
  const REGIONS = regions.map(r => r.name);
  const TEAM_NAMES = ['Coastal', 'Metro', 'Valley', 'Summit', 'Lakeside', 'Harbor', 'Prairie', 'Ridge'];
  const FIRST_NAMES = ['Sarah','David','Maria','James','Ashley','Michael','Jessica','Robert','Emily','Christopher','Amanda','Daniel','Nicole','Matthew','Lauren','Andrew','Megan','Joshua','Rachel','Brandon','Kayla','Justin','Samantha','Tyler','Brittany','Ryan','Alyssa','Jordan','Victoria','Kevin','Hannah','Eric'];
  const LAST_NAMES = ['Martinez','Chen','Johnson','Williams','Brown','Garcia','Davis','Rodriguez','Wilson','Anderson','Thomas','Taylor','Moore','Jackson','Martin','Lee','Perez','Thompson','White','Harris','Sanchez','Clark','Lewis','Young','Walker','Hall','Allen','King','Wright','Scott'];
  // ADM 03: an account is the employer or organization; locations are the schools / worksites under it.
  // pdaFormat (ACT 04) decides which Payroll Deduction Authorization layout Log Activity uses.
  const ACCOUNT_SEED = [
    { name: 'Broward County Public Schools', type: 'School District', region: 'Broward', pdaFormat: 'BCSB', city: 'Fort Lauderdale',
      locations: ['Miramar High School', 'Cypress Bay High School', 'Coral Springs Middle School', 'Fort Lauderdale High School', 'Plantation Elementary', 'Hollywood Hills High School'] },
    { name: 'United Teachers of Dade (UTD)', type: 'Union', region: 'Miami-Dade', pdaFormat: 'Sunshine United', city: 'Miami',
      locations: ['North Miami Elementary', 'Brentwood Elementary', 'Thomas Jefferson K-8 Center', 'Ronald W. Reagan/Doral Senior High', 'Linda Lentin K-8 Center'] },
    { name: 'Dade Association of School Administrators (DASA)', type: 'Union', region: 'Miami-Dade', pdaFormat: 'Sunshine United', city: 'Miami',
      locations: ['Crestview Elementary', 'Golden Glades Elementary', 'Highland Oaks Middle School'] },
    { name: 'Orange County Public Schools', type: 'School District', region: 'Orange', pdaFormat: 'CTA / Orange County', city: 'Orlando',
      locations: ['Winter Park High School', 'Edgewater High School', 'Lake Nona Middle School', 'Dr. Phillips Elementary'] },
    { name: 'Orange County Classroom Teachers Association (CTA)', type: 'Union', region: 'Orange', pdaFormat: 'CTA / Orange County', city: 'Orlando',
      locations: ['Apopka High School', 'Timber Creek High School'] },
    { name: 'Palm Beach County School District', type: 'School District', region: 'Palm Beach', pdaFormat: 'Generic', city: 'West Palm Beach',
      locations: ['Boca Raton Community High School', 'Jupiter High School', 'Wellington Elementary'] },
    { name: 'Coastal Logistics Co.', type: 'Business', region: 'Broward', pdaFormat: 'Generic', city: 'Pompano Beach', locations: ['Pompano Distribution Center', 'Port Everglades Terminal'] },
    { name: 'Sunshine Health Partners', type: 'Business', region: 'Miami-Dade', pdaFormat: 'Generic', city: 'Doral', locations: ['Doral Clinic'] },
    { name: 'BlueLine Trucking', type: 'Business', region: 'Miami-Dade', pdaFormat: 'Generic', city: 'Hialeah', locations: ['Hialeah Yard'] },
    { name: 'Lakeside Hospitality Group', type: 'Business', region: 'Orange', pdaFormat: 'Generic', city: 'Kissimmee', locations: ['Lake Buena Vista Resort', 'International Drive Hotel'] },
    { name: 'Apex Manufacturing', type: 'Business', region: 'Palm Beach', pdaFormat: 'Generic', city: 'Riviera Beach', locations: ['Riviera Beach Plant'] },
    { name: 'Evergreen Senior Care', type: 'Business', region: 'Palm Beach', pdaFormat: 'Generic', city: 'Delray Beach', locations: ['Delray Beach Campus'] },
    { name: 'Broward Sheriff\'s Office', type: 'Other', region: 'Broward', pdaFormat: 'Generic', city: 'Fort Lauderdale', locations: ['Central District'] },
    { name: 'City of Orlando', type: 'Other', region: 'Orange', pdaFormat: 'Generic', city: 'Orlando', locations: ['City Hall'] },
  ];
  const STREETS = ['Main St', 'University Dr', 'Pine Island Rd', 'Flagler Dr', 'Colonial Dr', 'Biscayne Blvd', 'Military Trl', 'Sample Rd', 'Orange Ave', 'Okeechobee Blvd'];
  const LOCATION_STATUSES = ['Not Started', 'Scheduled', 'Contacted', 'Follow Up', 'No Vendor'];
  const CARRIERS = [['Aflac', 4], ['Chubb', 2], ['Colonial', 3], ['Other', 1]];
  // ACT 01: 20 Pay (school-year payroll) added alongside the existing options.
  const FREQUENCIES = { 'Weekly': 52, 'Bi-Weekly': 26, 'Semi-Monthly': 24, 'Monthly': 12, '20 Pay': 20 };
  const FREQ_KEYS = ['Weekly', 'Bi-Weekly', 'Semi-Monthly', 'Monthly'];
  // ACT 04: PDA formats, and which of them allow 20 Pay (pending confirmation from JM Benefits).
  const PDA_FORMATS = {
    'BCSB': { label: 'BCSB', allows20Pay: true, defaultFrequency: '20 Pay' },
    'Sunshine United': { label: 'Sunshine United', allows20Pay: true, defaultFrequency: '20 Pay' },
    'CTA / Orange County': { label: 'CTA / Orange County', allows20Pay: true, defaultFrequency: '20 Pay' },
    'Generic': { label: 'Generic', allows20Pay: true, defaultFrequency: 'Bi-Weekly' },
  };

  // Teams & Regions
  const teams = TEAM_NAMES.map((n, i) => ({ id: 't' + (i + 1), name: n + ' Team', region: REGIONS[i % REGIONS.length] }));

  // Users: 1 admin, per team 1 team_leader + 3 agents
  const users = [];
  let nameIdx = 0;
  function nextName() {
    const full = FIRST_NAMES[nameIdx % FIRST_NAMES.length] + ' ' + LAST_NAMES[(nameIdx * 7) % LAST_NAMES.length];
    nameIdx++;
    return full;
  }
  users.push({ id: 'u_admin', name: 'Jojo Vathielil', email: 'jvathielil@jmbenefits.com', role: 'admin', teamId: null, region: null, status: 'active' });
  teams.forEach(team => {
    const leaderName = nextName();
    const leaderId = 'u_' + leaderName.replace(/\s+/g, '').toLowerCase();
    users.push({ id: leaderId, name: leaderName, email: leaderName.toLowerCase().replace(/\s+/g, '.') + '@jmbenefits.com', role: 'team_leader', teamId: team.id, region: team.region, status: 'active' });
    for (let i = 0; i < 3; i++) {
      const n = nextName();
      const id = 'u_' + n.replace(/\s+/g, '').toLowerCase() + '_' + team.id;
      users.push({ id, name: n, email: n.toLowerCase().replace(/\s+/g, '.') + '@jmbenefits.com', role: 'agent', teamId: team.id, region: team.region, status: 'active' });
    }
  });
  const agentsAndLeaders = users.filter(u => u.role === 'agent' || u.role === 'team_leader');

  // Accounts and their locations
  const accounts = [];
  const locations = [];
  let accId = 1, locId = 1;
  ACCOUNT_SEED.forEach(seed => {
    const acc = { id: 'a' + accId++, name: seed.name, type: seed.type, region: seed.region, pdaFormat: seed.pdaFormat, status: 'active' };
    accounts.push(acc);
    seed.locations.forEach(name => {
      const contact = nextName();
      locations.push({
        id: 'l' + locId++,
        name,
        accountId: acc.id,
        region: acc.region,
        status: 'active',
        address: randInt(100, 9800) + ' ' + pick(STREETS) + ', ' + seed.city + ', FL',
        contactName: contact,
        contactPhone: '(' + pick(['954', '305', '407', '561']) + ') 555-' + String(randInt(1000, 9999)),
        locationStatus: 'Not Started', // LOC 01
        locationNotes: '',
        assignedAgentId: null, // primary agent
        secondaryAgentId: null, // optional second agent who also works the location
        assignmentStart: null,
        assignmentEnd: null,
        targetAP: null,
        targetEnrollments: null,
      });
    });
  });

  // Assign locations to agents (region-matched), 3-week windows, some already assigned, some expiring soon, some unassigned.
  // About 40% of assigned locations also get a secondary agent from the same region.
  const regionAgents = {};
  REGIONS.forEach(r => regionAgents[r] = agentsAndLeaders.filter(u => u.region === r));
  locations.forEach(loc => {
    const pool = regionAgents[loc.region] && regionAgents[loc.region].length ? regionAgents[loc.region] : agentsAndLeaders;
    if (rand() < 0.82) { // 82% of locations currently assigned
      const agent = pick(pool);
      const startOffset = randInt(-18, 15); // window may have started up to 18 days ago, or start up to 15 days future
      const start = daysAgo(-startOffset);
      const end = addDays(start, 21);
      loc.assignedAgentId = agent.id;
      loc.assignmentStart = iso(start);
      loc.assignmentEnd = iso(end);
      const others = pool.filter(u => u.id !== agent.id);
      if (others.length && rand() < 0.4) loc.secondaryAgentId = pick(others).id;
      loc.locationStatus = pick(['Scheduled', 'Contacted', 'Follow Up', 'Not Started', 'Scheduled', 'No Vendor']);
    }
  });

  // Activity entries: generate per agent based on their currently-assigned locations, spread over last 90 days
  const activityEntries = [];
  const referrals = [];
  const followUps = [];
  let entryId = 1, refId = 1, fuId = 1;

  agentsAndLeaders.forEach(agent => {
    const assignedLocs = locations.filter(l => l.assignedAgentId === agent.id || l.secondaryAgentId === agent.id);
    if (!assignedLocs.length) return;
    const numEntries = randInt(28, 60);
    for (let i = 0; i < numEntries; i++) {
      const loc = pick(assignedLocs);
      const acc = accounts.find(a => a.id === loc.accountId);
      const dayOffset = randInt(0, 90);
      const date = daysAgo(dayOffset);
      const status = pickWeighted([['Enrolled', 55], ['Waived', 25], ['Follow-Up', 20]]);
      const frequency = PDA_FORMATS[acc.pdaFormat].defaultFrequency === '20 Pay' && rand() < 0.7 ? '20 Pay' : pick(FREQ_KEYS);
      const deductionAmount = randFloat(6, 65, 2);
      const totalAP = status === 'Enrolled' ? Math.round(deductionAmount * FREQUENCIES[frequency] * 100) / 100 : 0;
      const hasReferral = rand() < 0.22;
      const numReferrals = hasReferral ? randInt(1, 2) : 0;
      const entry = {
        id: 'e' + entryId++,
        date: iso(date),
        agentId: agent.id,
        accountId: acc.id,
        accountName: acc.name,
        locationId: loc.id,
        locationName: loc.name,
        accountKind: rand() < 0.3 ? 'New' : 'Existing',
        mode: rand() < 0.75 ? 'In-Person' : 'Virtual',
        employeeName: nextName(),
        status,
        deductionFrequency: frequency,
        deductionAmount,
        carrier: pickWeighted(CARRIERS),
        totalAP,
        referral: hasReferral,
        numReferrals,
        notes: rand() < 0.15 ? pick(['Interested in dental add-on next visit.', 'Spouse also wants a quote.', 'Requested Spanish-language materials.', 'Will confirm after payroll review.', 'Manager asked for group meeting next cycle.']) : '',
      };
      activityEntries.push(entry);

      if (hasReferral) {
        for (let r = 0; r < numReferrals; r++) {
          referrals.push({
            id: 'r' + refId++,
            entryId: entry.id,
            agentId: agent.id,
            type: rand() < 0.5 ? 'Individual' : 'Group',
            name: rand() < 0.5 ? nextName() : pick(['Seminole Hard Rock', 'Publix Supermarkets', 'AutoNation', 'Baptist Health', 'Florida Blue']) + ' Dept.',
            contact: randInt(200, 989) + '-555-' + String(randInt(1000, 9999)),
            date: entry.date,
            status: pickWeighted([['New', 3], ['Contacted', 2], ['Converted', 1]]),
          });
        }
      }
      if (status === 'Follow-Up') {
        followUps.push({
          id: 'fu' + fuId++,
          entryId: entry.id,
          agentId: agent.id,
          employeeName: entry.employeeName,
          locationId: loc.id,
          locationName: loc.name,
          accountName: acc.name,
          date: entry.date,
          status: rand() < 0.55 ? 'Open' : 'Resolved',
          notes: entry.notes,
        });
      }
    }
  });

  // Goals
  const goals = { companyPPI: 800, companyAP: 0 };
  goals.companyAP = Math.round(activityEntries.reduce((s, e) => s + e.totalAP, 0) * 1.35 / 1000) * 1000;
  const agentGoals = {};
  // weeklyAP is the agent's weekly APV goal (GOAL 02); some agents have none set yet.
  agentsAndLeaders.forEach(a => { agentGoals[a.id] = { ap: randInt(10, 22) * 1000, employeesClosed: randInt(18, 40), weeklyAP: randInt(3, 12) * 1000 }; });

  // Location targets: most assigned locations get an AP + enrollment target sized around what the agent is producing there,
  // so the demo shows a mix of met, on-track and behind. Some are left without a target.
  locations.forEach(loc => {
    if (!loc.assignedAgentId || rand() < 0.2) return;
    const enrolled = activityEntries.filter(e => e.locationId === loc.id && (e.agentId === loc.assignedAgentId || e.agentId === loc.secondaryAgentId) && e.status === 'Enrolled');
    const ap = enrolled.reduce((s, e) => s + e.totalAP, 0);
    const factor = randFloat(0.7, 1.8, 2);
    loc.targetAP = Math.max(2000, Math.round(ap * factor / 500) * 500);
    loc.targetEnrollments = Math.max(5, Math.round(enrolled.length * factor));
  });

  // Team calendar events, from about 30 days ago to 60 days ahead. Uses its own seed so the data above stays the same.
  // Event shape: { id, type, title, date, endDate?, allDay, start?, end?, teamId (null = company-wide),
  //   userIds ([] = whole team), locationId?, notes, createdBy, assignedBy?, status? ('Assigned' | 'Completed') }
  const crand = mulberry32(777001);
  const cpick = arr => arr[Math.floor(crand() * arr.length)];
  const cint = (min, max) => Math.floor(crand() * (max - min + 1)) + min;
  function localISO(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function dayFromToday(n) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; }
  function isWeekday(d) { return d.getDay() !== 0 && d.getDay() !== 6; }
  const SLOTS = [['08:00', '10:00'], ['09:00', '11:00'], ['10:30', '12:30'], ['13:00', '15:00'], ['14:00', '16:00']];
  const calendarEvents = [];
  let evId = 1;
  const admin = users.find(u => u.role === 'admin');
  const todayMid = dayFromToday(0);

  // Enrollment sessions at assigned locations, inside each assignment window. Admin assigned them.
  locations.forEach(loc => {
    if (!loc.assignedAgentId) return;
    const start = new Date(loc.assignmentStart + 'T00:00:00');
    const n = cint(2, 3);
    const team = users.find(u => u.id === loc.assignedAgentId).teamId;
    for (let i = 0; i < n; i++) {
      const d = new Date(start); d.setDate(d.getDate() + cint(0, 20));
      if (!isWeekday(d)) d.setDate(d.getDate() + (d.getDay() === 6 ? 2 : 1));
      const slot = cpick(SLOTS);
      calendarEvents.push({
        id: 'ev' + evId++, type: 'enrollment', title: 'Enrollment session — ' + loc.name, date: localISO(d), allDay: false,
        start: slot[0], end: slot[1], teamId: team, userIds: [loc.assignedAgentId].concat(loc.secondaryAgentId ? [loc.secondaryAgentId] : []),
        locationId: loc.id, notes: '', createdBy: admin.id, assignedBy: admin.id,
        interviews: 4 + ((evId * 3) % 7), // interviews booked for the session (4–10); derived, so the seeded sequence is unchanged
        assignedAt: new Date(start.getTime() - 10 * 86400000).toISOString(),
        status: d < todayMid ? (crand() < 0.15 ? 'Assigned' : 'Completed') : 'Assigned',
      });
    }
  });

  // Weekly site visits: most agents have at least one visit at one of their region's locations in most weeks.
  agentsAndLeaders.forEach(u => {
    const pool = locations.filter(l => l.assignedAgentId === u.id || l.secondaryAgentId === u.id);
    const regionPool = pool.length ? pool : locations.filter(l => l.region === u.region);
    if (!regionPool.length) return;
    const monday = dayFromToday(0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    for (let w = -4; w <= 8; w++) {
      if (crand() < 0.25) continue;
      const d = new Date(monday); d.setDate(d.getDate() + w * 7 + cint(0, 4));
      const loc = cpick(regionPool);
      const slot = cpick(SLOTS);
      calendarEvents.push({
        id: 'ev' + evId++, type: 'sitevisit', title: 'Site visit — ' + loc.name, date: localISO(d), allDay: false,
        start: slot[0], end: slot[1], teamId: u.teamId, userIds: [u.id], locationId: loc.id, notes: '', createdBy: admin.id, assignedBy: admin.id,
        assignedAt: new Date(todayMid.getTime() - 20 * 86400000).toISOString(),
        status: d < todayMid ? (crand() < 0.15 ? 'Assigned' : 'Completed') : 'Assigned',
      });
    }
  });

  // Each field user's next one or two upcoming enrollment sessions were assigned yesterday, so the demo has fresh alerts.
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  agentsAndLeaders.forEach(u => {
    calendarEvents.filter(e => e.userIds[0] === u.id && e.date >= localISO(todayMid))
      .sort((a, b) => a.date.localeCompare(b.date)).slice(0, cint(1, 2))
      .forEach(e => { e.assignedAt = yesterday; });
  });

  // Follow-up visits for open follow-ups from the last 30 days.
  followUps.filter(f => f.status === 'Open').forEach(f => {
    const d = new Date(f.date + 'T00:00:00'); d.setDate(d.getDate() + cint(3, 10));
    if ((d - todayMid) / 86400000 < -30 || !isWeekday(d)) return;
    const h = cint(9, 15);
    const agent = users.find(u => u.id === f.agentId);
    calendarEvents.push({
      id: 'ev' + evId++, type: 'followup', title: 'Follow-up: ' + f.employeeName, date: localISO(d), allDay: false,
      start: String(h).padStart(2, '0') + ':00', end: String(h).padStart(2, '0') + ':30', teamId: agent.teamId, userIds: [agent.id],
      locationId: f.locationId, notes: f.notes || '', createdBy: agent.id,
      status: d < todayMid ? (crand() < 0.15 ? 'Assigned' : 'Completed') : 'Assigned',
    });
  });

  // Weekly team huddles. Each team meets on its own weekday.
  teams.forEach((t, i) => {
    const weekday = (i % 5) + 1;
    const leader = users.find(u => u.teamId === t.id && u.role === 'team_leader');
    for (let off = -30; off <= 60; off++) {
      const d = dayFromToday(off);
      if (d.getDay() !== weekday) continue;
      calendarEvents.push({
        id: 'ev' + evId++, type: 'meeting', title: t.name + ' huddle', date: localISO(d), allDay: false,
        start: '08:30', end: '09:00', teamId: t.id, userIds: [], notes: 'Weekly pipeline review and location priorities.',
        createdBy: leader ? leader.id : admin.id,
      });
    }
  });

  // Company-wide trainings.
  [['Aflac product update', -12], ['Colonial accident & critical illness training', 9], ['Open enrollment season kickoff', 23], ['Chubb carrier certification', 44]].forEach(([title, off]) => {
    const d = dayFromToday(off);
    if (!isWeekday(d)) d.setDate(d.getDate() + (d.getDay() === 6 ? 2 : 1));
    calendarEvents.push({
      id: 'ev' + evId++, type: 'training', title, date: localISO(d), allDay: false, start: '13:00', end: '15:00',
      teamId: null, userIds: [], notes: 'Virtual. A link will be shared before the session.', createdBy: admin.id,
    });
  });

  // Time off blocks.
  for (let i = 0; i < 10; i++) {
    const u = cpick(agentsAndLeaders);
    const s = dayFromToday(cint(-25, 55));
    const e = new Date(s); e.setDate(e.getDate() + cint(0, 4));
    calendarEvents.push({
      id: 'ev' + evId++, type: 'timeoff', title: 'Out of office — ' + u.name, date: localISO(s), endDate: localISO(e), allDay: true,
      teamId: u.teamId, userIds: [u.id], notes: '', createdBy: u.id,
    });
  }

  // Group prospects (GRP 01): a few seeded so the list isn't empty in the demo.
  const PROSPECT_STATUSES = ['Appointment Set', 'Enrollment Scheduled', 'Enrollment Completed', 'Appointment Follow-up', 'Contacted'];
  const prospects = [
    ['Gulfstream Marine Services', 85, 'Dania Beach, FL'], ['Tropical Smoothie Franchise Group', 42, 'Coral Springs, FL'],
    ['Everglades Landscaping', 27, 'Homestead, FL'], ['Orlando Dental Partners', 33, 'Winter Park, FL'], ['Palm Coast Roofing', 61, 'Boynton Beach, FL'],
  ].map(([business, employees, where], i) => {
    const owner = agentsAndLeaders[(i * 5) % agentsAndLeaders.length];
    const poc = nextName();
    return {
      id: 'p' + (i + 1), business, employees, contactName: poc, contactTitle: pick(['HR Manager', 'Owner', 'Office Manager', 'CFO']),
      phone: '(' + pick(['954', '305', '407', '561']) + ') 555-' + String(randInt(1000, 9999)),
      email: poc.toLowerCase().replace(/\s+/g, '.') + '@example.com', notes: '', location: randInt(100, 9000) + ' ' + pick(STREETS) + ', ' + where,
      paymentMethod: pick(['Payroll', 'Direct Bank Draft']), status: pick(PROSPECT_STATUSES), agentId: owner.id, updatedAt: iso(daysAgo(randInt(0, 20))),
    };
  });

  global.PULSE_DATA = { REGIONS, regions, teams, users, accounts, locations, activityEntries, referrals, followUps, goals, agentGoals, FREQUENCIES, PDA_FORMATS, LOCATION_STATUSES, PROSPECT_STATUSES, prospects, calendarEvents };
})(window);
