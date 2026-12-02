import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, download, get, getAll, newKey, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { FieldError, useToast } from '../../components/ui';
import { fmtDateTime } from '../../lib/format';
import { Summary } from './common';

export function csvTemplate(filename: string, headers: string[], rows: string[][]) {
  const text = [headers, ...rows].map(r => r.map(c => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8;' }));
  a.download = filename; document.body.appendChild(a); a.click(); a.remove();
}

/** Upload → preview → commit (background job) → poll until done. Shared by locations and the agent roster. */
export function useImport(kind: 'locations' | 'users') {
  const qc = useQueryClient();
  const [job, setJob] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const upload = async (file: File) => {
    setErr(''); setJob(null);
    const form = new FormData(); form.append('file', file);
    try { setJob(await api(kind === 'locations' ? '/imports/locations' : '/users/import', { method: 'POST', form })); }
    catch (e) { setErr((e as Error).message); }
  };
  const commit = async () => {
    setBusy(true);
    try {
      await post(`/imports/${job.id}/commit`, {}, null, newKey());
      let j = job;
      for (let i = 0; i < 120 && !['committed', 'failed'].includes(j.status); i++) {
        await new Promise(r => setTimeout(r, 500));
        j = await get(`/imports/${job.id}`);
      }
      setJob(j);
      qc.invalidateQueries();
      return j;
    } catch (e) { setErr((e as Error).message); return null; } finally { setBusy(false); }
  };
  return { job, setJob, err, busy, upload, commit };
}

export default function DataImport() {
  const toast = useToast();
  const regions = useQuery({ queryKey: ['regions'], queryFn: () => get('/regions') });
  const summary = useQuery({ queryKey: ['accounts-summary'], queryFn: () => get('/accounts/summary') });
  const history = useQuery({ queryKey: ['imports', 'locations'], queryFn: () => get('/imports?kind=locations') });
  const locs = useQuery({ queryKey: ['locations-all'], queryFn: () => getAll('/locations') });
  const { job, err, busy, upload, commit } = useImport('locations');
  const [recent, setRecent] = useState<any[]>([]);
  const [q, setQ] = useState(''); const [type, setType] = useState('');
  const accTypes = useQuery({ queryKey: ['accounts-all'], queryFn: () => getAll('/accounts') });
  const typeOf = Object.fromEntries((accTypes.data || []).map((a: any) => [a.id, a.type]));
  useEffect(() => { if (job?.duplicateOf) toast('This file was already imported — no duplicates were created.'); }, [job?.id]); // eslint-disable-line

  const ready = job && job.status === 'previewed' ? job.readyRows : 0;
  const imported = (history.data?.items || []).filter((j: any) => j.status === 'committed').reduce((s: number, j: any) => s + j.importedRows, 0);
  const table = (locs.data || []).filter((l: any) => (!type || typeOf[l.accountId] === type) && (!q || l.name.toLowerCase().includes(q) || l.accountName.toLowerCase().includes(q))).slice(0, 200);

  return (
    <Shell title="Data Import">
      <div className="page-header"><div><h1>Data Import</h1>
        <p className="sub">Migrate the existing accounts/locations spreadsheet into PULSE. One-time (or ongoing) bulk upload — replaces manually sharing the spreadsheet.</p></div></div>
      {summary.data && <Summary cards={[['Total Accounts', summary.data.accounts], ['Total Locations', summary.data.locations], ['Unassigned Locations', summary.data.unassignedLocations], ['Imported (recent jobs)', imported]]} />}
      <div className="two-col">
        <div className="card">
          <div className="card-header"><h3>Upload Accounts &amp; Locations</h3></div>
          <div className="card-body">
            <p className="sub" style={{ marginBottom: 2 }}>Columns required: <strong>Account Name, Account Type, Location Name, Region</strong>. Account Type must be <code>School District</code>, <code>Union</code>, <code>Business</code>, or <code>Other</code>. Region must be one of the regions on Management → Regions (name or code): {(regions.data?.items || []).map((r: any) => `${r.name} (${r.code})`).join(', ') || 'none yet'}. If an Account Name already exists, the location is added under it. Up to 10,000 rows; re-uploading the same file creates no duplicates.</p>
            <button className="btn btn-ghost btn-sm" style={{ paddingLeft: 0, marginBottom: 10 }} onClick={() => csvTemplate('pulse-location-import-template.csv', ['Account Name', 'Account Type', 'Location Name', 'Region'],
              [['Broward County Public Schools', 'School District', 'Miramar High School', 'Broward'], ['Coastal Logistics Co.', 'Business', 'Pompano Distribution Center', 'BRO']])}>⬇ Download CSV Template</button>
            <div className="field-group"><label htmlFor="csv-file">CSV File</label>
              <input type="file" id="csv-file" accept=".csv,text/csv" onChange={e => e.target.files?.[0] && upload(e.target.files[0])} /></div>
            <FieldError msg={err} />
            {job && <div style={{ marginTop: 14 }}>
              <div className="section-title" style={{ marginTop: 0 }}>{job.status === 'committed' ? 'Imported' : 'Preview'} — {job.totalRows} rows found, {job.status === 'committed' ? `${job.importedRows} imported, ${job.skippedRows} skipped` : `${job.readyRows} ready to import`}</div>
              <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                <table><thead><tr><th>Account</th><th>Type</th><th>Location</th><th>Region</th><th>Status</th></tr></thead>
                  <tbody>{job.rows.map((r: any) => (
                    <tr key={r.row}><td>{r.accountName || '—'}</td><td className="muted">{r.accountType || '—'}</td><td>{r.locationName || '—'}</td><td className="muted">{r.region || '—'}</td>
                      <td>{r.status === 'Ready' || r.status === 'Imported' ? <span className="badge badge-green">{r.status}</span>
                        : <span className={'badge ' + (r.status === 'Skipped' ? 'badge-gray' : 'badge-red')}>{r.status}: {r.error}</span>}</td></tr>
                  ))}</tbody></table>
              </div>
              <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
                {job.status === 'previewed' && <button className="btn btn-primary" disabled={!ready || busy} onClick={async () => {
                  const j = await commit();
                  if (j) {
                    setRecent(r => [...j.rows.filter((x: any) => x.status === 'Imported'), ...r]);
                    toast(`${j.importedRows} location${j.importedRows === 1 ? '' : 's'} imported${j.skippedRows ? `, ${j.skippedRows} skipped` : ''} — assign them from Location Assignment`);
                  }
                }}>{busy ? 'Importing…' : 'Import Rows'}</button>}
                {job.rows.some((r: any) => r.status === 'Error' || r.status === 'Skipped') && <button className="btn btn-secondary" onClick={() => download(`/imports/${job.id}/errors.csv`, 'import-errors.csv')}>⬇ Error report</button>}
              </div>
            </div>}
          </div>
        </div>
        <div className="card">
          <div className="card-header"><h3>Recently Imported</h3></div>
          <div className="card-body">
            {recent.length ? recent.slice(0, 8).map((r, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                <div><strong>{r.locationName}</strong><div className="muted" style={{ fontSize: 12 }}>{r.accountName} · {r.region}</div></div>
                <span className="badge badge-blue">{r.accountType}</span></div>
            )) : (history.data?.items || []).length ? (history.data.items.slice(0, 6).map((j: any) => (
              <div key={j.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                <div><strong>{j.filename}</strong><div className="muted" style={{ fontSize: 12 }}>{fmtDateTime(j.createdAt)}</div></div>
                <span className={'badge ' + (j.status === 'committed' ? 'badge-green' : 'badge-gray')}>{j.status === 'committed' ? `${j.importedRows} imported` : j.status}</span></div>
            ))) : <div className="empty-state">Nothing imported yet.</div>}
          </div>
        </div>
      </div>
      <div className="section-title">All Accounts &amp; Locations</div>
      <div className="filter-bar">
        <div className="search-input" style={{ flex: 1, minWidth: 220 }}><input type="text" placeholder="Search account or location..." aria-label="Search account or location" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div>
        <div className="field"><label htmlFor="di-type">Type</label><select id="di-type" value={type} onChange={e => setType(e.target.value)}><option value="">All Types</option>
          {['School District', 'Union', 'Business', 'Other'].map(t => <option key={t}>{t}</option>)}</select></div>
      </div>
      <div className="card"><div className="table-wrap">
        <table><thead><tr><th>Location</th><th>Account</th><th>Type</th><th>Region</th><th>Assignment Status</th></tr></thead>
          <tbody>{table.map((l: any) => (
            <tr key={l.id}><td><strong>{l.name}</strong></td><td className="muted">{l.accountName}</td><td><span className="badge badge-blue">{typeOf[l.accountId]}</span></td>
              <td className="muted">{l.regionName}</td><td>{l.assignment ? <span className="badge badge-green">Assigned</span> : <span className="badge badge-red">Unassigned</span>}</td></tr>
          ))}
            {locs.data && !table.length && <tr><td colSpan={5} className="empty-state">No locations match your filters.</td></tr>}</tbody></table>
      </div></div>
    </Shell>
  );
}
