import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { download, get, getAll, qs } from '../../api/client';
import { useMe } from '../../auth';
import { Shell } from '../../components/Shell';
import { ComboBox, DateInput, Icon, IconAction, PillTabs, RowActions, useToast } from '../../components/ui';
import { carriersOf, fmtCurrency, fmtDate, fmtDateTime } from '../../lib/format';
import { CancelEntry } from '../MyActivity';

/** Admin: every activity entry logged by every agent (and the admin), filtered by agent, dates, account and location. */
const STATUS_BADGE: Record<string, string> = { Enrolled: 'badge-green', Waived: 'badge-gray', 'Follow-Up': 'badge-amber' };
const ROLE: Record<string, string> = { admin: 'Admin', team_leader: 'Team Leader', agent: 'Agent' };
const PAGE = 50;

export default function ActivityLogs() {
  const me = useMe();
  const [agentId, setAgentId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'date' | 'logged'>('date');
  const [showCancelled, setShowCancelled] = useState(false);
  const [cancelling, setCancelling] = useState<any>(null);
  const [exporting, setExporting] = useState(false);
  const toast = useToast();

  const users = useQuery({ queryKey: ['users', 'all'], queryFn: () => getAll('/users') });
  const accounts = useQuery({ queryKey: ['accounts-all'], queryFn: () => getAll('/accounts') });
  const locations = useQuery({ queryKey: ['locations-all'], queryFn: () => getAll('/locations') });
  const people = useMemo(() => [...(users.data || [])].sort((a: any, b: any) => a.name.localeCompare(b.name)), [users.data]);
  const locs = useMemo(() => (locations.data || []).filter((l: any) => !accountId || l.accountId === accountId)
    .sort((a: any, b: any) => a.name.localeCompare(b.name)), [locations.data, accountId]);
  const agentOptions = useMemo(() => [
    { value: me.user.id, label: `My logs (${me.user.name})` },
    ...people.filter((u: any) => u.id !== me.user.id).map((u: any) => ({
      value: u.id, label: u.name + (u.role !== 'agent' ? ` (${ROLE[u.role]})` : '') + (u.status === 'Disabled' ? ' — disabled' : '') })),
  ], [people, me.user.id, me.user.name]);
  const locationOptions = useMemo(() => locs.map((l: any) => ({ value: l.id, label: l.name + (accountId ? '' : ` — ${l.accountName}`) })),
    [locs, accountId]);

  // Search as you type, without a request per keystroke.
  useEffect(() => { const t = window.setTimeout(() => setQ(text.trim()), 300); return () => window.clearTimeout(t); }, [text]);
  // A location that isn't under the chosen account is cleared.
  useEffect(() => { if (locationId && !locs.some((l: any) => l.id === locationId)) setLocationId(''); }, [accountId]); // eslint-disable-line

  const params = {
    agentId: agentId || undefined, accountId: accountId || undefined, locationId: locationId || undefined,
    start: start || undefined, end: end || undefined, q: q || undefined, sort,
    includeCancelled: showCancelled || undefined, limit: PAGE,
  };
  const list = useInfiniteQuery({
    queryKey: ['activity-logs', params],
    queryFn: ({ pageParam }) => get('/activity-entries' + qs({ ...params, cursor: pageParam || undefined })),
    initialPageParam: '' as string,
    getNextPageParam: (last: any) => last.nextCursor || undefined,
  });
  const rows = useMemo(() => (list.data?.pages || []).flatMap((p: any) => p.items), [list.data]);
  const roleOf = useMemo(() => Object.fromEntries((users.data || []).map((u: any) => [u.id, u.role])), [users.data]);
  const filtered = !!(agentId || accountId || locationId || start || end || q || showCancelled);
  const exportExcel = async () => {
    setExporting(true);
    try {
      const { limit: _limit, ...filters } = params;
      await download('/activity-entries/export' + qs(filters), `activity-logs-${me.today}.xlsx`);
    } catch (e) { toast((e as Error).message); } finally { setExporting(false); }
  };
  const clear = () => { setAgentId(''); setAccountId(''); setLocationId(''); setStart(''); setEnd(''); setText(''); setQ(''); setShowCancelled(false); };

  return (
    <Shell title="Activity Logs">
      <div className="page-header">
        <div>
          <h1>Activity Logs</h1>
          <p className="sub">Every activity logged in PULSE, by every agent, team leader and admin.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="button" className="row-icon-btn header-icon-btn" onClick={exportExcel} disabled={exporting || !rows.length}
            data-tip={exporting ? 'Exporting…' : 'Export to Excel'} aria-label="Export to Excel" aria-busy={exporting}>
            <Icon name="download" /></button>
          <Link to="/log-activity" className="btn btn-primary">+ Log Activity</Link>
        </div>
      </div>

      <div className="filter-bar">
        <div className="field"><label htmlFor="al-agent">Agent</label>
          <ComboBox id="al-agent" value={agentId} onChange={setAgentId} options={agentOptions} emptyLabel="All Agents"
            placeholder="All Agents (type to search)" loading={users.isLoading} /></div>
        <div className="field"><label htmlFor="al-from">From</label>
          <DateInput id="al-from" value={start} max={end || me.today} onChange={setStart} /></div>
        <div className="field"><label htmlFor="al-to">To</label>
          <DateInput id="al-to" value={end} min={start || undefined} max={me.today} onChange={setEnd} /></div>
        <div className="field"><label htmlFor="al-account">Account</label>
          <select id="al-account" value={accountId} onChange={e => setAccountId(e.target.value)}>
            <option value="">All Accounts</option>
            {(accounts.data || []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select></div>
        <div className="field"><label htmlFor="al-location">Location</label>
          <ComboBox id="al-location" value={locationId} onChange={setLocationId} options={locationOptions} emptyLabel="All Locations"
            placeholder="All Locations (type to search)" loading={locations.isLoading} /></div>
      </div>
      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 220 }}>
          <input type="text" placeholder="Search employee, location, account, carrier or notes..." aria-label="Search activity"
            value={text} onChange={e => setText(e.target.value)} /></div>
        <PillTabs value={sort} onChange={setSort} style={{ margin: 0 }} label="Sort by"
          options={[['date', 'Newest activity date'], ['logged', 'Most recently logged']]} />
        <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, fontSize: 13.5 }}>
          <input type="checkbox" checked={showCancelled} onChange={e => setShowCancelled(e.target.checked)} /> Show cancelled</label>
        {filtered && <button className="btn btn-secondary btn-sm" onClick={clear}>Clear filters</button>}
      </div>

      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr>
            <th>Activity Date</th><th>Agent</th><th>Employee</th><th>Location / Account</th><th>Status</th><th>Carrier</th>
            <th>AP</th><th>Logged</th><th style={{ width: 1 }}><span className="sr-only">Actions</span></th>
          </tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={9} className="empty-state">Loading…</td></tr>}
            {list.isError && <tr><td colSpan={9} className="empty-state">{(list.error as Error).message}</td></tr>}
            {rows.map((e: any) => (
              <tr key={e.id} className={e.cancelled ? 'activity-cancelled' : undefined}>
                <td className="mono" style={{ whiteSpace: 'nowrap' }}>{fmtDate(e.date)}</td>
                <td>{e.agentName}{e.agentId === me.user.id ? <span className="badge badge-blue" style={{ marginLeft: 6 }}>Me</span>
                  : roleOf[e.agentId] && roleOf[e.agentId] !== 'agent' && <div className="faint" style={{ fontSize: 12 }}>{ROLE[roleOf[e.agentId]]}</div>}</td>
                <td><strong className="act-strike">{e.employeeName}</strong>
                  <div className="faint" style={{ fontSize: 12 }}>{e.meetingMode} · {e.accountKind} account</div></td>
                <td>{e.locationName}<div className="muted" style={{ fontSize: 12.5 }}>{e.accountName}</div></td>
                <td>{e.cancelled
                  ? <><span className="badge badge-red">Cancelled</span><div className="faint" style={{ fontSize: 12, marginTop: 4 }} title={e.cancelReason}>was {e.status}</div></>
                  : <span className={'badge ' + (STATUS_BADGE[e.status] || 'badge-gray')}>{e.status}</span>}</td>
                <td className="muted">{e.status === 'Enrolled' ? <>{carriersOf(e)}<div className="faint" style={{ fontSize: 12 }}>{e.deductionFrequency}</div></> : '—'}</td>
                <td className="mono act-strike">{e.totalAp ? fmtCurrency(e.totalAp) : '—'}</td>
                <td className="faint" style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>{fmtDateTime(e.createdAt)}</td>
                <td>{e.canChange && <RowActions>
                  <IconAction icon="edit" tip="Edit entry" to={`/my-activity/${e.id}/edit`} />
                  <IconAction icon="xcircle" tone="danger" tip="Cancel entry" onClick={() => setCancelling(e)} />
                </RowActions>}</td>
              </tr>
            ))}
            {list.data && !rows.length && <tr><td colSpan={9} className="empty-state">
              {filtered ? 'No activity matches these filters.' : 'No activity has been logged yet.'}</td></tr>}
          </tbody>
        </table>
      </div></div>

      {list.hasNextPage && <div style={{ textAlign: 'center', marginTop: 16 }}>
        <button className="btn btn-secondary" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          {list.isFetchingNextPage ? 'Loading…' : 'Load more'}</button>
      </div>}

      {cancelling && <CancelEntry entry={cancelling} onClose={() => setCancelling(null)} />}
    </Shell>
  );
}
