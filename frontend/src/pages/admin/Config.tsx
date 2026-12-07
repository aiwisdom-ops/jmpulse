import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { del, get, patch, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { Field, FieldError, IconAction, Loading, Modal, RowActions, useConfirm } from '../../components/ui';
import { useAction } from './common';
import { fmtCurrency } from '../../lib/format';

export default function Config() {
  const cfg = useQuery({ queryKey: ['config'], queryFn: () => get('/config') });
  const goal = useQuery({ queryKey: ['config', 'company-goal'], queryFn: () => get('/goals/company') });
  const run = useAction(); const confirm = useConfirm();
  const [q, setQ] = useState(''); const [edit, setEdit] = useState<any>(undefined);
  const rows = (cfg.data?.items || []).filter((c: any) => !q || [c.key, c.value, c.description].some(v => String(v || '').toLowerCase().includes(q)));
  return (
    <Shell title="Configuration">
      <div className="page-header">
        <div><h1>Configuration</h1><p className="sub">Global constants used across PULSE. System settings are read by the app: you can change their value, but not rename or delete them. Add your own keys for anything else. Changes apply on each user's next page load.</p></div>
        <button className="btn btn-primary" onClick={() => setEdit(null)}>+ Add Setting</button>
      </div>
      <div className="filter-bar"><div className="search-input" style={{ flex: 1, minWidth: 220 }}>
        <input type="text" placeholder="Search key, value or description…" aria-label="Search settings" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div></div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Key</th><th>Value</th><th>Description</th><th>Type</th><th></th></tr></thead>
          <tbody>
            {cfg.isLoading && <tr><td colSpan={5}><Loading /></td></tr>}
            {rows.map((c: any) => (
              <tr key={c.key}>
                <td><span className="mono"><strong>{c.key}</strong></span></td><td className="mono">{c.value}{c.key === 'COMPANY_AP_GOAL' && goal.data && <div className="faint" style={{ fontSize: 11.5, marginTop: 2 }}>
                  {fmtCurrency(goal.data.agentApGoal)} per agent · {goal.data.fieldUsers} agents &amp; team leaders</div>}</td><td className="muted">{c.description || '—'}</td>
                <td>{c.isSystem ? <span className="badge badge-blue" title="Read by PULSE; the key can't be renamed or deleted">System</span> : <span className="badge badge-gray">Custom</span>}</td>
                <td><RowActions>
                  <IconAction icon="edit" tip="Edit setting" label={`Edit ${c.key}`} onClick={() => setEdit(c)} />
                  {!c.isSystem && <IconAction icon="trash" tone="danger" tip="Delete setting" label={`Delete ${c.key}`} onClick={async () => {
                    if (await confirm({ title: `Delete ${c.key}?`, body: 'This setting will be removed from the configuration.', confirmLabel: 'Delete Setting', danger: true }))
                      run(() => del(`/config/${c.key}`, c.version), `${c.key} deleted`);
                  }} />}
                </RowActions></td>
              </tr>
            ))}
            {cfg.data && !rows.length && <tr><td colSpan={5} className="empty-state">No settings match your search.</td></tr>}
          </tbody>
        </table>
      </div></div>
      {edit !== undefined && <ConfigModal c={edit} onClose={() => setEdit(undefined)} />}
    </Shell>
  );
}

function ConfigModal({ c, onClose }: { c: any; onClose: () => void }) {
  const run = useAction();
  const [f, setF] = useState({ key: c?.key || '', value: c?.value || '', description: c?.description || '' });
  const [err, setErr] = useState('');
  const save = async () => {
    const body = c?.isSystem ? { value: f.value, description: f.description } : { key: f.key, value: f.value, description: f.description };
    const r = await run(() => c ? patch(`/config/${c.key}`, body, c.version) : post('/config', body), `${(c ? c.key : f.key).toUpperCase()} saved`,
      { onError: e => { setErr(e.message); return true; } });
    if (r) onClose();
  };
  return (
    <Modal open title={c ? 'Edit Setting' : 'Add Setting'} onClose={onClose} maxWidth={460}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>{c ? 'Save Changes' : 'Add Setting'}</button></>}>
      <Field label="Key" htmlFor="c-key" hint={c?.isSystem ? "System key: PULSE reads this setting, so the key can't be changed." : 'Capital letters, numbers and underscores; must start with a letter.'}>
        <input type="text" id="c-key" placeholder="e.g. WEEKLY_VISIT_TARGET" maxLength={50} style={{ textTransform: 'uppercase' }} autoComplete="off" disabled={c?.isSystem} value={f.key} onChange={e => setF({ ...f, key: e.target.value })} /></Field>
      <Field label="Value" htmlFor="c-value" hint={c?.key === 'COMPANY_AP_GOAL'
        ? 'Monthly goal. Each active agent and team leader gets an equal share as their Monthly AP goal.'
        : c?.valueType === 'number' ? 'Must be a number greater than 0.' : undefined}>
        <input type="text" id="c-value" autoComplete="off" inputMode={c?.valueType === 'number' ? 'decimal' : 'text'} value={f.value} onChange={e => setF({ ...f, value: e.target.value })} /></Field>
      <Field label={<>Description <span className="faint">(optional)</span></>} htmlFor="c-desc">
        <input type="text" id="c-desc" placeholder="What this setting controls" maxLength={200} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
      <FieldError msg={err} />
    </Modal>
  );
}
