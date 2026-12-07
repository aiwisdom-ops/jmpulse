import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get, getAll, newKey, post } from '../../api/client';
import { useMe } from '../../auth';
import { Shell } from '../../components/Shell';
import { DateInput, Field, FieldError, Loading, Modal, PillTabs, useToast } from '../../components/ui';
import { addDays, fmtDate, isoLocal, parseISO } from '../../lib/format';
import { TargetCell } from '../MyLocations';
import { AgentsCell, Summary, useAction } from './common';

const BADGE: Record<string, [string, string]> = {
  unassigned: ['badge-red', 'Unassigned'], not_worked: ['badge-amber', 'Unworked'], expiring: ['badge-amber', 'Expiring Soon'],
  worked: ['badge-green', 'Active — Worked'], ended: ['badge-gray', 'Window Ended'], disabled: ['badge-gray', 'Disabled'],
};

export default function Assignment() {
  const board = useQuery({ queryKey: ['assignment-board'], queryFn: () => get('/assignments') });
  const regions = useQuery({ queryKey: ['regions'], queryFn: () => get('/regions') });
  const users = useQuery({ queryKey: ['users', 'all'], queryFn: () => getAll('/users') });
  const toast = useToast();
  const [q, setQ] = useState(''); const [region, setRegion] = useState(''); const [agent, setAgent] = useState(''); const [status, setStatus] = useState('all');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [modal, setModal] = useState<string[] | null>(null);
  const items: any[] = board.data?.items || [];
  const rows = items.filter(r => (status === 'all' || r.statusKey === status) && (!region || r.regionId === region) &&
    (!agent || r.assignment?.primaryAgentId === agent || r.assignment?.secondaryAgentId === agent) &&
    (!q || r.name.toLowerCase().includes(q) || r.accountName.toLowerCase().includes(q)));
  const count = (k: string) => items.filter(r => r.statusKey === k).length;
  const field = (users.data || []).filter((u: any) => u.role !== 'admin');

  return (
    <Shell title="Location Assignment">
      <div className="page-header">
        <div><h1>Location Assignment</h1><p className="sub">Assign accounts and locations to agents. Replaces the shared spreadsheet — agents only see what's assigned to them.</p></div>
        <button className="btn btn-primary" onClick={() => checked.size ? setModal([...checked]) : toast('Select one or more locations first, or use Assign on a row.')}>+ Assign Locations</button>
      </div>
      <Summary cards={[['Total Locations', items.length], ['Unassigned', count('unassigned')], ['Unworked (in-window)', count('not_worked')], ['Expiring Soon (≤4 days)', count('expiring')]]} />
      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 220 }}><input type="text" placeholder="Search location or account..." aria-label="Search location or account" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div>
        <div className="field"><label htmlFor="as-region">Region</label><select id="as-region" value={region} onChange={e => setRegion(e.target.value)}><option value="">All Regions</option>
          {(regions.data?.items || []).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
        <div className="field"><label htmlFor="as-agent">Agent</label><select id="as-agent" value={agent} onChange={e => setAgent(e.target.value)}><option value="">All Agents</option>
          {field.map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
        <PillTabs value={status} onChange={setStatus} style={{ margin: 0 }} label="Status"
          options={[['all', 'All'], ['unassigned', 'Unassigned'], ['not_worked', 'Unworked'], ['expiring', 'Expiring Soon'], ['disabled', 'Disabled']]} />
      </div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr>
            <th><input type="checkbox" aria-label="Select all" checked={rows.length > 0 && rows.every(r => r.statusKey === 'disabled' || checked.has(r.id))}
              onChange={e => setChecked(e.target.checked ? new Set(rows.filter(r => r.statusKey !== 'disabled').map(r => r.id)) : new Set())} /></th>
            <th>Location / Account</th><th>Assigned Agents</th><th>Window / Last Visit</th><th>Target</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {board.isLoading && <tr><td colSpan={7}><Loading /></td></tr>}
            {rows.map(r => (
              <tr key={r.id}>
                <td><input type="checkbox" aria-label={`Select ${r.name}`} disabled={r.statusKey === 'disabled'} checked={checked.has(r.id)}
                  onChange={e => { const n = new Set(checked); e.target.checked ? n.add(r.id) : n.delete(r.id); setChecked(n); }} /></td>
                <td><strong>{r.name}</strong><div className="muted" style={{ fontSize: 12.5 }}>{r.name.startsWith(r.accountName) ? '' : r.accountName + ' · '}{r.regionName}</div></td>
                <td><AgentsCell a={r.assignment} />
                  {r.assignment?.notes && <div className="faint" style={{ fontSize: 12, marginTop: 4, maxWidth: 260, whiteSpace: 'pre-wrap' }} title={r.assignment.notes}>
                    Note: {r.assignment.notes.length > 80 ? r.assignment.notes.slice(0, 80) + '…' : r.assignment.notes}</div>}</td>
                <td className="mono muted" style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>{r.assignment ? <>{fmtDate(r.assignment.startDate)} –<br />{fmtDate(r.assignment.endDate)}</> : '—'}
                  <div className="faint" style={{ marginTop: 3 }}>Last visit: {r.activity?.lastVisit ? fmtDate(r.activity.lastVisit) : 'never'}</div></td>
                <td>{r.assignment ? <TargetCell p={r.activity?.progress} /> : <span className="faint">—</span>}</td>
                <td><span className={'badge ' + BADGE[r.statusKey][0]}>{BADGE[r.statusKey][1]}</span></td>
                <td>{r.statusKey === 'disabled' ? <span className="faint" style={{ fontSize: 12 }}>Enable in Locations</span>
                  : <button className="btn btn-secondary btn-sm" onClick={() => setModal([r.id])}>{r.assignment ? 'Reassign' : 'Assign'}</button>}</td>
              </tr>
            ))}
            {board.data && !rows.length && <tr><td colSpan={7} className="empty-state">No locations match your filters.</td></tr>}
          </tbody>
        </table>
      </div></div>
      {modal && <AssignModal ids={modal} items={items} agents={field.filter((u: any) => u.status === 'Active')} onClose={() => setModal(null)} onDone={() => { setModal(null); setChecked(new Set()); }} />}
    </Shell>
  );
}

function AssignModal({ ids, items, agents, onClose, onDone }: { ids: string[]; items: any[]; agents: any[]; onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const run = useAction();
  const key = useMemo(newKey, []);
  const single = ids.length === 1 ? items.find(i => i.id === ids[0]) : null;
  const active = (id?: string | null) => !!id && agents.some(a => a.id === id);
  const [f, setF] = useState({
    primary: single && active(single.assignment?.primaryAgentId) ? single.assignment.primaryAgentId : agents[0]?.id || '',
    secondary: single && active(single.assignment?.secondaryAgentId) ? single.assignment.secondaryAgentId : '',
    start: me.today, end: isoLocal(addDays(parseISO(me.today), 21)),
    targetAp: single?.assignment?.targetAp ? String(single.assignment.targetAp) : '', targetEn: single?.assignment?.targetEnrollments ? String(single.assignment.targetEnrollments) : '',
    notes: single?.assignment?.notes || '',
  });
  const [err, setErr] = useState('');
  const save = async () => {
    if (f.secondary && f.secondary === f.primary) return setErr('Primary and secondary agent must be different people.');
    const body = { locationIds: ids, primaryAgentId: f.primary, secondaryAgentId: f.secondary || null, startDate: f.start, endDate: f.end,
      targetAp: f.targetAp ? Number(f.targetAp) : null, targetEnrollments: f.targetEn ? Number(f.targetEn) : null,
      // On a bulk assign, a blank box keeps each location's existing notes.
      notes: single || f.notes.trim() ? f.notes : null };
    const r = await run(() => post('/assignments', body, null, key), ids.length > 1 ? `${ids.length} locations assigned` : 'Location assigned', { onError: e => { setErr(e.message); return true; } });
    if (r) onDone();
  };
  const names = ids.map(id => items.find(i => i.id === id)?.name).join(', ');
  return (
    <Modal open title={ids.length > 1 ? `Assign ${ids.length} Locations` : 'Assign Location'} onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Confirm Assignment</button></>}>
      <div className="field-group"><label>Location(s)</label><div className="faint" style={{ fontSize: 13 }}>{names}</div></div>
      <div className="form-grid">
        <Field label="Primary Agent" htmlFor="m-agent"><select id="m-agent" value={f.primary} onChange={e => setF({ ...f, primary: e.target.value, secondary: f.secondary === e.target.value ? '' : f.secondary })}>
          {agents.map(u => <option key={u.id} value={u.id}>{u.name} — {u.regionName}</option>)}</select></Field>
        <Field label={<>Secondary Agent <span className="hint">(optional)</span></>} htmlFor="m-agent2"><select id="m-agent2" value={f.secondary} onChange={e => setF({ ...f, secondary: e.target.value })}>
          <option value="">— None —</option>{agents.filter(u => u.id !== f.primary).map(u => <option key={u.id} value={u.id}>{u.name} — {u.regionName}</option>)}</select></Field>
      </div>
      <p className="hint">{single ? 'Both agents see this location and can log activity there. The primary agent owns it; both count toward its target.'
        : `Applies to each of the ${ids.length} selected locations. Choosing "None" removes any existing secondary agent.`}</p>
      <div className="form-grid">
        <Field label="Start Date" htmlFor="m-start"><DateInput id="m-start" value={f.start} onChange={v => setF({ ...f, start: v, end: v ? isoLocal(addDays(parseISO(v), 21)) : f.end })} /></Field>
        <Field label="End Date" htmlFor="m-end"><DateInput id="m-end" min={f.start} value={f.end} onChange={v => setF({ ...f, end: v })} /></Field>
      </div>
      <p className="hint">Default assignment period is 3 weeks — adjust as needed for this location or campaign.</p>
      <div className="form-grid" style={{ marginTop: 16 }}>
        <Field label="Target AP ($)" htmlFor="m-tap"><input type="number" id="m-tap" min={1} step={1} placeholder="e.g. 8000" value={f.targetAp} onChange={e => setF({ ...f, targetAp: e.target.value })} /></Field>
        <Field label="Target Enrollments" htmlFor="m-ten"><input type="number" id="m-ten" min={1} step={1} placeholder="e.g. 12" value={f.targetEn} onChange={e => setF({ ...f, targetEn: e.target.value })} /></Field>
      </div>
      <p className="hint">{single ? "Optional. Agent's progress toward this target shows on Location Assignment and on their My Locations page."
        : `Optional. Applies to each of the ${ids.length} selected locations. Leave blank to keep each location's current target.`}</p>
      <Field label={<>Notes for the Agent(s) <span className="hint">(optional)</span></>} htmlFor="m-notes">
        <textarea id="m-notes" maxLength={4000} placeholder="What the agents should know before visiting: who to ask for, best times, products to focus on…"
          value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></Field>
      <p className="hint">{single ? 'The assigned agents see these notes on their My Locations page.'
        : `Applies to each of the ${ids.length} selected locations. Leave blank to keep each location's current notes.`}</p>
      <FieldError msg={err} />
    </Modal>
  );
}
