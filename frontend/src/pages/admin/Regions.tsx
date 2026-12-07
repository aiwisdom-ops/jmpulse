import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { del, get, patch, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { Field, FieldError, IconAction, Loading, Modal, RowActions, useConfirm } from '../../components/ui';
import { Summary, useAction } from './common';

const usageText = (u: any) => [u.teams && `${u.teams} team${u.teams === 1 ? '' : 's'}`, u.accounts && `${u.accounts} account${u.accounts === 1 ? '' : 's'}`,
  u.locations && `${u.locations} location${u.locations === 1 ? '' : 's'}`].filter(Boolean).join(', ');

export default function Regions() {
  const regions = useQuery({ queryKey: ['regions'], queryFn: () => get('/regions') });
  const run = useAction(); const confirm = useConfirm();
  const [q, setQ] = useState(''); const [edit, setEdit] = useState<any>(undefined);
  const list: any[] = regions.data?.items || [];
  const rows = list.filter(r => !q || r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q));
  const used = (r: any) => r.usage.teams || r.usage.accounts || r.usage.locations;
  const remove = async (r: any) => {
    if (used(r)) return run(() => del(`/regions/${r.id}`, r.version), '');   // server explains REGION_IN_USE with counts
    if (await confirm({ title: `Delete ${r.name}?`, body: 'Nothing is assigned to this region. It will be removed from every region dropdown.', confirmLabel: 'Delete Region', danger: true }))
      run(() => del(`/regions/${r.id}`, r.version), `${r.name} deleted`);
  };
  return (
    <Shell title="Regions">
      <div className="page-header">
        <div><h1>Regions</h1><p className="sub">The regions PULSE works in. Every region dropdown in the system (teams, accounts, filters, imports) uses this list.</p></div>
        <button className="btn btn-primary" onClick={() => setEdit(null)}>+ Add Region</button>
      </div>
      <Summary cards={[['Regions', list.length], ['In Use', list.filter(used).length], ['Without a Team', list.filter(r => !r.usage.teams).length]]} />
      <div className="filter-bar"><div className="search-input" style={{ flex: 1, minWidth: 220 }}>
        <input type="text" placeholder="Search code or name…" aria-label="Search code or name" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div></div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Code</th><th>Region Name</th><th>Teams</th><th>Accounts</th><th>Locations</th><th></th></tr></thead>
          <tbody>
            {regions.isLoading && <tr><td colSpan={6}><Loading /></td></tr>}
            {rows.map(r => (
              <tr key={r.id}>
                <td><span className="badge badge-gray mono">{r.code}</span></td><td><strong>{r.name}</strong></td>
                <td className="mono">{r.usage.teams}</td><td className="mono">{r.usage.accounts}</td><td className="mono">{r.usage.locations}</td>
                <td><RowActions>
                  <IconAction icon="edit" tip="Edit region" label={`Edit ${r.name}`} onClick={() => setEdit(r)} />
                  <IconAction icon="trash" tone="danger" tip="Delete region" label={`Delete ${r.name}`} onClick={() => remove(r)} /></RowActions></td>
              </tr>
            ))}
            {regions.data && !rows.length && <tr><td colSpan={6} className="empty-state">{list.length ? 'No regions match your search.' : 'No regions yet. Add your first region.'}</td></tr>}
          </tbody>
        </table>
      </div></div>
      {edit !== undefined && <RegionModal r={edit} onClose={() => setEdit(undefined)} />}
    </Shell>
  );
}

function RegionModal({ r, onClose }: { r: any; onClose: () => void }) {
  const run = useAction();
  const [f, setF] = useState({ code: r?.code || '', name: r?.name || '' });
  const [err, setErr] = useState('');
  const renamed = r && f.name.trim() && f.name.trim() !== r.name && usageText(r.usage);
  const save = async () => {
    const res = await run(() => r ? patch(`/regions/${r.id}`, f, r.version) : post('/regions', f),
      r ? `${f.name} updated` : `${f.name} (${f.code.toUpperCase()}) added`, { onError: e => { setErr(e.message); return true; } });
    if (res) onClose();
  };
  return (
    <Modal open title={r ? 'Edit Region' : 'Add Region'} onClose={onClose} maxWidth={440}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>{r ? 'Save Changes' : 'Add Region'}</button></>}>
      <Field label="Region Code" htmlFor="r-code" hint="Short unique code, letters and numbers only (up to 10).">
        <input type="text" id="r-code" placeholder="e.g. HIL" maxLength={10} style={{ textTransform: 'uppercase' }} value={f.code} onChange={e => setF({ ...f, code: e.target.value })} /></Field>
      <Field label="Region Name" htmlFor="r-name" hint={renamed ? `The new name will show on ${renamed} in this region.` : undefined}>
        <input type="text" id="r-name" placeholder="e.g. Hillsborough" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
      <FieldError msg={err} />
    </Modal>
  );
}
