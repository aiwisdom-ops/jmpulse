import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post } from '../api/client';
import { useMe } from '../auth';
import { Shell } from '../components/Shell';
import { Field, FieldError, Loading, Modal, PillTabs, Segmented, useToast } from '../components/ui';
import { fmtCurrency, fmtDate, fmtNumber, mapsUrl } from '../lib/format';

export const LOCATION_STATUSES = ['Not Started', 'Scheduled', 'Contacted', 'Follow Up', 'No Vendor'];
const LOC_STATUS_BADGE: Record<string, string> = { Scheduled: 'badge-green', Contacted: 'badge-blue', 'Follow Up': 'badge-amber', 'No Vendor': 'badge-red', 'Not Started': 'badge-gray' };
const LOC_STATUS_HINT: Record<string, string> = {
  'Not Started': "You haven't reached out to this location yet.",
  Contacted: "You've reached the site contact but nothing is booked.",
  Scheduled: 'An enrollment or meeting date is booked.',
  'Follow Up': 'Waiting on the site, or you need to check back.',
  'No Vendor': "The site has no payroll deduction / benefits vendor set up, so enrollment can't go ahead yet.",
};
const PROSPECT_STATUSES = ['Contacted', 'Appointment Set', 'Appointment Follow-up', 'Enrollment Scheduled', 'Enrollment Completed'];
const P_BADGE: Record<string, string> = { 'Appointment Set': 'badge-blue', 'Enrollment Scheduled': 'badge-purple', 'Enrollment Completed': 'badge-green', 'Appointment Follow-up': 'badge-amber', Contacted: 'badge-gray' };
const REVIEW_BADGE: Record<string, string> = { Pending: 'badge-amber', Confirmed: 'badge-green', Rejected: 'badge-red' };
const REVIEW_HINT: Record<string, string> = {
  Pending: 'Waiting for an admin to confirm this group.',
  Confirmed: 'An admin confirmed this group. It is now a location on the Referral account, under Assigned Locations.',
  Rejected: 'An admin rejected this group.',
};
const ACTIVITY: Record<string, [string, string]> = {
  not_worked: ['badge-red', 'Not Worked'], expiring: ['badge-amber', 'Expiring Soon'], worked: ['badge-green', 'Worked'], ended: ['badge-gray', 'Window Ended'],
};

export function TargetCell({ p }: { p: any }) {
  if (!p?.hasTarget) return <span className="faint">No target</span>;
  const bar = (label: string, actual: number, target: number, fmt: (n: number) => string) => {
    const pct = Math.min(1, actual / target);
    return (
      <div className="target-line">
        <div className="target-line-head"><span className="muted">{label}</span><span className="mono"><strong>{fmt(actual)}</strong> / {fmt(target)}</span></div>
        <div className="progress-track sm"><div className={'progress-fill' + (pct >= 1 ? ' over' : '')} style={{ width: pct * 100 + '%' }} /></div>
      </div>
    );
  };
  return <div className="target-cell">
    {p.targetAp != null && bar('AP', p.ap, p.targetAp, fmtCurrency)}
    {p.targetEnrollments != null && bar('Enrolled', p.enrollments, p.targetEnrollments, fmtNumber)}
  </div>;
}

export default function MyLocations() {
  const me = useMe();
  const [sp, setSp] = useSearchParams();
  const view = sp.get('view') === 'prospects' ? 'prospects' : 'locations';
  const locs = useQuery({ queryKey: ['my-locations'], queryFn: () => get('/locations/mine') });
  const [pScope, setPScope] = useState<'mine' | 'team'>('mine');
  const prospects = useQuery({ queryKey: ['prospects', pScope], queryFn: () => get('/prospects?scope=' + pScope) });
  const [statusFilter, setStatusFilter] = useState('all');
  const [locStatus, setLocStatus] = useState('');
  const [q, setQ] = useState('');
  const [pq, setPq] = useState('');
  const [pStatus, setPStatus] = useState('');
  const [editLoc, setEditLoc] = useState<any>(null);
  const [editP, setEditP] = useState<any>(undefined);

  const rows = (locs.data?.items || []).filter((r: any) =>
    (statusFilter === 'all' || r.activity.badge === statusFilter) && (!locStatus || r.locationStatus === locStatus) &&
    (!q || r.name.toLowerCase().includes(q) || r.accountName.toLowerCase().includes(q)));
  const prows = (prospects.data?.items || []).filter((p: any) => (!pStatus || p.status === pStatus) &&
    (!pq || p.business.toLowerCase().includes(pq) || (p.contactName || '').toLowerCase().includes(pq)));
  const teamView = me.role === 'team_leader' && pScope === 'team';

  return (
    <Shell title="My Locations">
      <div className="page-header">
        <div><h1>My Locations</h1>
          <p className="sub">Your assigned locations, plus the businesses you're prospecting. Update a location's status as you work it.</p></div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-secondary" onClick={() => setEditP(null)}>+ New Group</button>
          <Link to="/log-activity" className="btn btn-primary">+ Log Activity</Link>
        </div>
      </div>

      <PillTabs value={view} onChange={v => setSp(v === 'prospects' ? { view: 'prospects' } : {})} style={{ marginBottom: 14 }} label="View"
        options={[['locations', <>Assigned Locations ({locs.data?.items.length ?? '…'})</>], ['prospects', <>Group Prospects ({prospects.data?.mineCount ?? '…'})</>]]} />

      {view === 'locations' ? <>
        <div className="filter-bar">
          <div className="search-input" style={{ flex: 1, minWidth: 220 }}>
            <input type="text" placeholder="Search location or account…" aria-label="Search location or account" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div>
          <div className="field"><label htmlFor="f-locstatus">Location Status</label>
            <select id="f-locstatus" value={locStatus} onChange={e => setLocStatus(e.target.value)}><option value="">All Statuses</option>{LOCATION_STATUSES.map(s => <option key={s}>{s}</option>)}</select></div>
          <PillTabs value={statusFilter} onChange={setStatusFilter} style={{ margin: 0 }} label="Activity filter"
            options={[['all', 'All'], ['worked', 'Worked'], ['not_worked', 'Not Worked'], ['expiring', 'Expiring Soon']]} />
        </div>
        <div className="card"><div className="table-wrap">
          <table>
            <thead><tr><th>Location / Account</th><th>My Role</th><th>Window</th><th>Activity</th><th>Target</th><th>Location Status</th></tr></thead>
            <tbody>
              {locs.isLoading && <tr><td colSpan={6}><Loading /></td></tr>}
              {rows.map((r: any) => (
                <tr key={r.id}>
                  <td><strong>{r.name}</strong><div className="muted" style={{ fontSize: 12.5 }}>{r.accountName}</div>
                    {r.address && <div className="loc-addr">{r.address} · <a href={mapsUrl(r.address)} target="_blank" rel="noopener noreferrer">Directions ↗</a></div>}
                    {r.assignment.notes && <div style={{ fontSize: 12.5, marginTop: 6, padding: '6px 8px', borderLeft: '3px solid var(--accent)', background: 'var(--accent-bg)', borderRadius: 4, whiteSpace: 'pre-wrap' }}>
                      <strong>Note from admin:</strong> {r.assignment.notes}</div>}</td>
                  <td><span className={'badge ' + (r.myRole === 'primary' ? 'badge-blue' : 'badge-gray')}>{r.myRole === 'primary' ? 'Primary' : 'Secondary'}</span>
                    {r.partnerName && <div className="muted" style={{ fontSize: 12, marginTop: 4, whiteSpace: 'nowrap' }}>with {r.partnerName}</div>}</td>
                  <td className="mono muted" style={{ fontSize: 12.5 }}>{fmtDate(r.assignment.startDate)} –<br />{fmtDate(r.assignment.endDate)}</td>
                  <td style={{ fontSize: 12.5 }}><span className={'badge ' + ACTIVITY[r.activity.badge][0]}>{ACTIVITY[r.activity.badge][1]}</span>
                    <div className="muted" style={{ marginTop: 4 }}>{r.activity.seen} seen · {fmtCurrency(r.activity.ap)} AP</div>
                    <div className="faint">Last visit: {r.activity.lastVisit ? fmtDate(r.activity.lastVisit) : 'never'}</div></td>
                  <td><TargetCell p={r.activity.progress} /></td>
                  <td><div className="status-cell"><span className={'badge ' + (LOC_STATUS_BADGE[r.locationStatus] || 'badge-gray')}>{r.locationStatus}</span>
                    <button className="btn btn-secondary btn-sm" onClick={() => setEditLoc(r)}>Update</button></div></td>
                </tr>
              ))}
              {locs.data && !rows.length && <tr><td colSpan={6} className="empty-state">{locs.data.items.length ? 'No locations match your filters.' : 'No locations are assigned to you yet.'}</td></tr>}
            </tbody>
          </table>
        </div></div>
      </> : <>
        <div className="filter-bar">
          <div className="search-input" style={{ flex: 1, minWidth: 220 }}>
            <input type="text" placeholder="Search business or contact…" aria-label="Search business or contact" value={pq} onChange={e => setPq(e.target.value.toLowerCase())} /></div>
          <div className="field"><label htmlFor="f-pstatus">Status</label>
            <select id="f-pstatus" value={pStatus} onChange={e => setPStatus(e.target.value)}><option value="">All Statuses</option>{PROSPECT_STATUSES.map(s => <option key={s}>{s}</option>)}</select></div>
          {me.role === 'team_leader' && <div className="field"><label htmlFor="f-powner">Show</label>
            <select id="f-powner" value={pScope} onChange={e => setPScope(e.target.value as any)}><option value="mine">My prospects</option><option value="team">My team's prospects</option></select></div>}
        </div>
        <div className="card"><div className="table-wrap">
          <table>
            <thead><tr><th>Business</th><th>Point of Contact</th><th>Payment</th><th>Status</th>{teamView && <th>Agent</th>}<th></th></tr></thead>
            <tbody>
              {prows.map((p: any) => (
                <tr key={p.id}>
                  <td><strong>{p.business}</strong>
                    <div className="muted" style={{ fontSize: 12.5 }}>{p.employees ? p.employees + ' employees' : 'Employees not set'}{p.location ? ' · ' + p.location : ''}</div>
                    {p.notes && <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>{p.notes}</div>}</td>
                  <td style={{ fontSize: 13 }}>{p.contactName}{p.contactTitle && <span className="muted"> · {p.contactTitle}</span>}
                    <div className="muted" style={{ fontSize: 12 }}>{[p.phone, p.email].filter(Boolean).join(' · ')}</div></td>
                  <td style={{ fontSize: 12.5 }}>{p.paymentMethod}</td>
                  <td><span className={'badge ' + (P_BADGE[p.status] || 'badge-gray')}>{p.status}</span>
                    <div style={{ marginTop: 4 }}><span className={'badge ' + (REVIEW_BADGE[p.reviewStatus] || 'badge-gray')} title={REVIEW_HINT[p.reviewStatus]}>{p.reviewStatus === 'Pending' ? 'Pending Review' : p.reviewStatus}</span></div>
                    {p.reviewStatus === 'Rejected' && p.reviewNote && <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>Reason: {p.reviewNote}</div>}
                    <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>Updated {fmtDate(p.updatedAt)}</div></td>
                  {teamView && <td className="muted">{p.agentName}</td>}
                  <td>{p.agentId === me.user.id && <button className="btn btn-secondary btn-sm" onClick={() => setEditP(p)}>Edit</button>}</td>
                </tr>
              ))}
              {prospects.data && !prows.length && <tr><td colSpan={6} className="empty-state">{prospects.data.items.length ? 'No groups match your filters.' : 'No group prospects yet. Use “+ New Group” to add a business you\'re prospecting.'}</td></tr>}
            </tbody>
          </table>
        </div></div>
      </>}

      <LocationModal loc={editLoc} onClose={() => setEditLoc(null)} />
      <ProspectModal p={editP} onClose={() => setEditP(undefined)} onSaved={() => setSp({ view: 'prospects' })} />
    </Shell>
  );
}

function LocationModal({ loc, onClose }: { loc: any; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState('');
  useEffect(() => { if (loc) { setF({ locationStatus: loc.locationStatus, address: loc.address || '', contactName: loc.contactName || '', contactPhone: loc.contactPhone || '', locationNotes: loc.locationNotes || '' }); setErr(''); } }, [loc]);
  const save = async () => {
    try {
      await patch(`/locations/${loc.id}/field-details`, f, loc.version);
      qc.invalidateQueries({ queryKey: ['my-locations'] });
      onClose(); toast(`${loc.name} — ${f.locationStatus}`);
    } catch (e: any) { setErr(e.code === 'STALE_VERSION' ? 'Someone else updated this location. Close and reopen to see the latest.' : e.message); }
  };
  return (
    <Modal open={!!loc} title={loc?.name || ''} onClose={onClose} wide
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Save</button></>}>
      <p className="sub">{loc?.accountName} · {loc?.regionName}</p>
      {loc?.assignment?.notes && <div className="field-group"><label>Note from your administrator</label>
        <div style={{ fontSize: 13.5, padding: '8px 10px', borderLeft: '3px solid var(--accent)', background: 'var(--accent-bg)', borderRadius: 4, whiteSpace: 'pre-wrap' }}>{loc.assignment.notes}</div></div>}
      {(loc?.contactEmail || loc?.totalStaff != null) && <p className="muted" style={{ fontSize: 13 }}>
        {[loc.contactEmail && 'Email: ' + loc.contactEmail, loc.totalStaff != null && loc.totalStaff + ' employees'].filter(Boolean).join(' · ')}</p>}
      <Field label="Location Status" htmlFor="loc-status" hint={LOC_STATUS_HINT[f.locationStatus]}>
        <select id="loc-status" value={f.locationStatus || ''} onChange={e => setF({ ...f, locationStatus: e.target.value })}>{LOCATION_STATUSES.map(s => <option key={s}>{s}</option>)}</select></Field>
      <Field label="Address" htmlFor="loc-address" hint={f.address ? <a href={mapsUrl(f.address)} target="_blank" rel="noopener noreferrer">Directions ↗</a> : undefined}>
        <input type="text" id="loc-address" placeholder="Street, city, FL" value={f.address || ''} onChange={e => setF({ ...f, address: e.target.value })} /></Field>
      <div className="form-grid">
        <Field label="Site Contact" htmlFor="loc-contact"><input type="text" id="loc-contact" placeholder="Name" value={f.contactName || ''} onChange={e => setF({ ...f, contactName: e.target.value })} /></Field>
        <Field label="Contact Phone" htmlFor="loc-phone"><input type="tel" id="loc-phone" placeholder="(954) 555-0100" value={f.contactPhone || ''} onChange={e => setF({ ...f, contactPhone: e.target.value })} /></Field>
      </div>
      <Field label="Notes" htmlFor="loc-notes"><textarea id="loc-notes" placeholder="Lunch times, who opens the door, room setup…" value={f.locationNotes || ''} onChange={e => setF({ ...f, locationNotes: e.target.value })} /></Field>
      <span className="hint">The location name, account and assignment are managed by your administrator.</span>
      <FieldError msg={err} />
    </Modal>
  );
}

function ProspectModal({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const open = p !== undefined;
  const empty = { business: '', employees: '', contactName: '', contactTitle: '', phone: '', email: '', location: '', paymentMethod: 'Payroll', status: 'Contacted', notes: '' };
  const [f, setF] = useState<any>(empty);
  const [err, setErr] = useState('');
  useEffect(() => { if (open) { setF(p ? { ...empty, ...p, employees: p.employees ?? '' } : empty); setErr(''); } }, [p]); // eslint-disable-line
  const s = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const emp = String(f.employees).trim();
    if (emp && (!/^\d+$/.test(emp) || Number(emp) < 1)) { setErr('Number of employees must be a whole number.'); return; }
    const body = { ...f, employees: emp ? Number(emp) : null };
    try {
      if (p) await patch(`/prospects/${p.id}`, body, p.version); else await post('/prospects', body);
      qc.invalidateQueries({ queryKey: ['prospects'] });
      onClose(); onSaved(); toast((p ? 'Updated ' : 'Added ') + f.business);
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal open={open} title={p ? 'Edit Group' : 'New Group'} onClose={onClose} wide
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Save Group</button></>}>
      <div className="form-grid">
        <Field label="Business Name" htmlFor="p-business"><input type="text" id="p-business" placeholder="e.g. Gulfstream Marine Services" value={f.business} onChange={s('business')} /></Field>
        <Field label="Number of Employees" htmlFor="p-employees"><input type="number" id="p-employees" min={1} step={1} placeholder="e.g. 45" value={f.employees} onChange={s('employees')} /></Field>
        <Field label="Point of Contact" htmlFor="p-contact"><input type="text" id="p-contact" placeholder="Full name" value={f.contactName} onChange={s('contactName')} /></Field>
        <Field label="Contact Title" htmlFor="p-ctitle"><input type="text" id="p-ctitle" placeholder="e.g. HR Manager" value={f.contactTitle || ''} onChange={s('contactTitle')} /></Field>
        <Field label="Phone Number" htmlFor="p-phone"><input type="tel" id="p-phone" placeholder="(305) 555-0100" value={f.phone || ''} onChange={s('phone')} /></Field>
        <Field label="Email" htmlFor="p-email"><input type="text" id="p-email" placeholder="name@company.com" value={f.email || ''} onChange={s('email')} /></Field>
        <Field label="Location" htmlFor="p-location" span2><input type="text" id="p-location" placeholder="Street address, city, FL" value={f.location || ''} onChange={s('location')} /></Field>
        <Field label="Payment Method"><Segmented className="seg-inline" label="Payment method" value={f.paymentMethod} onChange={v => setF({ ...f, paymentMethod: v })} options={[['Payroll', 'Payroll'], ['Direct Bank Draft', 'Direct Bank Draft']]} /></Field>
        <Field label="Status" htmlFor="p-status"><select id="p-status" value={f.status} onChange={s('status')}>{PROSPECT_STATUSES.map(x => <option key={x}>{x}</option>)}</select></Field>
        <Field label="Notes" htmlFor="p-notes" span2><textarea id="p-notes" placeholder="Prospecting notes and relevant details" value={f.notes || ''} onChange={s('notes')} /></Field>
      </div>
      <span className="hint">Required: business name, point of contact, and a phone number or email.</span>
      <FieldError msg={err} />
    </Modal>
  );
}
