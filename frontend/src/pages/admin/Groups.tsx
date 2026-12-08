import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { Field, FieldError, Loading, Modal, PillTabs } from '../../components/ui';
import { fmtDate } from '../../lib/format';
import { Summary, useAction } from './common';

export const REVIEW_BADGE: Record<string, string> = { Pending: 'badge-amber', Confirmed: 'badge-green', Rejected: 'badge-red' };
type Status = 'all' | 'Pending' | 'Confirmed' | 'Rejected';

export default function Groups() {
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => get('/groups') });
  const [status, setStatus] = useState<Status>('all');
  const [q, setQ] = useState('');
  const [confirming, setConfirming] = useState<any>(null);
  const [rejecting, setRejecting] = useState<any>(null);
  const all: any[] = groups.data?.items || [];
  const counts = groups.data?.counts || { Pending: 0, Confirmed: 0, Rejected: 0 };
  const rows = all.filter(g => (status === 'all' || g.reviewStatus === status) &&
    (!q || [g.business, g.contactName, g.agentName].some(v => (v || '').toLowerCase().includes(q))));

  return (
    <Shell title="Groups">
      <div className="page-header">
        <div><h1>Groups</h1><p className="sub">New groups added by agents. Confirm a group to add it as a location on the Referral account, assigned to the agent who added it, or reject it.</p></div>
      </div>
      <Summary cards={[['Pending Review', counts.Pending], ['Confirmed', counts.Confirmed], ['Rejected', counts.Rejected]]} />
      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 220 }}>
          <input type="text" placeholder="Search business, contact or agent…" aria-label="Search business, contact or agent" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div>
        <PillTabs value={status} onChange={setStatus} style={{ margin: 0 }} label="Review status"
          options={[['all', 'All'], ['Pending', `Pending (${counts.Pending})`], ['Confirmed', 'Confirmed'], ['Rejected', 'Rejected']]} />
      </div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Group</th><th>Point of Contact</th><th>Added By</th><th>Review</th><th></th></tr></thead>
          <tbody>
            {groups.isLoading && <tr><td colSpan={5}><Loading /></td></tr>}
            {rows.map(g => (
              <tr key={g.id}>
                <td><strong>{g.business}</strong>
                  <div className="muted" style={{ fontSize: 12.5 }}>{g.employees ? g.employees + ' employees' : 'Employees not set'} · {g.paymentMethod}</div>
                  {g.location && <div className="muted" style={{ fontSize: 12.5 }}>{g.location}</div>}
                  {g.notes && <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>{g.notes}</div>}</td>
                <td style={{ fontSize: 13 }}>{g.contactName}{g.contactTitle && <span className="muted"> · {g.contactTitle}</span>}
                  <div className="muted" style={{ fontSize: 12 }}>{[g.phone, g.email].filter(Boolean).join(' · ')}</div></td>
                <td style={{ fontSize: 13 }}><strong>{g.agentName}</strong>{g.agentStatus === 'Disabled' && <> <span className="badge badge-gray">Disabled</span></>}
                  <div className="muted" style={{ fontSize: 12 }}>{g.teamName || '—'}</div>
                  <div className="faint" style={{ fontSize: 11.5 }}>Added {fmtDate(g.createdAt)} · {g.status}</div></td>
                <td style={{ fontSize: 12.5 }}><span className={'badge ' + REVIEW_BADGE[g.reviewStatus]}>{g.reviewStatus}</span>
                  {g.reviewStatus !== 'Pending' && <div className="faint" style={{ marginTop: 4 }}>by {g.reviewedByName || '—'} on {fmtDate(g.reviewedAt)}</div>}
                  {g.reviewStatus === 'Confirmed' && g.locationName && <div className="muted" style={{ marginTop: 2 }}>Location: {g.locationName} ({g.accountName})</div>}
                  {g.reviewStatus === 'Rejected' && g.reviewNote && <div className="muted" style={{ marginTop: 2 }}>Reason: {g.reviewNote}</div>}</td>
                <td><div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  {g.reviewStatus !== 'Confirmed' && <button className="btn btn-primary btn-sm" onClick={() => setConfirming(g)}>Confirm</button>}
                  {g.reviewStatus === 'Pending' && <button className="btn btn-secondary btn-sm" onClick={() => setRejecting(g)}>Reject</button>}
                </div></td>
              </tr>
            ))}
            {groups.data && !rows.length && <tr><td colSpan={5} className="empty-state">{all.length ? 'No groups match your filters.' : 'No groups yet. Groups agents add from My Locations appear here.'}</td></tr>}
          </tbody>
        </table>
      </div></div>
      {confirming && <ConfirmModal g={confirming} onClose={() => setConfirming(null)} />}
      {rejecting && <RejectModal g={rejecting} onClose={() => setRejecting(null)} />}
    </Shell>
  );
}

function ConfirmModal({ g, onClose }: { g: any; onClose: () => void }) {
  const run = useAction();
  const [name, setName] = useState(g.business);
  const [err, setErr] = useState('');
  const canAssign = g.agentStatus === 'Active';
  const save = async () => {
    const r = await run(() => post(`/groups/${g.id}/confirm`, { locationName: name }, g.version),
      (res: any) => `${g.business} confirmed and added as a location${res.assigned ? `, assigned to ${g.agentName}` : ''}`,
      { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open title={`Confirm ${g.business}`} onClose={onClose} maxWidth={500}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Confirm Group</button></>}>
      <p className="sub">This adds the group as a location on the <strong>Referral</strong> account, with its address, contact and notes.
        {canAssign ? <> The location is assigned to <strong>{g.agentName}</strong> for the default assignment window.</>
          : <> {g.agentName} is disabled, so the location stays unassigned; assign it on Location Assignment.</>}</p>
      <Field label="Location Name" htmlFor="g-name" hint="Change it if the Referral account already has a location with this name.">
        <input type="text" id="g-name" maxLength={200} value={name} onChange={e => setName(e.target.value)} /></Field>
      <FieldError msg={err} />
    </Modal>
  );
}

function RejectModal({ g, onClose }: { g: any; onClose: () => void }) {
  const run = useAction();
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const save = async () => {
    const r = await run(() => post(`/groups/${g.id}/reject`, { reason }, g.version), `${g.business} rejected`,
      { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open title={`Reject ${g.business}?`} onClose={onClose} maxWidth={500}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-danger" onClick={save}>Reject Group</button></>}>
      <p className="sub">{g.agentName} will see the group as Rejected on My Locations, with your reason.</p>
      <Field label="Reason (optional)" htmlFor="g-reason"><textarea id="g-reason" maxLength={1000} placeholder="e.g. Already an existing account" value={reason} onChange={e => setReason(e.target.value)} /></Field>
      <FieldError msg={err} />
    </Modal>
  );
}
