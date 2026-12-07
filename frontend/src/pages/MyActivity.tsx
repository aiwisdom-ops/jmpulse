import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { get, post, qs } from '../api/client';
import { useMe } from '../auth';
import { Shell } from '../components/Shell';
import { DateInput, FieldError, IconAction, Modal, PillTabs, RowActions, useToast } from '../components/ui';
import { carriersOf, fmtCurrency, fmtDate, fmtDateTime } from '../lib/format';

/** My Activity: every entry the signed-in agent has logged, newest first. Search, edit, or cancel with a reason. */
const STATUS_BADGE: Record<string, string> = { Enrolled: 'badge-green', Waived: 'badge-gray', 'Follow-Up': 'badge-amber' };
type StatusFilter = 'all' | 'Enrolled' | 'Waived' | 'Follow-Up' | 'Cancelled';
const PAGE = 50;

export default function MyActivity() {
  const me = useMe();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [cancelling, setCancelling] = useState<any>(null);

  // Search as you type, without a request per keystroke.
  useEffect(() => { const t = window.setTimeout(() => setQ(text.trim()), 300); return () => window.clearTimeout(t); }, [text]);

  const params = {
    agentId: me.user.id, q: q || undefined, start: start || undefined, end: end || undefined,
    status: status === 'all' ? undefined : status, includeCancelled: status === 'all' ? true : undefined, limit: PAGE,
  };
  const list = useInfiniteQuery({
    queryKey: ['my-activity', params],
    queryFn: ({ pageParam }) => get('/activity-entries' + qs({ ...params, cursor: pageParam || undefined })),
    initialPageParam: '' as string,
    getNextPageParam: (last: any) => last.nextCursor || undefined,
  });
  const rows = useMemo(() => (list.data?.pages || []).flatMap((p: any) => p.items), [list.data]);
  const windowDays = list.data?.pages[0]?.editWindowDays ?? 7;
  const filtered = !!(q || start || end || status !== 'all');
  const clear = () => { setText(''); setQ(''); setStatus('all'); setStart(''); setEnd(''); };

  return (
    <Shell title="My Activity">
      <div className="page-header">
        <div>
          <h1>My Activity</h1>
          <p className="sub">Every entry you've logged. You can edit or cancel an entry for {windowDays} days after its meeting date.</p>
        </div>
        <Link to="/log-activity" className="btn btn-primary">+ Log Activity</Link>
      </div>

      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 220 }}>
          <input type="text" placeholder="Search employee, location, account, carrier or notes..." aria-label="Search your activity"
            value={text} onChange={e => setText(e.target.value)} />
        </div>
        <div className="field"><label htmlFor="ma-from">From</label>
          <DateInput id="ma-from" value={start} max={end || me.today} onChange={setStart} /></div>
        <div className="field"><label htmlFor="ma-to">To</label>
          <DateInput id="ma-to" value={end} min={start || undefined} max={me.today} onChange={setEnd} /></div>
        <PillTabs value={status} onChange={setStatus} style={{ margin: 0 }} label="Status"
          options={[['all', 'All'], ['Enrolled', 'Enrolled'], ['Waived', 'Waived'], ['Follow-Up', 'Follow-Up'], ['Cancelled', 'Cancelled']]} />
        {filtered && <button className="btn btn-secondary btn-sm" onClick={clear}>Clear</button>}
      </div>

      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr>
            <th>Date</th><th>Employee</th><th>Location / Account</th><th>Status</th><th>Carrier</th>
            <th>AP</th><th>Referrals</th><th>Notes</th><th></th>
          </tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={9} className="empty-state">Loading…</td></tr>}
            {list.isError && <tr><td colSpan={9} className="empty-state">{(list.error as Error).message}</td></tr>}
            {rows.map((e: any) => (
              <tr key={e.id} className={e.cancelled ? 'activity-cancelled' : undefined}>
                <td className="mono" style={{ whiteSpace: 'nowrap' }}>{fmtDate(e.date)}</td>
                <td><strong className="act-strike">{e.employeeName}</strong>
                  <div className="faint" style={{ fontSize: 12 }}>{e.meetingMode} · {e.accountKind} account</div></td>
                <td>{e.locationName}<div className="muted" style={{ fontSize: 12.5 }}>{e.accountName}</div></td>
                <td>
                  {e.cancelled
                    ? <><span className="badge badge-red">Cancelled</span>
                      <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>was {e.status}</div></>
                    : <span className={'badge ' + (STATUS_BADGE[e.status] || 'badge-gray')}>{e.status}</span>}
                </td>
                <td className="muted">{e.status === 'Enrolled' ? <>{carriersOf(e)}<div className="faint" style={{ fontSize: 12 }}>{e.deductionFrequency}</div></> : '—'}</td>
                <td className="mono act-strike">{e.totalAp ? fmtCurrency(e.totalAp) : '—'}</td>
                <td>{e.referralCount ? <span className="badge badge-blue">{e.referralCount}</span> : <span className="faint">—</span>}</td>
                <td className="act-notes">
                  {e.cancelled
                    ? <span title={e.cancelReason}><span className="act-reason-label">Reason:</span> {e.cancelReason}
                      <div className="faint" style={{ fontSize: 11.5 }}>Cancelled {fmtDateTime(e.cancelledAt)}</div></span>
                    : e.notes ? <span className="act-clamp" title={e.notes}>{e.notes}</span> : <span className="faint">—</span>}
                </td>
                <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                  {e.canChange ? <RowActions>
                    <IconAction icon="edit" tip="Edit entry" to={`/my-activity/${e.id}/edit`} />
                    <IconAction icon="xcircle" tone="danger" tip="Cancel entry" onClick={() => setCancelling(e)} />
                  </RowActions> : !e.cancelled && <span className="faint" style={{ fontSize: 12 }}
                    title={`Entries can be edited or cancelled for ${windowDays} days after the meeting date.`}>Locked</span>}
                </td>
              </tr>
            ))}
            {list.data && !rows.length && <tr><td colSpan={9} className="empty-state">
              {filtered ? 'No entries match your search.' : 'You haven\'t logged any activity yet.'}</td></tr>}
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

export function CancelEntry({ entry, onClose }: { entry: any; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (reason.trim().length < 3) { setErr('Enter a reason for cancelling this entry.'); return; }
    setBusy(true); setErr('');
    try {
      await post(`/activity-entries/${entry.id}/cancel`, { reason: reason.trim() }, entry.version);
      toast(`Entry for ${entry.employeeName} cancelled`);
      qc.invalidateQueries();
      onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal open title="Cancel Entry" onClose={onClose} maxWidth={480} footer={<>
      <button className="btn btn-secondary" onClick={onClose} disabled={busy}>Keep Entry</button>
      <button className="btn btn-danger" onClick={submit} disabled={busy}>{busy ? 'Cancelling…' : 'Cancel Entry'}</button>
    </>}>
      <p className="sub" style={{ marginTop: 0 }}>
        <strong>{entry.employeeName}</strong> · {entry.status}{entry.totalAp ? ` · ${fmtCurrency(entry.totalAp)} AP` : ''}<br />
        {fmtDate(entry.date)} · {entry.locationName}
      </p>
      <p className="sub">The entry will no longer count toward the numbers. It stays listed, marked Cancelled, with your reason.</p>
      <div className="field-group">
        <label htmlFor="cancel-reason">Reason for cancelling</label>
        <textarea id="cancel-reason" maxLength={500} rows={3} placeholder="e.g. Duplicate entry, logged at the wrong location"
          value={reason} onChange={e => { setReason(e.target.value); if (err) setErr(''); }} />
        <span className="hint">{reason.length}/500</span>
      </div>
      <FieldError msg={err} />
    </Modal>
  );
}
