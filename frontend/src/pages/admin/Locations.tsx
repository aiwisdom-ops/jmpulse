import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { del, get, getAll, patch, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { Field, FieldError, Loading, Modal, PillTabs, useConfirm, useToast } from '../../components/ui';
import { RenameModal } from './Accounts';
import { AgentsCell, StatusBadge, Summary, useAction } from './common';

export default function Locations() {
  const locs = useQuery({ queryKey: ['locations-all'], queryFn: () => getAll('/locations') });
  const accounts = useQuery({ queryKey: ['accounts-all'], queryFn: () => getAll('/accounts') });
  const summary = useQuery({ queryKey: ['accounts-summary'], queryFn: () => get('/accounts/summary') });
  const run = useAction(); const confirm = useConfirm(); const toast = useToast();
  const [q, setQ] = useState(''); const [acc, setAcc] = useState(''); const [status, setStatus] = useState('all');
  const [add, setAdd] = useState(false); const [rename, setRename] = useState<any>(null);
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
        <div><h1>Locations</h1><p className="sub">Create, rename, disable, or delete individual locations under your accounts.</p></div>
        <button className="btn btn-primary" onClick={() => active.length ? setAdd(true) : toast('Add an active account first, from the Accounts page.')}>+ Add Location</button>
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
          <thead><tr><th>Location</th><th>Account</th><th>Region</th><th>Assigned Agents</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {locs.isLoading && <tr><td colSpan={6}><Loading /></td></tr>}
            {rows.map((l: any) => (
              <tr key={l.id}>
                <td><strong>{l.name}</strong>{l.districtZone && <div className="faint" style={{ fontSize: 12 }}>Zone {l.districtZone}{l.externalRef ? ' · #' + l.externalRef : ''}</div>}</td>
                <td className="muted">{l.accountName}</td><td className="muted">{l.regionName}</td>
                <td><AgentsCell a={l.assignment} empty="— Unassigned —" /></td><td><StatusBadge s={l.status} /></td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setRename(l)}>Rename</button>
                  <button className={'btn btn-sm ' + (l.status === 'Active' ? 'btn-secondary' : 'btn-primary')} style={{ marginLeft: 6 }} onClick={() => toggle(l)}>{l.status === 'Active' ? 'Disable' : 'Enable'}</button>
                  <button className="btn btn-danger btn-sm" style={{ marginLeft: 6 }} onClick={() => remove(l)}>Delete</button>
                </td>
              </tr>
            ))}
            {locs.data && !rows.length && <tr><td colSpan={6} className="empty-state">No locations match your filters.</td></tr>}
          </tbody>
        </table>
      </div></div>
      {add && <AddLocation accounts={active} onClose={() => setAdd(false)} />}
      {rename && <RenameModal title="Rename Location" label="Location Name" value={rename.name} onClose={() => setRename(null)}
        onSave={name => run(() => patch(`/locations/${rename.id}`, { name }, rename.version), `"${rename.name}" renamed to "${name}"`).then(r => { if (r) setRename(null); })} />}
    </Shell>
  );
}

function AddLocation({ accounts, onClose }: { accounts: any[]; onClose: () => void }) {
  const run = useAction();
  const [f, setF] = useState({ accountId: accounts[0]?.id || '', name: '' });
  const [err, setErr] = useState('');
  const save = async () => {
    if (!f.name.trim()) return setErr('Location name and account are required.');
    const acc = accounts.find(a => a.id === f.accountId);
    const r = await run(() => post('/locations', f), `${f.name} added under ${acc?.name}`, { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open title="Add Location" onClose={onClose} footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Add Location</button></>}>
      <Field label="Account" htmlFor="nl-acc"><select id="nl-acc" value={f.accountId} onChange={e => setF({ ...f, accountId: e.target.value })}>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
      <Field label="Location Name" htmlFor="nl-name"><input type="text" id="nl-name" placeholder="e.g. Northwood Elementary — Site 2" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
      <span className="hint">New locations start unassigned — assign them from Location Assignment. The location takes the account's region.</span>
      <FieldError msg={err} />
    </Modal>
  );
}
