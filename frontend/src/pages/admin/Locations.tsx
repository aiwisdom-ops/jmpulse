import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { del, get, getAll, patch, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { Field, FieldError, IconAction, Loading, Modal, PillTabs, RowActions, useConfirm, useToast } from '../../components/ui';
import { AgentsCell, StatusBadge, Summary, useAction } from './common';

export default function Locations() {
  const locs = useQuery({ queryKey: ['locations-all'], queryFn: () => getAll('/locations') });
  const accounts = useQuery({ queryKey: ['accounts-all'], queryFn: () => getAll('/accounts') });
  const summary = useQuery({ queryKey: ['accounts-summary'], queryFn: () => get('/accounts/summary') });
  const run = useAction(); const confirm = useConfirm(); const toast = useToast();
  const [q, setQ] = useState(''); const [acc, setAcc] = useState(''); const [status, setStatus] = useState('all');
  const [edit, setEdit] = useState<any>(undefined);   // null = adding, a location = editing
  const rows = (locs.data || []).filter((l: any) => (!acc || l.accountId === acc) && (status === 'all' || l.status.toLowerCase() === status) && (!q || l.name.toLowerCase().includes(q)));

  const toggle = async (l: any) => {
    if (l.status === 'Active') {
      if (await confirm({ title: `Disable ${l.name}?`, danger: true, confirmLabel: 'Disable', body: `This location will be hidden from activity entry.${l.assignment ? ' It will be unassigned from its current agents.' : ''}` }))
        run(() => post(`/locations/${l.id}/disable`, {}, l.version), `${l.name} disabled`);
    } else run(() => post(`/locations/${l.id}/enable`, {}, l.version), `${l.name} re-enabled — assign it from Location Assignment`);
  };
  const remove = async (l: any) => {
    if (await confirm({ title: `Delete ${l.name}?`, danger: true, confirmLabel: 'Delete', body: 'This permanently deletes the location. This cannot be undone.' }))
      run(() => del(`/locations/${l.id}`, l.version), `${l.name} deleted`);
  };
  const active = (accounts.data || []).filter((a: any) => a.status === 'Active');

  return (
    <Shell title="Locations">
      <div className="page-header">
        <div><h1>Locations</h1><p className="sub">Create, edit, disable, or delete individual locations under your accounts.</p></div>
        <button className="btn btn-primary" onClick={() => active.length ? setEdit(null) : toast('Add an active account first, from the Accounts page.')}>+ Add Location</button>
      </div>
      {summary.data && <Summary cards={[['Total Locations', summary.data.locations], ['Active', summary.data.activeLocations], ['Disabled', summary.data.disabledLocations], ['Unassigned', summary.data.unassignedLocations]]} />}
      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 200 }}><input type="text" placeholder="Search locations..." aria-label="Search locations" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div>
        <div className="field"><label htmlFor="loc-acc">Account</label><select id="loc-acc" value={acc} onChange={e => setAcc(e.target.value)}><option value="">All Accounts</option>
          {(accounts.data || []).map((a: any) => <option key={a.id} value={a.id}>{a.name}{a.status === 'Disabled' ? ' (Disabled)' : ''}</option>)}</select></div>
        <PillTabs value={status} onChange={setStatus} style={{ margin: 0 }} label="Status" options={[['all', 'All'], ['active', 'Active'], ['disabled', 'Disabled']]} />
      </div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Location</th><th>Point of Contact</th><th>Account</th><th>Region</th><th>Assigned Agents</th><th>Status</th><th style={{ width: 1 }}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {locs.isLoading && <tr><td colSpan={7}><Loading /></td></tr>}
            {rows.map((l: any) => (
              <tr key={l.id}>
                <td className="wrap-cell"><strong>{l.name}</strong>{l.districtZone && <div className="faint" style={{ fontSize: 12 }}>Zone {l.districtZone}{l.externalRef ? ' · #' + l.externalRef : ''}</div>}
                  {l.address && <div className="muted" style={{ fontSize: 12 }}>{l.address}</div>}
                  {l.totalStaff != null && <div className="faint" style={{ fontSize: 12 }}>{l.totalStaff} employee{l.totalStaff === 1 ? '' : 's'}</div>}</td>
                <td className="wrap-cell" style={{ fontSize: 13 }}>{l.contactName || (!l.contactPhone && !l.contactEmail && <span className="faint">—</span>)}
                  {l.contactPhone && <div className="muted" style={{ fontSize: 12 }}>{l.contactPhone}</div>}
                  {l.contactEmail && <div className="muted" style={{ fontSize: 12 }}>{l.contactEmail}</div>}</td>
                <td className="muted">{l.accountName}</td><td className="muted">{l.regionName}</td>
                <td><AgentsCell a={l.assignment} empty="— Unassigned —" /></td><td><StatusBadge s={l.status} /></td>
                <td><RowActions>
                  <IconAction icon="edit" tip="Edit location" label={`Edit ${l.name}`} onClick={() => setEdit(l)} />
                  {l.status === 'Active'
                    ? <IconAction icon="ban" tone="danger" tip="Disable location" label={`Disable ${l.name}`} onClick={() => toggle(l)} />
                    : <IconAction icon="power" tone="ok" tip="Enable location" label={`Enable ${l.name}`} onClick={() => toggle(l)} />}
                  <IconAction icon="trash" tone="danger" tip="Delete location" label={`Delete ${l.name}`} onClick={() => remove(l)} />
                </RowActions></td>
              </tr>
            ))}
            {locs.data && !rows.length && <tr><td colSpan={7} className="empty-state">No locations match your filters.</td></tr>}
          </tbody>
        </table>
      </div></div>
      {edit !== undefined && <LocationModal loc={edit} accounts={active} onClose={() => setEdit(undefined)} />}
    </Shell>
  );
}

function LocationModal({ loc, accounts, onClose }: { loc: any | null; accounts: any[]; onClose: () => void }) {
  const run = useAction();
  const [f, setF] = useState({
    accountId: loc?.accountId || accounts[0]?.id || '', name: loc?.name || '', address: loc?.address || '',
    contactName: loc?.contactName || '', contactPhone: loc?.contactPhone || '', contactEmail: loc?.contactEmail || '',
    totalStaff: loc?.totalStaff != null ? String(loc.totalStaff) : '',
  });
  const [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setErr('');
    if (!f.name.trim() || !f.accountId) return setErr('Location name and account are required.');
    if (f.contactEmail.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.contactEmail.trim())) return setErr('Enter a valid email address for the contact.');
    const staff = f.totalStaff.trim();
    if (staff && !/^\d+$/.test(staff)) return setErr('Number of employees must be a whole number.');
    const { accountId, ...details } = f;
    const body = { ...details, totalStaff: staff ? Number(staff) : null };
    const acc = accounts.find(a => a.id === accountId);
    const r = loc
      ? await run(() => patch(`/locations/${loc.id}`, body, loc.version), `${f.name.trim()} updated`, { onError: e => { setErr(e.message); return true; } })
      : await run(() => post('/locations', { accountId, ...body }), `${f.name.trim()} added under ${acc?.name}`, { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open wide title={loc ? 'Edit Location' : 'Add Location'} onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>{loc ? 'Save Changes' : 'Add Location'}</button></>}>
      <div className="form-grid">
        <Field label="Account" htmlFor="nl-acc">{loc ? <input type="text" id="nl-acc" value={loc.accountName} disabled />
          : <select id="nl-acc" value={f.accountId} onChange={set('accountId')}>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}</Field>
        <Field label="Location Name" htmlFor="nl-name"><input type="text" id="nl-name" placeholder="e.g. Northwood Elementary — Site 2" value={f.name} onChange={set('name')} /></Field>
      </div>
      <Field label="Address" htmlFor="nl-address"><input type="text" id="nl-address" placeholder="Street, city, FL ZIP" maxLength={300} value={f.address} onChange={set('address')} /></Field>
      <div className="form-grid">
        <Field label="Point of Contact" htmlFor="nl-contact"><input type="text" id="nl-contact" placeholder="Name" maxLength={150} value={f.contactName} onChange={set('contactName')} /></Field>
        <Field label="Contact Number" htmlFor="nl-phone"><input type="tel" id="nl-phone" placeholder="(954) 555-0100" maxLength={40} value={f.contactPhone} onChange={set('contactPhone')} /></Field>
        <Field label="Email" htmlFor="nl-email"><input type="email" id="nl-email" placeholder="contact@example.com" maxLength={254} value={f.contactEmail} onChange={set('contactEmail')} /></Field>
        <Field label="Number of Employees" htmlFor="nl-staff"><input type="number" id="nl-staff" min={0} step={1} inputMode="numeric" placeholder="e.g. 120" value={f.totalStaff} onChange={set('totalStaff')} /></Field>
      </div>
      {!loc && <span className="hint">New locations start unassigned — assign them from Location Assignment. The location takes the account's region.</span>}
      <FieldError msg={err} />
    </Modal>
  );
}
