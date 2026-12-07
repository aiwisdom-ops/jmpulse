import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { del, get, getAll, patch, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { Field, FieldError, IconAction, Loading, Modal, PillTabs, RowActions, useConfirm } from '../../components/ui';
import { StatusBadge, Summary, useAction } from './common';

const TYPES = ['School District', 'Union', 'Business', 'Other'];

export default function Accounts() {
  const accounts = useQuery({ queryKey: ['accounts-all'], queryFn: () => getAll('/accounts') });
  const summary = useQuery({ queryKey: ['accounts-summary'], queryFn: () => get('/accounts/summary') });
  const regions = useQuery({ queryKey: ['regions'], queryFn: () => get('/regions') });
  const formats = useQuery({ queryKey: ['pda-formats'], queryFn: () => get('/pda-formats') });
  const run = useAction();
  const confirm = useConfirm();
  const [q, setQ] = useState(''); const [type, setType] = useState(''); const [region, setRegion] = useState(''); const [status, setStatus] = useState('all');
  const [add, setAdd] = useState(false); const [rename, setRename] = useState<any>(null);

  const rows = (accounts.data || []).filter((a: any) => (!type || a.type === type) && (!region || a.regionId === region) &&
    (status === 'all' || a.status.toLowerCase() === status) && (!q || a.name.toLowerCase().includes(q)));
  const fmts = formats.data?.items || [];

  const toggle = async (a: any) => {
    if (a.status === 'Active') {
      const ok = await confirm({ title: `Disable ${a.name}?`, danger: true, confirmLabel: 'Disable',
        body: `This account and its ${a.locationCount} location${a.locationCount === 1 ? '' : 's'} will be disabled and hidden from activity entry. Any currently-assigned locations will be unassigned.` });
      if (ok) run(() => post(`/accounts/${a.id}/disable`, {}, a.version), r => `${a.name} and its locations disabled${r.unassigned ? ` — ${r.unassigned} unassigned` : ''}`);
    } else run(() => post(`/accounts/${a.id}/enable`, {}, a.version), `${a.name} and its locations re-enabled (unassigned — reassign from Location Assignment)`);
  };
  const remove = async (a: any) => {
    const ok = await confirm({ title: `Delete ${a.name}?`, danger: true, confirmLabel: 'Delete',
      body: `This permanently deletes the account${a.locationCount ? ` and its ${a.locationCount} location${a.locationCount === 1 ? '' : 's'}` : ''}. This cannot be undone.` });
    if (ok) run(() => del(`/accounts/${a.id}`, a.version), `${a.name} deleted`);
  };

  return (
    <Shell title="Accounts">
      <div className="page-header">
        <div><h1>Accounts</h1><p className="sub">Create, rename, disable, or delete accounts. Disabling an account also disables and unassigns all of its locations.</p></div>
        <button className="btn btn-primary" onClick={() => setAdd(true)}>+ Add Account</button>
      </div>
      {summary.data && <Summary cards={[['Total Accounts', summary.data.accounts], ['Active', summary.data.activeAccounts], ['Disabled', summary.data.disabledAccounts], ['Total Locations', summary.data.locations]]} />}
      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 200 }}><input type="text" placeholder="Search accounts..." aria-label="Search accounts" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div>
        <div className="field"><label htmlFor="acc-type">Type</label><select id="acc-type" value={type} onChange={e => setType(e.target.value)}><option value="">All Types</option>{TYPES.map(t => <option key={t}>{t}</option>)}</select></div>
        <div className="field"><label htmlFor="acc-region">Region</label><select id="acc-region" value={region} onChange={e => setRegion(e.target.value)}><option value="">All Regions</option>
          {(regions.data?.items || []).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
        <PillTabs value={status} onChange={setStatus} style={{ margin: 0 }} label="Status" options={[['all', 'All'], ['active', 'Active'], ['disabled', 'Disabled']]} />
      </div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Account</th><th>Type</th><th>Region</th><th>PDA Format</th><th>Locations</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {accounts.isLoading && <tr><td colSpan={7}><Loading /></td></tr>}
            {rows.map((a: any) => (
              <tr key={a.id}>
                <td><strong>{a.name}</strong></td><td><span className="badge badge-blue">{a.type}</span></td><td className="muted">{a.regionName}</td>
                <td><select aria-label={`PDA format for ${a.name}`} style={{ padding: '5px 8px', fontSize: 12.5, width: 'auto' }} value={a.pdaFormatId}
                  onChange={e => { const f = fmts.find((x: any) => x.id === e.target.value); run(() => patch(`/accounts/${a.id}`, { pdaFormatId: e.target.value }, a.version), `${a.name} now uses the ${f?.code} PDA format in Log Activity`); }}>
                  {fmts.map((f: any) => <option key={f.id} value={f.id}>{f.code}</option>)}</select></td>
                <td className="mono">{a.locationCount}</td><td><StatusBadge s={a.status} /></td>
                <td><RowActions>
                  <IconAction icon="edit" tip="Rename account" label={`Rename ${a.name}`} onClick={() => setRename(a)} />
                  {a.status === 'Active'
                    ? <IconAction icon="ban" tone="danger" tip="Disable account" label={`Disable ${a.name}`} onClick={() => toggle(a)} />
                    : <IconAction icon="power" tone="ok" tip="Enable account" label={`Enable ${a.name}`} onClick={() => toggle(a)} />}
                  <IconAction icon="trash" tone="danger" tip="Delete account" label={`Delete ${a.name}`} onClick={() => remove(a)} />
                </RowActions></td>
              </tr>
            ))}
            {accounts.data && !rows.length && <tr><td colSpan={7} className="empty-state">No accounts match your filters.</td></tr>}
          </tbody>
        </table>
      </div></div>
      {add && <AddAccount regions={regions.data?.items || []} formats={fmts} onClose={() => setAdd(false)} />}
      {rename && <RenameModal title="Rename Account" label="Account Name" value={rename.name} onClose={() => setRename(null)}
        onSave={name => run(() => patch(`/accounts/${rename.id}`, { name }, rename.version), `"${rename.name}" renamed to "${name}"`).then(r => { if (r) setRename(null); })} />}
    </Shell>
  );
}

function AddAccount({ regions, formats, onClose }: { regions: any[]; formats: any[]; onClose: () => void }) {
  const run = useAction();
  const generic = formats.find(f => f.code === 'Generic');
  const [f, setF] = useState({ name: '', type: 'School District', regionId: regions[0]?.id || '', pdaFormatId: generic?.id || '' });
  const [err, setErr] = useState('');
  const save = async () => {
    if (!f.name.trim()) return setErr('Account name is required.');
    if (!regions.length) return setErr('Add a region on Accounts & Assignment › Regions first.');
    const r = await run(() => post('/accounts', f), `${f.name} added`, { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open title="Add Account" onClose={onClose} footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Add Account</button></>}>
      <Field label="Account Name" htmlFor="na-name"><input type="text" id="na-name" placeholder="e.g. Broward County Public Schools" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Account Type" htmlFor="na-type"><select id="na-type" value={f.type} onChange={e => setF({ ...f, type: e.target.value })}>{TYPES.map(t => <option key={t}>{t}</option>)}</select></Field>
      <Field label="Region" htmlFor="na-region"><select id="na-region" value={f.regionId} onChange={e => setF({ ...f, regionId: e.target.value })}>{regions.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
      <Field label="PDA Format" htmlFor="na-pda" hint="Decides the Payroll Deduction Authorization layout agents see in Log Activity. New groups use Generic.">
        <select id="na-pda" value={f.pdaFormatId} onChange={e => setF({ ...f, pdaFormatId: e.target.value })}>{formats.map(x => <option key={x.id} value={x.id}>{x.code}</option>)}</select></Field>
      <span className="hint">Add locations for this account from the Locations page once it's created.</span>
      <FieldError msg={err} />
    </Modal>
  );
}

export function RenameModal({ title, label, value, onClose, onSave }: { title: string; label: string; value: string; onClose: () => void; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <Modal open title={title} onClose={onClose} footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={() => v.trim() && onSave(v.trim())}>Save</button></>}>
      <Field label={label} htmlFor="rename-input"><input type="text" id="rename-input" value={v} onChange={e => setV(e.target.value)} /></Field>
    </Modal>
  );
}
