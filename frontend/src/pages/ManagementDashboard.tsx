import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, getAll, put, qs } from '../api/client';
import { useAuth, useMe } from '../auth';
import { Shell } from '../components/Shell';
import { ComboBox, ErrorBox, KpiGrid, Loading, PillTabs, RangeControl, RangeState, rangeQuery, useToast } from '../components/ui';
import { fmtCurrency, fmtPercent } from '../lib/format';
import { kpiCards } from './AgentDashboard';

type Tab = 'agents' | 'teams' | 'regions' | 'goals';
const REG_COLORS = ['var(--reg-1)', 'var(--reg-2)', 'var(--reg-3)', 'var(--reg-4)'];

export default function ManagementDashboard() {
  const me = useMe();
  const { setPref } = useAuth();
  const isLeader = me.role === 'team_leader';
  const scopeTeam = isLeader ? me.user.teamId! : '';
  const [range, setRange] = useState<RangeState>({ range: 'month' });
  const [f, setF] = useState({ regionId: '', teamId: scopeTeam, agentId: '', accountId: '', locationId: '' });
  const [tab, setTab] = useState<Tab>('agents');
  const [chart, setChart] = useState(me.preferences.regionChartType || 'pie');

  const regions = useQuery({ queryKey: ['regions'], queryFn: () => get('/regions') });
  const teams = useQuery({ queryKey: ['teams'], queryFn: () => get('/teams') });
  const agents = useQuery({ queryKey: ['users', 'field'], queryFn: () => getAll('/users?status=Active') });
  const accounts = useQuery({ queryKey: ['accounts-all'], queryFn: () => getAll('/accounts'), enabled: !isLeader });
  const locations = useQuery({ queryKey: ['locations', f.accountId], queryFn: () => getAll('/locations' + qs({ accountId: f.accountId })),
    enabled: !isLeader && !!f.accountId });

  const params = { ...rangeQuery(range), ...f };
  const key = JSON.stringify(params);
  const kpis = useQuery({ queryKey: ['mkpis', key], queryFn: () => get('/metrics/kpis' + qs(params)) });
  const byRegion = useQuery({ queryKey: ['by-region', key], queryFn: () => get('/metrics/by-region' + qs(params)) });
  const byAgent = useQuery({ queryKey: ['by-agent', key], queryFn: () => get('/metrics/by-agent' + qs(params)), enabled: tab === 'agents' });
  const byTeam = useQuery({ queryKey: ['by-team', key], queryFn: () => get('/metrics/by-team' + qs(params)), enabled: tab === 'teams' });
  const goals = useQuery({ queryKey: ['weekly-plans', f.regionId, f.teamId, f.agentId],
    queryFn: () => get('/metrics/weekly-plans' + qs({ regionId: f.regionId, teamId: f.teamId, agentId: f.agentId })), enabled: tab === 'goals' });
  const idle = useQuery({ queryKey: ['unscheduled', f.teamId, f.regionId],
    queryFn: () => get('/metrics/unscheduled' + qs({ teamId: f.teamId, regionId: f.regionId })) });

  const fieldAgents = useMemo(() => (agents.data || []).filter((u: any) => u.role !== 'admin' && (!f.teamId || u.teamId === f.teamId)), [agents.data, f.teamId]);
  // Region > Account > Location: the Account list shows only the chosen region's accounts.
  const regionAccounts = useMemo(() => (accounts.data || []).filter((a: any) => !f.regionId || a.regionId === f.regionId),
    [accounts.data, f.regionId]);
  const locationOptions = useMemo(() => (locations.data || []).map((l: any) => ({ value: l.id, label: l.name })), [locations.data]);
  const set = (k: keyof typeof f, v: string) => setF(s => {
    const next = { ...s, [k]: v };
    if (k === 'accountId') next.locationId = '';
    if (k === 'regionId' && v && s.accountId) {
      const acc = (accounts.data || []).find((a: any) => a.id === s.accountId);
      if (!acc || acc.regionId !== v) { next.accountId = ''; next.locationId = ''; }
    }
    return next;
  });
  const weekNo = `Week ${me.week.number}`;
  const teamName = me.team?.name;

  return (
    <Shell title={isLeader ? 'Team Dashboard' : 'Management Dashboard'}>
      <div className="page-header">
        <div>
          <h1>{isLeader ? 'Team Dashboard' : 'Management Dashboard'}{weekNo && <span className="week-pill">{weekNo}</span>}</h1>
          <p className="sub">{isLeader ? `${teamName} — Team Performance` : 'Company-wide performance'}</p>
        </div>
        <RangeControl value={range} onChange={setRange} today={me.today} />
      </div>

      <div className="filter-bar">
        <div className="field"><label htmlFor="f-region">Region</label>
          <select id="f-region" value={f.regionId} onChange={e => set('regionId', e.target.value)}>
            <option value="">All Regions</option>
            {(regions.data?.items || []).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select></div>
        <div className="field"><label htmlFor="f-team">Team</label>
          <select id="f-team" value={f.teamId} disabled={isLeader} onChange={e => set('teamId', e.target.value)}>
            {!isLeader && <option value="">All Teams</option>}
            {(teams.data?.items || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select></div>
        <div className="field"><label htmlFor="f-agent">Agent</label>
          <select id="f-agent" value={f.agentId} onChange={e => set('agentId', e.target.value)}>
            <option value="">All Agents</option>
            {fieldAgents.map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select></div>
        {!isLeader && <>
          <div className="field"><label htmlFor="f-account">Account</label>
            <select id="f-account" value={f.accountId} onChange={e => set('accountId', e.target.value)}>
              <option value="">All Accounts</option>
              {regionAccounts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select></div>
          <div className="field"><label htmlFor="f-location">Location</label>
            <ComboBox id="f-location" value={f.locationId} onChange={v => set('locationId', v)} disabled={!f.accountId}
              emptyLabel="All Locations" placeholder={f.accountId ? 'All Locations (type to search)' : 'Choose an account first'}
              loading={locations.isLoading && !!f.accountId}
              options={locationOptions} /></div>
        </>}
        <div className="field" style={{ marginLeft: 'auto' }}><label>&nbsp;</label>
          <button className="btn btn-secondary btn-sm" onClick={() => setF({ regionId: '', teamId: scopeTeam, agentId: '', accountId: '', locationId: '' })}>Clear Filters</button></div>
      </div>

      <ErrorBox error={kpis.error} />
      {kpis.data ? <KpiGrid cards={kpiCards(kpis.data.kpis, kpis.data.ppiGoal, '/ap-breakdown' + qs(params))} /> : <Loading />}

      {idle.data && idle.data.items.length > 0 && (
        <div className="idle-alert" role="alert">
          <div className="idle-alert-head">
            <span aria-hidden="true">⚠</span>
            <strong>{idle.data.items.length} agent{idle.data.items.length === 1 ? ' has' : 's have'} no work scheduled for {idle.data.weekLabel}</strong>
            <span className="muted" style={{ fontSize: 12.5 }}>Enrollments, follow-ups and site visits count as scheduled work. Holidays, meetings and time off don't.</span>
          </div>
          <div className="idle-list">{idle.data.items.map((u: any) => (
            <span key={u.id} className="idle-chip">{u.name} {!isLeader && <span className="muted">{u.teamName}</span>}
              <Link to={`/calendar?assign=${u.id}`}>Assign</Link></span>
          ))}</div>
        </div>
      )}

      <div className="two-col">
        <div className="card">
          <div className="card-header">
            <h3>Production by Region</h3>
            <div className="chart-type-toggle" role="group" aria-label="Chart type">
              {[['pie', 'Pie'], ['bar', 'Bar'], ['hbar', 'Ranked']].map(([k, l]) => (
                <button key={k} type="button" className={chart === k ? 'active' : ''} aria-pressed={chart === k}
                  onClick={() => { setChart(k); setPref('regionChartType', k); }}>{l}</button>
              ))}
            </div>
          </div>
          <div className="card-body">{byRegion.data ? <RegionChart type={chart} rows={byRegion.data.items} /> : <Loading />}</div>
        </div>
        <div className="card">
          <div className="card-header"><h3>{isLeader ? 'Goal Progress' : 'Company Goal Progress'}</h3></div>
          <div className="card-body">{kpis.data && <GoalProgress d={kpis.data} />}</div>
        </div>
      </div>

      <PillTabs value={tab} onChange={setTab} style={{ marginTop: 28 }} label="Performance tables"
        options={[['agents', 'Agent Performance'], ['teams', 'Team Performance'], ['regions', 'Regional Performance'], ['goals', 'Weekly Goals']]} />
      <div className="card">
        {tab === 'agents' && <PerfTable first="Agent" extra={['Team', 'Region']} rows={(byAgent.data?.items || []).map((r: any) => ({ ...r, name: r.agentName, cells: [r.teamName || '—', r.regionName || '—'] }))} loading={byAgent.isLoading} />}
        {tab === 'teams' && <PerfTable first="Team" extra={['Region', 'Agents']} rows={(byTeam.data?.items || []).map((r: any) => ({ ...r, name: r.teamName, cells: [r.regionName, r.agentCount] }))} loading={byTeam.isLoading} />}
        {tab === 'regions' && <PerfTable first="Region" extra={['Agents']} rows={(byRegion.data?.items || []).filter((r: any) => r.seen && (!f.regionId || r.regionId === f.regionId)).sort((a: any, b: any) => b.totalAp - a.totalAp).map((r: any) => ({ ...r, name: r.regionName, cells: [r.agentCount] }))} loading={byRegion.isLoading} />}
        {tab === 'goals' && <GoalsTable data={goals.data} loading={goals.isLoading} />}
      </div>
    </Shell>
  );
}

function GoalProgress({ d }: { d: any }) {
  const k = d.kpis;
  const apPct = d.companyApGoal ? Math.min(1, k.totalAp / d.companyApGoal) : 0;
  const pPct = d.ppiGoal ? Math.min(1, k.ppi / d.ppiGoal) : 0;
  return (
    <>
      <div style={{ marginBottom: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
          <span className="muted">Total AP vs. Goal</span><span className="mono"><strong>{fmtCurrency(k.totalAp)}</strong> / {fmtCurrency(d.companyApGoal)}</span></div>
        <div className="progress-track"><div className={'progress-fill' + (apPct >= 1 ? ' over' : '')} style={{ width: apPct * 100 + '%' }} /></div>
      </div>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
          <span className="muted">PPI (Premium per Interview) vs. Goal</span><span className="mono"><strong>{fmtCurrency(k.ppi)}</strong> / {fmtCurrency(d.ppiGoal)}</span></div>
        <div className="progress-track"><div className={'progress-fill' + (pPct >= 1 ? ' over' : '')} style={{ width: pPct * 100 + '%' }} /></div>
      </div>
    </>
  );
}

function RegionChart({ type, rows }: { type: string; rows: any[] }) {
  const data = rows.map((r, i) => ({ region: r.regionName, ap: r.totalAp, color: REG_COLORS[i % 4] }));
  const total = data.reduce((s, r) => s + r.ap, 0);
  if (type === 'bar') {
    const max = Math.max(1, ...data.map(r => r.ap));
    return <div className="bar-chart">{data.map(r => (
      <div key={r.region} className="bar-col"><div className="bar-val">{fmtCurrency(r.ap)}</div>
        <div className="bar" style={{ height: Math.max(4, (r.ap / max) * 100) + '%' }} /><div className="bar-label">{r.region}</div></div>
    ))}</div>;
  }
  if (!total) return <div className="region-chart-empty">No production for the selected filters.</div>;
  if (type === 'hbar') {
    const sorted = [...data].sort((a, b) => b.ap - a.ap);
    return <div className="hbar-chart">{sorted.map(r => (
      <div key={r.region} className="hbar-row"><span>{r.region}</span>
        <div className="hbar-track"><div className="hbar-fill" style={{ width: (r.ap / sorted[0].ap) * 100 + '%', background: r.color }} /></div>
        <span className="mono"><strong>{fmtCurrency(r.ap)}</strong></span></div>
    ))}</div>;
  }
  const cx = 80, cy = 80, rad = 78;
  let angle = -Math.PI / 2;
  const slices = data.filter(r => r.ap > 0).map(r => {
    const frac = r.ap / total;
    if (frac >= 0.9999) return <circle key={r.region} cx={cx} cy={cy} r={rad} fill={r.color}><title>{r.region}: {fmtCurrency(r.ap)}</title></circle>;
    const a0 = angle, a1 = angle + frac * Math.PI * 2; angle = a1;
    const d = `M${cx},${cy} L${(cx + rad * Math.cos(a0)).toFixed(2)},${(cy + rad * Math.sin(a0)).toFixed(2)} A${rad},${rad} 0 ${frac > 0.5 ? 1 : 0} 1 ${(cx + rad * Math.cos(a1)).toFixed(2)},${(cy + rad * Math.sin(a1)).toFixed(2)} Z`;
    return <path key={r.region} d={d} fill={r.color}><title>{r.region}: {fmtCurrency(r.ap)} ({Math.round(frac * 100)}%)</title></path>;
  });
  return (
    <div className="pie-wrap">
      <svg viewBox="0 0 160 160" role="img" aria-label="Production by region pie chart">{slices}</svg>
      <div className="pie-legend">{data.map(r => (
        <div key={r.region} className="pie-legend-row"><span className="pie-swatch" style={{ background: r.color }} />
          <span>{r.region}</span><span className="mono"><strong>{fmtCurrency(r.ap)}</strong></span>
          <span className="pct">{Math.round((r.ap / total) * 100)}%</span></div>
      ))}</div>
    </div>
  );
}

function PerfTable({ first, extra, rows, loading }: { first: string; extra: string[]; rows: any[]; loading: boolean }) {
  const cols = 8 + extra.length;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>{first}</th>{extra.map(h => <th key={h}>{h}</th>)}<th>Seen</th><th>Closed</th><th>Closing Ratio</th><th>Total AP</th><th title="Premium per Interview">PPI</th><th>Referrals</th><th>Follow-Ups</th></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td><strong>{r.name}</strong></td>
              {r.cells.map((c: any, j: number) => <td key={j} className={typeof c === 'number' ? 'mono' : 'muted'}>{c}</td>)}
              <td className="mono">{r.seen}</td><td className="mono">{r.closed}</td><td className="mono">{fmtPercent(r.closingRatio)}</td>
              <td className="mono"><strong>{fmtCurrency(r.totalAp)}</strong></td><td className="mono">{fmtCurrency(r.ppi)}</td>
              <td className="mono">{r.referrals}</td><td className="mono">{r.followUps}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={cols} className="empty-state">{loading ? 'Loading…' : 'No activity for the selected filters.'}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function GoalsTable({ data, loading }: { data: any; loading: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const save = async (userId: string, value: string) => {
    try {
      await put(`/users/${userId}/weekly-goals/${data.weekStart}`, { apvGoal: Math.max(0, Math.round(parseFloat(value) || 0)) });
      qc.invalidateQueries({ queryKey: ['weekly-plans'] });
      toast('Weekly goal saved');
    } catch (e) { toast((e as Error).message); }
  };
  return (
    <div className="table-wrap">
      <div className="card-body" style={{ borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
        <span className="muted">Weekly interview requirement forecast for <strong>{data?.weekLabel}</strong>. Enter each agent's weekly APV goal. People to see to meet the target = APV remaining ÷ PPI used, rounded up (0 once the goal is met). Interviews remaining = interviews scheduled on the agent's calendar this week (enrollment sessions + follow-ups) not yet completed. Projected premium = projected enrollments (interviews remaining × closing ratio) × PPI. PPI and closing ratio come from the agent's last 30 days; with fewer than 5 interviews the team's average is used, then the company's.</span>
      </div>
      <table>
        <thead><tr><th>Agent</th><th>Team</th><th>Weekly APV Goal</th><th>APV This Week</th><th>PPI Used</th><th>Closing Ratio Used</th><th>Basis</th><th>People to See to Meet the Target</th><th>Interviews Remaining</th><th>Projected Premium</th></tr></thead>
        <tbody>
          {(data?.items || []).map((p: any) => (
            <tr key={p.userId}>
              <td><strong>{p.name}</strong></td><td className="muted">{p.teamName || '—'}</td>
              <td><input type="number" className="goal-input" min={0} step={500} defaultValue={p.goal || ''} placeholder="0"
                aria-label={`Weekly APV goal for ${p.name}`} onBlur={e => { if (Number(e.target.value || 0) !== p.goal) save(p.userId, e.target.value); }} /></td>
              <td className="mono">{fmtCurrency(p.apvThisWeek)}</td>
              <td className="mono">{p.ppiUsed ? fmtCurrency(p.ppiUsed) : '—'}</td>
              <td className="mono">{p.ppiUsed ? fmtPercent(p.closingRatioUsed) : '—'}</td>
              <td><span className={'badge ' + (p.basis === 'agent' ? 'badge-blue' : 'badge-gray')}>{p.basisLabel}</span></td>
              <td className="mono"><strong>{p.remainingPeopleToSee ?? '—'}</strong></td>
              <td className="mono" title={`${p.interviewsScheduled} scheduled this week, ${p.interviewsCompleted} completed`}>
                {!p.interviewsScheduled ? <span className="badge badge-amber">None scheduled</span> : p.interviewsRemaining === 0 ? <span className="badge badge-green">All done</span> : p.interviewsRemaining}</td>
              <td className="mono" title={p.projectedPremium == null ? '' : `${p.projectedEnrollments} projected enrollments × ${fmtCurrency(p.ppiUsed)} PPI`}>
                {p.projectedPremium == null ? '—' : fmtCurrency(p.projectedPremium)}</td>
            </tr>
          ))}
          {data && !data.items.length && <tr><td colSpan={10} className="empty-state">No agents match the selected filters.</td></tr>}
          {loading && <tr><td colSpan={10} className="empty-state">Loading…</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
