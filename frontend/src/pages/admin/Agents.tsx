import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get, getAll, patch, post, put } from '../../api/client';
import { useMe } from '../../auth';
import { Shell } from '../../components/Shell';
import { DateInput, Field, FieldError, IconAction, Loading, Modal, PasswordInput, PillTabs, RowActions, useConfirm } from '../../components/ui';
import { fmtDate } from '../../lib/format';
import { csvTemplate, useImport } from './DataImport';
import { StatusBadge, Summary, useAction } from './common';

const ROLE_LABEL: Record<string, string> = { agent: 'Agent', team_leader: 'Team Leader', admin: 'Admin' };
const ROLE_HINT: Record<string, string> = {
  agent: 'Logs activity and sees their own dashboard, locations and calendar.',
  team_leader: "Everything an agent can do, plus a team dashboard and their team's calendar, where they can schedule work for the team.",
  admin: 'Full access: all dashboards, accounts, location assignment, users, teams and reports. Admins are not on a team.',
};
const PW_RULE = 'At least 8 characters, with a letter and a number.';

type Details = { chubbWritingNumber: string; nlgWritingNumber: string; fl215LicenseNumber: string; npn: string; cellPhone: string; ltcCertificateNumber: string;
  address: { line1: string; line2: string; city: string; state: string; zip: string } };
const blankDetails = (d?: any): Details => ({
  chubbWritingNumber: d?.chubbWritingNumber || '', nlgWritingNumber: d?.nlgWritingNumber || '', fl215LicenseNumber: d?.fl215LicenseNumber || '',
  npn: d?.npn || '', cellPhone: d?.cellPhone || '', ltcCertificateNumber: d?.ltcCertificateNumber || '',
  address: { line1: d?.address?.line1 || '', line2: d?.address?.line2 || '', city: d?.address?.city || '', state: d?.address?.state || '', zip: d?.address?.zip || '' },
});

function PwInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return <PasswordInput id={id} autoComplete="new-password" value={value} onChange={e => onChange(e.target.value)} placeholder="New password" />;
}

export default function Agents() {
  const me = useMe();
  const [sp] = useSearchParams();
  const users = useQuery({ queryKey: ['users', 'all'], queryFn: () => getAll('/users') });
  const summary = useQuery({ queryKey: ['users-summary'], queryFn: () => get('/users/summary') });
  const teams = useQuery({ queryKey: ['teams'], queryFn: () => get('/teams') });
  const run = useAction(); const confirm = useConfirm();
  const [q, setQ] = useState(''); const [team, setTeam] = useState(sp.get('team') || ''); const [status, setStatus] = useState('Active'); const [role, setRole] = useState('all');
  const [edit, setEdit] = useState<any>(undefined); const [reset, setReset] = useState<any>(null); const [pw, setPw] = useState(false); const [csv, setCsv] = useState(false);
  const rows = (users.data || []).filter((u: any) => (role === 'all' || u.role === role) && (!team || u.teamId === team) && (!status || u.status === status) &&
    (!q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)));
  const teamList = teams.data?.items || [];

  const pwBadge = (s: string) => s === 'changed' ? <span className="badge badge-green" title="They set their own password">Changed</span>
    : s === 'temporary' ? <span className="badge badge-blue" title="An admin set this password; they'll be asked to change it">Set by admin</span>
      : <span className="badge badge-amber" title="Signs in with the default password">Default</span>;

  const toggle = async (u: any) => {
    if (u.status !== 'Active') return run(() => post(`/users/${u.id}/enable`, {}, u.version), `${u.name} re-enabled`);
    let body = `${u.name} will no longer be able to sign in.`;
    if (u.role !== 'admin') {
      const dry = await run(() => post(`/users/${u.id}/disable?dryRun=true`, {}, u.version), () => 'Review the effects before confirming');
      if (!dry) return;
      const e = dry.effects, pl = (n: number) => `${n} location${n === 1 ? '' : 's'}`;
      const parts = [e.unassigned && `${pl(e.unassigned)} will be unassigned and available to reassign`,
        e.promoted && `${pl(e.promoted)} will pass to ${e.promoted === 1 ? 'its' : 'their'} secondary agent as primary`,
        e.removedAsSecondary && `they'll be removed as secondary agent from ${pl(e.removedAsSecondary)}`].filter(Boolean);
      body = `${u.name} will no longer be able to log in or log activity.${parts.length ? ' ' + parts.join('; ') + '.' : ''}`;
    }
    if (await confirm({ title: `Disable ${u.name}?`, body, confirmLabel: 'Disable', danger: true }))
      run(() => post(`/users/${u.id}/disable`, {}, u.version), r => `${u.name} disabled${r.effects.unassigned ? ` — ${r.effects.unassigned} location${r.effects.unassigned === 1 ? '' : 's'} unassigned` : ''}`);
  };

  return (
    <Shell title="Agents">
      <div className="page-header">
        <div><h1>Agents</h1><p className="sub">Everyone who can sign in to PULSE: agents, team leaders and admins. Add people, change their role or team, reset passwords and disable access.</p></div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-secondary" onClick={() => setPw(true)}>Default Password</button>
          <button className="btn btn-secondary" onClick={() => setCsv(true)}>Upload CSV</button>
          <button className="btn btn-primary" onClick={() => setEdit(null)}>+ Add Agent</button>
        </div>
      </div>
      {summary.data && <Summary cards={[['Agents', summary.data.agents], ['Team Leaders', summary.data.teamLeaders], ['Admins', summary.data.admins], ['Disabled', summary.data.disabled]]} />}
      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 220 }}><input type="text" placeholder="Search name or email…" aria-label="Search name or email" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div>
        <div className="field"><label htmlFor="ag-team">Team</label><select id="ag-team" value={team} onChange={e => setTeam(e.target.value)}><option value="">All Teams</option>{teamList.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
        <div className="field"><label htmlFor="ag-status">Status</label><select id="ag-status" value={status} onChange={e => setStatus(e.target.value)}><option value="">All</option><option value="Active">Active</option><option value="Disabled">Disabled</option></select></div>
        <PillTabs value={role} onChange={setRole} style={{ margin: 0 }} label="Role" options={[['all', 'All'], ['agent', 'Agents'], ['team_leader', 'Team Leaders'], ['admin', 'Admins']]} />
      </div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Name / Email</th><th>Team</th><th>Region</th><th>Role</th><th>Added</th><th>Password</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {users.isLoading && <tr><td colSpan={8}><Loading /></td></tr>}
            {rows.map((u: any) => {
              const mine = u.id === me.user.id;
              return <tr key={u.id}>
                <td><strong>{u.name}</strong>{mine && <> <span className="badge badge-gray">You</span></>}<div className="muted" style={{ fontSize: 12.5 }}>{u.email}</div></td>
                <td className="muted">{u.teamName || '—'}</td><td className="muted">{u.regionName || '—'}</td>
                <td><span className={'badge ' + (u.role === 'admin' ? 'badge-blue' : u.role === 'team_leader' ? 'badge-green' : 'badge-gray')}>{ROLE_LABEL[u.role]}</span></td>
                <td className="mono muted">{fmtDate(u.startDate)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{pwBadge(u.passwordStatus)}{!mine && <span style={{ marginLeft: 6 }}><IconAction icon="key" tip="Reset password" label={`Reset password for ${u.name}`} onClick={() => setReset(u)} /></span>}</td>
                <td><StatusBadge s={u.status} /></td>
                <td><RowActions>
                  <IconAction icon="edit" tip="Edit user" label={`Edit ${u.name}`} onClick={() => setEdit(u)} />
                  {!mine && (u.status === 'Active'
                    ? <IconAction icon="ban" tone="danger" tip="Disable user" label={`Disable ${u.name}`} onClick={() => toggle(u)} />
                    : <IconAction icon="power" tone="ok" tip="Enable user" label={`Enable ${u.name}`} onClick={() => toggle(u)} />)}
                </RowActions></td>
              </tr>;
            })}
            {users.data && !rows.length && <tr><td colSpan={8} className="empty-state">No users match your filters.</td></tr>}
          </tbody>
        </table>
      </div></div>
      {edit !== undefined && <UserModal u={edit} teams={teamList} users={users.data || []} defaultTeam={team} onClose={() => setEdit(undefined)} />}
      {reset && <ResetModal u={reset} onClose={() => setReset(null)} />}
      {pw && <DefaultPwModal onClose={() => setPw(false)} />}
      {csv && <RosterModal teams={teamList} onClose={() => setCsv(false)} />}
    </Shell>
  );
}

function UserModal({ u, teams, users, defaultTeam, onClose }: { u: any; teams: any[]; users: any[]; defaultTeam: string; onClose: () => void }) {
  const me = useMe();
  const run = useAction();
  const [f, setF] = useState({ name: u?.name || '', email: u?.email || '', role: u?.role || 'agent', teamId: u?.teamId || defaultTeam || teams[0]?.id || '', startDate: me.today });
  const [pwMode, setPwMode] = useState<'default' | 'custom'>('default');
  const [pw, setPwv] = useState('');
  const [d, setD] = useState<Details>(blankDetails(u?.details));
  const [err, setErr] = useState('');
  const self = u && u.id === me.user.id;
  const setAddr = (k: keyof Details['address'], v: string) => setD({ ...d, address: { ...d.address, [k]: v } });

  const team = teams.find(t => t.id === f.teamId);
  const otherLeader = f.role === 'team_leader' && team && users.find(x => x.teamId === team.id && x.role === 'team_leader' && x.status === 'Active' && (!u || x.id !== u.id));
  const save = async () => {
    const field = f.role !== 'admin';
    const body: any = { name: f.name, email: f.email, role: f.role, teamId: field ? f.teamId : null };
    if (field) body.details = d;
    if (!u) { body.startDate = f.startDate; if (pwMode === 'custom') body.password = pw; }
    const r = await run(() => u ? patch(`/users/${u.id}`, body, u.version) : post('/users', body),
      u ? `${f.name} updated` : `${f.name} added as ${ROLE_LABEL[f.role]}${team && f.role !== 'admin' ? ' on ' + team.name : ''}${pwMode === 'custom' ? ' with the password you set' : ''}`,
      { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open title={u ? 'Edit Agent' : 'Add Agent'} onClose={onClose} maxWidth={f.role !== 'admin' ? 680 : undefined}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>{u ? 'Save Changes' : 'Add Agent'}</button></>}>
      <Field label="Full Name" htmlFor="a-name"><input type="text" id="a-name" placeholder="Jane Doe" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="JM Benefits Email" htmlFor="a-email"><input type="text" id="a-email" placeholder="jane.doe@jmbenefits.com" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></Field>
      <Field label="Role" htmlFor="a-role" hint={self ? "You can't change your own role." : ROLE_HINT[f.role]}>
        <select id="a-role" value={f.role} disabled={self} onChange={e => setF({ ...f, role: e.target.value })}>
          <option value="agent">Agent</option><option value="team_leader">Team Leader</option><option value="admin">Admin</option></select></Field>
      {f.role !== 'admin' && <Field label="Team" htmlFor="a-team" hint={otherLeader ? `${team.name} already has a team leader (${otherLeader.name}). Both will lead the team.` : u && u.teamId && u.teamId !== f.teamId ? 'Their current location assignments stay as they are.' : undefined}>
        <select id="a-team" value={f.teamId} onChange={e => setF({ ...f, teamId: e.target.value })}>{teams.map(t => <option key={t.id} value={t.id}>{t.name} ({t.regionName})</option>)}</select></Field>}
      {f.role !== 'admin' && <>
        <div className="section-title" style={{ marginTop: 6 }}>Agent Details</div>
        <div className="form-grid">
          <Field label="Chubb Writing Number" htmlFor="a-chubb"><input type="text" id="a-chubb" maxLength={30} value={d.chubbWritingNumber} onChange={e => setD({ ...d, chubbWritingNumber: e.target.value })} /></Field>
          <Field label="National Life Group Writing Number" htmlFor="a-nlg"><input type="text" id="a-nlg" maxLength={30} value={d.nlgWritingNumber} onChange={e => setD({ ...d, nlgWritingNumber: e.target.value })} /></Field>
          <Field label="FL 2-15 License Number" htmlFor="a-fl215"><input type="text" id="a-fl215" maxLength={30} value={d.fl215LicenseNumber} onChange={e => setD({ ...d, fl215LicenseNumber: e.target.value })} /></Field>
          <Field label="NPN" htmlFor="a-npn" hint="National Producer Number, up to 10 digits."><input type="text" id="a-npn" inputMode="numeric" maxLength={10} value={d.npn} onChange={e => setD({ ...d, npn: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Cell Phone" htmlFor="a-cell"><input type="tel" id="a-cell" autoComplete="off" placeholder="(555) 555-5555" maxLength={20} value={d.cellPhone} onChange={e => setD({ ...d, cellPhone: e.target.value })} /></Field>
          <Field label="Long Term Care Certificate Number" htmlFor="a-ltc"><input type="text" id="a-ltc" maxLength={30} value={d.ltcCertificateNumber} onChange={e => setD({ ...d, ltcCertificateNumber: e.target.value })} /></Field>
          <Field label="Street Address" htmlFor="a-addr1" span2><input type="text" id="a-addr1" maxLength={150} value={d.address.line1} onChange={e => setAddr('line1', e.target.value)} /></Field>
          <Field label="Address Line 2" htmlFor="a-addr2" span2><input type="text" id="a-addr2" placeholder="Apt, suite, unit (optional)" maxLength={150} value={d.address.line2} onChange={e => setAddr('line2', e.target.value)} /></Field>
          <Field label="City" htmlFor="a-city"><input type="text" id="a-city" maxLength={80} value={d.address.city} onChange={e => setAddr('city', e.target.value)} /></Field>
          <div className="form-grid" style={{ gap: '0 12px' }}>
            <Field label="State" htmlFor="a-state"><input type="text" id="a-state" placeholder="FL" maxLength={2} value={d.address.state} onChange={e => setAddr('state', e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))} /></Field>
            <Field label="ZIP" htmlFor="a-zip"><input type="text" id="a-zip" inputMode="numeric" maxLength={10} value={d.address.zip} onChange={e => setAddr('zip', e.target.value)} /></Field>
          </div>
        </div>
      </>}
      {!u && <Field label="Start Date" htmlFor="a-start"><DateInput id="a-start" value={f.startDate} onChange={v => setF({ ...f, startDate: v })} /></Field>}
      {!u && <div className="field-group"><label>Password</label>
        <PillTabs value={pwMode} onChange={setPwMode} style={{ margin: 0 }} label="Password" options={[['default', 'Use default password'], ['custom', 'Set a password']]} />
        {pwMode === 'custom' && <div style={{ marginTop: 8 }}><PwInput id="a-pw" value={pw} onChange={setPwv} /></div>}
        <span className="hint">{pwMode === 'custom' ? `${PW_RULE} Share it with them yourself; they're asked to change it when they sign in.` : 'They sign in with the default password and are asked to change it.'}</span></div>}
      <FieldError msg={err} />
    </Modal>
  );
}

function ResetModal({ u, onClose }: { u: any; onClose: () => void }) {
  const run = useAction();
  const [mode, setMode] = useState<'default' | 'custom'>('default');
  const [pw, setPwv] = useState('');
  const [err, setErr] = useState('');
  const save = async () => {
    const r = await run(() => post(`/users/${u.id}/reset-password`, { mode, password: mode === 'custom' ? pw : null }),
      mode === 'custom' ? `${u.name}'s password set` : `${u.name}'s password reset to the default`, { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open title={`Reset ${u.name}'s Password`} onClose={onClose} maxWidth={440}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Reset Password</button></>}>
      <p className="sub">Their current password stops working. They'll be asked to choose a new one the next time they sign in.</p>
      <PillTabs value={mode} onChange={setMode} style={{ margin: 0 }} label="Reset mode" options={[['default', 'Reset to default'], ['custom', 'Set a new password']]} />
      {mode === 'custom' && <Field label="New Password" htmlFor="r-pw"><PwInput id="r-pw" value={pw} onChange={setPwv} /></Field>}
      <span className="hint">{mode === 'custom' ? `${PW_RULE} Share it with ${u.name} yourself.` : "They'll sign in with the default password (set under Default Password)."}</span>
      <FieldError msg={err} />
    </Modal>
  );
}

function DefaultPwModal({ onClose }: { onClose: () => void }) {
  const run = useAction();
  const info = useQuery({ queryKey: ['default-password'], queryFn: () => get('/settings/default-password') });
  const [pw, setPwv] = useState('');
  const [err, setErr] = useState('');
  const save = async () => {
    const r = await run(() => put('/settings/default-password', { password: pw }), 'Default password saved', { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  const n = info.data?.usersOnDefault ?? 0;
  return (
    <Modal open title="Default Password" onClose={onClose} maxWidth={440}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>Save Default Password</button></>}>
      <p className="sub">New agents, and agents whose password you reset, sign in with this password. They're asked to change it to their own. The current value is never shown.</p>
      <Field label="New Default Password" htmlFor="pw-default" hint="At least 8 characters, with a letter and a number. Share it with new agents yourself."><PwInput id="pw-default" value={pw} onChange={setPwv} /></Field>
      <p className="hint">{info.data ? `${n} active user${n === 1 ? ' is' : 's are'} still on the default password and will use the new one.` : ''}</p>
      <FieldError msg={err} />
    </Modal>
  );
}

function RosterModal({ teams, onClose }: { teams: any[]; onClose: () => void }) {
  const run = useAction();
  const { job, err, busy, upload, commit } = useImport('users');
  return (
    <Modal open title="Upload Agent Roster (CSV)" onClose={onClose} maxWidth={640}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={!job || job.status !== 'previewed' || !job.readyRows || busy}
          onClick={async () => { const j = await commit(); if (j) { run(async () => j, `${j.importedRows} agent${j.importedRows === 1 ? '' : 's'} imported${j.skippedRows ? `, ${j.skippedRows} skipped` : ''}`); onClose(); } }}>{busy ? 'Importing…' : 'Import Agents'}</button></>}>
      <p className="sub" style={{ marginBottom: 2 }}>Columns required: <strong>Name, Email, Team, Role</strong> — Role must be <code>Agent</code> or <code>Team Leader</code>. Team must match an existing team name. Everyone imported signs in with the default password.</p>
      <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start', paddingLeft: 0 }} onClick={() => csvTemplate('pulse-agent-import-template.csv', ['Name', 'Email', 'Team', 'Role'],
        [['Jane Doe', 'jane.doe@jmbenefits.com', teams[0]?.name || 'Team', 'Agent'], ['John Smith', 'john.smith@jmbenefits.com', teams[0]?.name || 'Team', 'Team Leader']])}>⬇ Download CSV Template</button>
      <Field label="CSV File" htmlFor="roster-file"><input type="file" id="roster-file" accept=".csv,text/csv" onChange={e => e.target.files?.[0] && upload(e.target.files[0])} /></Field>
      <FieldError msg={err} />
      {job && <div>
        <div className="section-title" style={{ marginTop: 10 }}>Preview — {job.totalRows} rows found, {job.readyRows} ready to import</div>
        <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
          <table><thead><tr><th>Name</th><th>Email</th><th>Team</th><th>Role</th><th>Status</th></tr></thead>
            <tbody>{job.rows.map((r: any) => <tr key={r.row}><td>{r.name || '—'}</td><td className="muted">{r.email || '—'}</td><td className="muted">{r.team || '—'}</td><td className="muted">{r.role || '—'}</td>
              <td>{r.status === 'Ready' ? <span className="badge badge-green">Ready</span> : <span className="badge badge-red">{r.status}: {r.error}</span>}</td></tr>)}</tbody></table>
        </div>
      </div>}
    </Modal>
  );
}
