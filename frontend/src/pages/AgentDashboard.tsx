import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, put, qs } from '../api/client';
import { useMe } from '../auth';
import { Shell, useAssignedWork } from '../components/Shell';
import { ErrorBox, KpiGrid, Loading, useToast } from '../components/ui';
import { carriersOf, daysBetween, fmtCurrency, fmtDate, fmtDow, fmtNumber, fmtPercent, fmtTime, parseISO } from '../lib/format';

const STATUS_BADGE: Record<string, string> = { Enrolled: 'badge-green', Waived: 'badge-gray', 'Follow-Up': 'badge-amber' };

export function kpiCards(k: any, ppiGoal: number, apLink?: string) {
  return [
    { label: 'Employees Seen', value: fmtNumber(k.seen) },
    { label: 'Employees Closed', value: fmtNumber(k.closed) },
    { label: 'Closing Ratio', value: fmtPercent(k.closingRatio) },
    { label: 'Total AP', value: fmtCurrency(k.totalAp), accent: true, to: apLink, sub: apLink ? 'By carrier & product →' : undefined },
    { label: 'PPI', value: fmtCurrency(k.ppi), sub: 'Premium per interview · Target: ' + fmtCurrency(ppiGoal) },
    { label: 'Referrals', value: fmtNumber(k.referrals) },
    { label: 'Follow-Ups', value: fmtNumber(k.followUps) },
  ];
}

export const timeOf = (e: any) => (e.allDay ? 'All day' : fmtTime(e.start) + (e.end ? ' – ' + fmtTime(e.end) : ''));

export function LocationBadge({ badge }: { badge: string }) {
  const m: Record<string, [string, string]> = {
    ended: ['badge-gray', 'Window ended'], not_worked: ['badge-red', 'Not worked'],
    expiring: ['badge-amber', 'Expiring soon'], worked: ['badge-green', 'Worked'],
  };
  const [c, l] = m[badge] || ['badge-gray', badge];
  return <span className={'badge ' + c}>{l}</span>;
}

export default function AgentDashboard() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [range, setRange] = useState('month');
  const today = me.today;
  const kpis = useQuery({ queryKey: ['kpis', 'me', range], queryFn: () => get('/metrics/kpis' + qs({ range, agentId: me.user.id })) });
  const plan = useQuery({ queryKey: ['weekly-plan', me.user.id], queryFn: () => get('/metrics/weekly-plan') });
  const month = useQuery({ queryKey: ['monthly-progress', me.user.id], queryFn: () => get('/metrics/monthly-progress') });
  const locs = useQuery({ queryKey: ['my-locations'], queryFn: () => get('/locations/mine') });
  const fus = useQuery({ queryKey: ['follow-ups', 'open'], queryFn: () => get('/follow-ups?status=Open&limit=50') });
  const recent = useQuery({ queryKey: ['entries', 'recent'], queryFn: () => get('/activity-entries' + qs({ agentId: me.user.id, limit: 8 })) });
  const work = useAssignedWork();

  const refreshWork = () => { qc.invalidateQueries({ queryKey: ['assigned-work'] }); qc.invalidateQueries({ queryKey: ['weekly-plan'] }); };
  const ack = useMutation({ mutationFn: (ids: string[]) => post('/assignments/ack', { eventIds: ids }), onSuccess: refreshWork });
  const complete = useMutation({
    mutationFn: (ev: any) => post(`/events/${ev.id}/complete`, { completed: true }, ev.version),
    onSuccess: () => { refreshWork(); toast('Marked complete'); },
    onError: (e: Error) => toast(e.message),
  });

  const dayLabel = (iso: string) => {
    const diff = daysBetween(today, iso);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    return fmtDow(parseISO(iso));
  };
  const fresh = work.data?.newItems || [];
  const allWork = work.data?.items || [];

  return (
    <Shell title={me.role === 'team_leader' ? 'My Dashboard' : 'Dashboard'}>
      <div className="page-header">
        <div>
          <h1>Welcome back, {me.user.name.split(' ')[0]}{plan.data && <span className="week-pill">Week {plan.data.weekNumber}</span>}</h1>
          <p className="sub">{me.team?.name} · {me.team?.regionName || 'All Regions'}</p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="range-tabs" role="group" aria-label="Date range">
            {[['today', 'Today'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year']].map(([k, l]) => (
              <button key={k} className={range === k ? 'active' : ''} aria-pressed={range === k} onClick={() => setRange(k)}>{l}</button>
            ))}
          </div>
          <Link to="/log-activity" className="btn btn-primary">+ Log Activity</Link>
        </div>
      </div>

      {fresh.length > 0 && (
        <div className="assign-alert" role="alert">
          <div className="assign-alert-head">
            <span className="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></svg></span>
            <strong>{fresh.length === 1 ? 'You have been assigned new work' : `You have been assigned ${fresh.length} new pieces of work`}</strong>
            <span className="spacer" />
            <button className="btn btn-secondary btn-sm" onClick={() => ack.mutate([])}>Got it</button>
          </div>
          <div className="assign-alert-list">
            {fresh.map((e: any) => (
              <div key={e.id} className="assign-alert-item">
                <div><strong>{e.title}</strong>
                  <div className="meta">{dayLabel(e.date)} · {timeOf(e)} · Assigned by {e.assignedByName || 'Admin'}</div></div>
                <Link className="btn btn-primary btn-sm" to={`/calendar?ev=${e.id}`}>View</Link>
              </div>
            ))}
          </div>
        </div>
      )}

      <ErrorBox error={kpis.error} />
      {kpis.data ? <KpiGrid cards={kpiCards(kpis.data.kpis, kpis.data.ppiGoal, '/ap-breakdown' + qs({ range, agentId: me.user.id }))} /> : <Loading />}

      <div className="card" style={{ marginBottom: 18 }}>
        <div className="card-header"><h3>My Assigned Work</h3><Link to="/calendar" className="btn btn-ghost btn-sm">Open calendar →</Link></div>
        <div className="work-list">
          {allWork.length ? allWork.slice(0, 6).map((e: any) => {
            const late = e.isOverdue;
            return (
              <div key={e.id} className="work-row">
                <div className="work-date"><strong style={late ? { color: 'var(--red)' } : undefined}>{dayLabel(e.date)}</strong><span>{timeOf(e)}</span></div>
                <div className="work-main">
                  <Link to={`/calendar?ev=${e.id}`}>{e.title}</Link>
                  <div className="meta">{e.isNew && <><span className="badge badge-red">New</span> </>}{late && <><span className="badge badge-red">Overdue</span> </>}
                    {e.typeLabel} · {e.location?.name ? e.location.name + ' · ' : ''}Assigned by {e.assignedByName || 'Admin'}{e.notes ? ' · ' + e.notes : ''}</div>
                </div>
                <button className="btn btn-secondary btn-sm" onClick={() => complete.mutate(e)}>Mark Complete</button>
              </div>
            );
          }) : <div className="empty-state">{work.isLoading ? 'Loading…' : 'No open work assigned to you right now.'}</div>}
          {allWork.length > 6 && <div className="work-row" style={{ gridTemplateColumns: '1fr' }}><Link to="/calendar" className="muted" style={{ fontSize: 13 }}>+ {allWork.length - 6} more on your calendar</Link></div>}
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <div className="card-header"><h3>My Assigned Locations</h3><Link to="/my-locations" className="btn btn-ghost btn-sm">View all →</Link></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Location</th><th>Account</th><th>Window Ends</th><th>Status</th></tr></thead>
              <tbody>
                {(locs.data?.items || []).slice(0, 6).map((l: any) => (
                  <tr key={l.id}>
                    <td><strong>{l.name}</strong>{l.myRole === 'secondary' && <> <span className="badge badge-gray">Secondary</span></>}</td>
                    <td className="muted">{l.accountName}</td>
                    <td className="mono">{fmtDate(l.assignment?.endDate)}</td>
                    <td><LocationBadge badge={l.activity.badge} /></td>
                  </tr>
                ))}
                {locs.data && !locs.data.items.length && <tr><td colSpan={4} className="empty-state">No locations currently assigned.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <div className="card-header"><h3>Open Follow-Ups</h3><span className="count">{fus.data ? fus.data.items.length + (fus.data.nextCursor ? '+' : '') + ' open' : ''}</span></div>
          <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 0 }}>
            {(fus.data?.items || []).slice(0, 5).map((f: any) => (
              <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, paddingBottom: 12, paddingTop: 12, borderBottom: '1px solid var(--border)' }}>
                <div><strong style={{ fontSize: 13.5 }}>{f.employeeName}</strong>
                  <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{f.locationName} · {f.accountName}</div>
                  {f.notes && <div className="faint" style={{ fontSize: 12, marginTop: 3 }}>"{f.notes}"</div>}</div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div className="mono faint" style={{ fontSize: 12 }}>{fmtDate(f.date)}</div>
                  <span className="badge badge-amber" style={{ marginTop: 4 }}>Follow-Up</span>
                </div>
              </div>
            ))}
            {fus.data && !fus.data.items.length && <div className="empty-state">No open follow-ups. Nice work!</div>}
          </div>
        </div>
      </div>

      <div className="section-title">Weekly Goal{plan.data ? ' · ' + plan.data.weekLabel : ''}</div>
      <div className="card"><div className="card-body">
        {plan.data && month.data ? <WeeklyGoal plan={plan.data} month={month.data} userId={me.user.id} /> : <Loading />}
      </div></div>

      <div className="section-title">Recent Activity</div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Employee</th><th>Location</th><th>Status</th><th>Carrier</th><th>AP</th></tr></thead>
          <tbody>
            {(recent.data?.items || []).map((e: any) => (
              <tr key={e.id}>
                <td className="mono muted">{fmtDate(e.date)}</td><td>{e.employeeName}</td><td className="muted">{e.locationName}</td>
                <td><span className={'badge ' + STATUS_BADGE[e.status]}>{e.status}</span></td>
                <td className="muted">{carriersOf(e) || '—'}</td><td className="mono">{e.totalAp ? fmtCurrency(e.totalAp) : '—'}</td>
              </tr>
            ))}
            {recent.data && !recent.data.items.length && <tr><td colSpan={6} className="empty-state">No activity yet.</td></tr>}
          </tbody>
        </table>
      </div></div>
    </Shell>
  );
}

function WeeklyGoal({ plan, month, userId }: { plan: any; month: any; userId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(String(plan.goal || ''));
  const save = useMutation({
    mutationFn: () => put(`/users/${userId}/weekly-goals/${plan.weekStart}`, { apvGoal: Math.max(0, Math.round(parseFloat(val) || 0)) }),
    onSuccess: () => { setEditing(false); qc.invalidateQueries({ queryKey: ['weekly-plan'] }); toast('Weekly goal saved'); },
    onError: (e: Error) => toast(e.message),
  });
  const pct = plan.goal ? Math.min(1, plan.apvThisWeek / plan.goal) : 0;
  const dash = (v: any) => (v == null ? '—' : v);
  const apPct = month.apGoal ? Math.min(1, month.ap / month.apGoal) : 0;
  const clPct = month.closedGoal ? Math.min(1, month.closed / month.closedGoal) : 0;
  return (
    <>
      <div className="wg-grid">
        <div className="wg-tile hl">
          <div className="lbl">Weekly APV Goal</div>
          <div className="val">{plan.goal ? fmtCurrency(plan.goal) : 'Not set'}</div>
          {plan.goalDerived && !editing && <div className="sub">From your monthly AP goal (× 12 ÷ 52)</div>}
          {editing ? (
            <form className="wg-goal-edit" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
              <input type="number" min={0} step={500} value={val} onChange={e => setVal(e.target.value)} aria-label="Weekly APV goal" autoFocus />
              <button className="btn btn-primary btn-sm" type="submit">Save</button>
            </form>
          ) : <button className="btn btn-ghost btn-sm" style={{ paddingLeft: 0 }} onClick={() => setEditing(true)}>{plan.goal ? 'Change goal' : 'Set a goal'}</button>}
        </div>
        <div className="wg-tile">
          <div className="lbl">APV This Week</div>
          <div className="val">{fmtCurrency(plan.apvThisWeek)}</div>
          <div className="progress-track sm" style={{ marginTop: 8 }}><div className={'progress-fill' + (pct >= 1 ? ' over' : '')} style={{ width: pct * 100 + '%' }} /></div>
          <div className="sub">{plan.goal ? Math.round(pct * 100) + '% of goal' : 'Set a goal to track progress'}</div>
        </div>
        <div className="wg-tile">
          <div className="lbl">APV Remaining</div>
          <div className="val">{plan.goal ? fmtCurrency(plan.apvRemaining) : '—'}</div>
          <div className="sub">{plan.goal && !plan.apvRemaining ? 'Goal met — nice work!' : "To reach this week's goal"}</div>
        </div>
        <div className="wg-tile">
          <div className="lbl">People to See to Meet the Target</div>
          <div className="val">{dash(plan.remainingPeopleToSee)}</div>
          <div className="sub">This week · {plan.seenThisWeek} seen so far</div>
        </div>
        <div className="wg-tile">
          <div className="lbl">Interviews Remaining</div>
          <div className="val">{dash(plan.interviewsRemaining)}</div>
          <div className="sub">{!plan.interviewsScheduled ? 'Nothing scheduled on your calendar this week'
            : plan.interviewsRemaining ? `${plan.interviewsScheduled} scheduled this week · ${plan.interviewsCompleted} done · ≈ ${plan.projectedEnrollments} enrollments at your closing ratio`
              : `All ${plan.interviewsScheduled} scheduled interviews done`}</div>
        </div>
        <div className="wg-tile">
          <div className="lbl">Projected Premium Closure</div>
          <div className="val">{plan.projectedPremium == null ? '—' : fmtCurrency(plan.projectedPremium)}</div>
          <div className="sub">{plan.projectedPremium == null ? ' ' : `${plan.projectedEnrollments} projected enrollment${plan.projectedEnrollments === 1 ? '' : 's'} × ${fmtCurrency(plan.ppiUsed)} PPI`}</div>
        </div>
      </div>
      <div className="wg-basis">
        Targets use {plan.ppiUsed ? <>a PPI of <strong>{fmtCurrency(plan.ppiUsed)}</strong> and a closing ratio of <strong>{fmtPercent(plan.closingRatioUsed)}</strong> — {{
          agent: 'your last 30 days', team: 'team average (not enough of your own data yet)', company: 'company average' }[plan.basis as string]}</>
          : 'no PPI yet, so targets will appear once there is activity on your team'}.
        {' '}People to see to meet the target = APV remaining ÷ PPI, rounded up (0 once the goal is met). Interviews remaining = interviews scheduled on your calendar this week (enrollment sessions + follow-ups) not yet completed. Projected premium closure = projected enrollments × PPI.
      </div>
      <div className="wg-month">
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
            <span className="muted">Monthly AP Goal</span>
            <span className="mono"><strong>{fmtCurrency(month.ap)}</strong> / {fmtCurrency(month.apGoal)}</span>
          </div>
          <div className="progress-track"><div className={'progress-fill' + (apPct >= 1 ? ' over' : '')} style={{ width: apPct * 100 + '%' }} /></div>
        </div>
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
            <span className="muted">Monthly Employees Closed Goal</span>
            <span className="mono"><strong>{month.closed}</strong> / {month.closedGoal}</span>
          </div>
          <div className="progress-track"><div className={'progress-fill' + (clPct >= 1 ? ' over' : '')} style={{ width: clPct * 100 + '%' }} /></div>
        </div>
      </div>
    </>
  );
}
