import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { del, get, getAll, patch, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { Field, FieldError, Loading, Modal, useConfirm } from '../../components/ui';
import { fmtCurrency } from '../../lib/format';
import { Summary, useAction } from './common';

export default function Teams() {
  const teams = useQuery({ queryKey: ['teams'], queryFn: () => get('/teams') });
  const regions = useQuery({ queryKey: ['regions'], queryFn: () => get('/regions') });
  const run = useAction(); const confirm = useConfirm();
  const [q, setQ] = useState(''); const [region, setRegion] = useState(''); const [edit, setEdit] = useState<any>(undefined);
  const list: any[] = teams.data?.items || [];
  const rows = list.filter(t => (!region || t.regionIds.includes(region)) && (!q || t.name.toLowerCase().includes(q) || t.leaders.some((l: any) => l.name.toLowerCase().includes(q))));
  const nRegions = (regions.data?.items || []).length;
  const avg = list.length ? (list.reduce((s, t) => s + t.memberCount, 0) / list.length).toFixed(1) : '0';
  const remove = async (t: any) => {
    if (t.memberCount) return run(() => del(`/teams/${t.id}`, t.version), '');
    if (await confirm({ title: `Delete ${t.name}?`, body: 'The team has no members. It will be removed from filters and dashboards.', confirmLabel: 'Delete Team', danger: true }))
      run(() => del(`/teams/${t.id}`, t.version), `${t.name} deleted`);
  };
  return (
    <Shell title="Teams">
      <div className="page-header">
        <div><h1>Teams</h1><p className="sub">Create teams, choose the regions they work in and who leads them. Add or move people between teams on the Agents page. Manage the region list on the Regions page.</p></div>
        <button className="btn btn-primary" onClick={() => setEdit(null)}>+ Add Team</button>
      </div>
      <Summary cards={[['Teams', list.length], ['Regions Covered', `${new Set(list.flatMap(t => t.regionIds)).size} / ${nRegions}`], ['Teams Without a Leader', list.filter(t => !t.leaders.length).length], ['Avg. Team Size', avg]]} />
      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 220 }}><input type="text" placeholder="Search teams or leaders…" aria-label="Search teams or leaders" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div>
        <div className="field"><label htmlFor="t-fregion">Region</label><select id="t-fregion" value={region} onChange={e => setRegion(e.target.value)}><option value="">All Regions</option>
          {(regions.data?.items || []).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
      </div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Team</th><th>Regions</th><th>Team Leader</th><th>Members</th><th>Assigned Locations</th><th>Total AP (30 days)</th><th></th></tr></thead>
          <tbody>
            {teams.isLoading && <tr><td colSpan={7}><Loading /></td></tr>}
            {rows.map(t => (
              <tr key={t.id}>
                <td><strong>{t.name}</strong></td><td className="muted">{t.regionName}</td>
                <td>{t.leaders.length ? t.leaders.map((l: any) => <div key={l.id}>{l.name}</div>) : <span className="badge badge-amber">No leader</span>}</td>
                <td className="mono">{t.memberCount}</td><td className="mono">{t.assignedLocations}</td><td className="mono">{fmtCurrency(t.totalAp30d)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <Link className="btn btn-ghost btn-sm" to={`/admin/agents?team=${t.id}`}>View members</Link>
                  <button className="btn btn-secondary btn-sm" style={{ marginLeft: 4 }} onClick={() => setEdit(t)}>Edit</button>
                  <button className="btn btn-secondary btn-sm" style={{ marginLeft: 4 }} onClick={() => remove(t)}>Delete</button>
                </td>
              </tr>
            ))}
            {teams.data && !rows.length && <tr><td colSpan={7} className="empty-state">No teams match your filters.</td></tr>}
          </tbody>
        </table>
      </div></div>
      {edit !== undefined && <TeamModal t={edit} regions={regions.data?.items || []} defaultRegion={region} onClose={() => setEdit(undefined)} />}
    </Shell>
  );
}

function TeamModal({ t, regions, defaultRegion, onClose }: { t: any; regions: any[]; defaultRegion: string; onClose: () => void }) {
  const run = useAction();
  const members = useQuery({ queryKey: ['team-members', t?.id], enabled: !!t, queryFn: () => getAll(`/users?teamId=${t.id}&status=Active`) });
  const m = (members.data || []).filter((u: any) => u.role !== 'admin');
  const [f, setF] = useState<{ name: string; regionIds: string[]; leaderId: string }>({ name: t?.name || '',
    regionIds: t?.regionIds || (defaultRegion ? [defaultRegion] : regions[0] ? [regions[0].id] : []), leaderId: t?.leaders?.[0]?.id || '' });
  const [err, setErr] = useState('');
  const current = t?.leaders || [];
  let hint = '';
  if (t) {
    const pick = m.find((u: any) => u.id === f.leaderId);
    if (f.leaderId && !current.some((l: any) => l.id === f.leaderId) && pick)
      hint = `${pick.name} becomes a Team Leader` + (current.length ? `; ${current.map((l: any) => l.name).join(' and ')} will go back to being ${current.length === 1 ? 'an agent' : 'agents'}.` : '.');
    else if (!f.leaderId && current.length) hint = `${current.map((l: any) => l.name).join(' and ')} will go back to being ${current.length === 1 ? 'an agent' : 'agents'}.`;
  }
  const regionNames = regions.filter(r => f.regionIds.includes(r.id)).map(r => r.name).join(', ');
  const toggleRegion = (id: string, on: boolean) =>
    setF({ ...f, regionIds: on ? [...f.regionIds, id] : f.regionIds.filter(x => x !== id) });
  const removed = t ? regions.filter(r => t.regionIds.includes(r.id) && !f.regionIds.includes(r.id)).map(r => r.name) : [];
  const regionHint = removed.length && t?.memberCount
    ? `The team's ${t.memberCount} member${t.memberCount === 1 ? '' : 's'} will no longer work in ${removed.join(' and ')}. Their current location assignments stay as they are.`
    : 'Agents and leaders on this team work in every region ticked here.';
  const save = async () => {
    if (!regions.length) return setErr('Add a region on Accounts & Assignment › Regions first.');
    if (!f.regionIds.length) return setErr('Choose at least one region for the team.');
    const body = t ? { name: f.name, regionIds: f.regionIds, leaderId: f.leaderId || null, setLeader: (current[0]?.id || '') !== f.leaderId } : { name: f.name, regionIds: f.regionIds };
    const r = await run(() => t ? patch(`/teams/${t.id}`, body, t.version) : post('/teams', body), t ? `${f.name} updated` : `${f.name} created in ${regionNames}`,
      { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open title={t ? 'Edit Team' : 'Add Team'} onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>{t ? 'Save Changes' : 'Add Team'}</button></>}>
      <Field label="Team Name" htmlFor="t-name"><input type="text" id="t-name" placeholder="e.g. Bayview Team" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Regions" htmlFor={regions[0] ? `t-region-${regions[0].id}` : undefined} hint={regionHint}>
        <div className="radio-row" role="group" aria-label="Regions">
          {regions.map(r => <label key={r.id}><input type="checkbox" id={`t-region-${r.id}`} checked={f.regionIds.includes(r.id)}
            onChange={e => toggleRegion(r.id, e.target.checked)} />{r.name}</label>)}
        </div></Field>
      {t && <Field label="Team Leader" htmlFor="t-leader" hint={!m.length && members.data ? 'This team has no members yet. Add people from the Agents page.' : hint}>
        <select id="t-leader" value={f.leaderId} disabled={!m.length} onChange={e => setF({ ...f, leaderId: e.target.value })}>
          <option value="">— No team leader —</option>
          {m.map((u: any) => <option key={u.id} value={u.id}>{u.name}{u.role === 'team_leader' ? ' (current leader)' : ''}</option>)}</select></Field>}
      {!t && <span className="hint">After creating the team, add people to it from the Agents page and come back to choose a leader.</span>}
      <FieldError msg={err} />
    </Modal>
  );
}
