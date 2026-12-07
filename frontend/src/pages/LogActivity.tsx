import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, patch, post } from '../api/client';
import { useMe } from '../auth';
import { Shell } from '../components/Shell';
import { DateInput, Field, FieldError, IconAction, Loading, Segmented, useToast } from '../components/ui';
import { carriersOf, fmtCurrency, fmtDate } from '../lib/format';

/** Agent Activity Entry: meeting & employee details, Payroll Deduction / PDA by carrier product, signed authorization. */
const STATUS_BADGE: Record<string, string> = { Enrolled: 'badge-green', Waived: 'badge-gray', 'Follow-Up': 'badge-amber' };
const DRAFT_KEY = 'pulse_activity_draft_v3';
const FALLBACK_FREQUENCY = 'Bi-Weekly';

type Line = { key: string; carrierId: string; productId: string; current: string; change: string };
const newKey = () => Math.random().toString(36).slice(2);
const blankLine = (): Line => ({ key: newKey(), carrierId: '', productId: '', current: '', change: '' });
const num = (v: string) => parseFloat(v) || 0;

const blank = (today: string) => ({
  date: today, accountId: '', locationId: '', accountKind: 'Existing', meetingMode: 'In-Person',
  employeeName: '', employeeId: '', union: '', status: 'Enrolled', deductionFrequency: '',
  pdaDate: today, deductionStartDate: '', pdaStatus: 'Signed', signatureDate: today, lines: [blankLine()] as Line[],
  referral: 'No', referralCount: '1', groupName: '', groupContact: '', individualName: '', individualContact: '', notes: '',
});

/** The form's state for an entry being edited (from My Activity). */
const fromEntry = (e: any, today: string, carriers: any[]) => {
  const group = (e.referrals || []).find((r: any) => r.type === 'Group');
  const indiv = (e.referrals || []).find((r: any) => r.type === 'Individual');
  const carrierOf = (productId: string) => carriers.find(c => c.products.some((p: any) => p.id === productId))?.id || '';
  let lines: Line[] = (e.productLines || []).map((l: any) => ({ key: newKey(), carrierId: carrierOf(l.carrierProductId),
    productId: l.carrierProductId || '', current: String(l.currentDeduction || ''), change: String(l.changeDeduction || '') }));
  // An entry saved before the Payroll Deduction table: start a row with its carrier and amount.
  if (!lines.length && e.status === 'Enrolled' && e.deductionAmount)
    lines = [{ ...blankLine(), carrierId: carriers.find(c => c.name === e.carrier)?.id || '', change: String(e.deductionAmount) }];
  const pda = e.pda || {};
  return {
    ...blank(today), date: e.date, accountId: e.accountId, locationId: e.locationId, accountKind: e.accountKind,
    meetingMode: e.meetingMode, employeeName: e.employeeName, status: e.status,
    employeeId: pda.employeeExtId || '', union: pda.union || '', deductionFrequency: e.deductionFrequency || '',
    pdaDate: pda.pdaDate || '', deductionStartDate: pda.deductionStartDate || '', pdaStatus: pda.pdaStatus || 'Signed',
    signatureDate: pda.signatureDate || '', lines: lines.length ? lines : [blankLine()],
    referral: e.referralCount > 0 ? 'Yes' : 'No', referralCount: String(e.referralCount || 1),
    groupName: group?.name || '', groupContact: group?.contact || '',
    individualName: indiv?.name || '', individualContact: indiv?.contact || '', notes: e.notes || '',
  };
};

export default function LogActivity() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { id: editId } = useParams();
  const editing = !!editId;
  // Admins log activity at any location and review it on Activity Logs; agents use My Activity.
  const isAdmin = me.role === 'admin';
  const backTo = isAdmin ? '/admin/activity-logs' : '/my-activity';
  const backLabel = isAdmin ? 'Back to Activity Logs' : 'Back to My Activity';
  const opts = useQuery({ queryKey: ['activity-options'], queryFn: () => get('/activity/options') });
  const entry = useQuery({ queryKey: ['activity-entry', editId], queryFn: () => get(`/activity-entries/${editId}`),
    enabled: editing, staleTime: 0, gcTime: 0 });
  const [loaded, setLoaded] = useState(!editing);
  const [f, setF] = useState(() => {
    if (!editing) try { const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); if (d && d.userId === me.user.id) return { ...blank(me.today), ...d.f, date: me.today }; } catch { /* ignore */ }
    return blank(me.today);
  });
  const carriers: any[] = opts.data?.carriers || [];
  useEffect(() => { if (editing && entry.data && opts.data && !loaded) { setF(fromEntry(entry.data, me.today, carriers)); setLoaded(true); } }, [entry.data, opts.data]); // eslint-disable-line
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<any[]>([]);
  const set = (k: string, v: any) => setF((s: any) => ({ ...s, [k]: v }));
  const setLine = (key: string, patchLine: Partial<Line>) => setF((s: any) => ({ ...s, lines: s.lines.map((l: Line) => l.key === key ? { ...l, ...patchLine } : l) }));

  // When editing, keep the entry's own account and location in the lists even if the assignment has since ended.
  const accounts = useMemo(() => {
    const list = opts.data?.accounts || [];
    const e = entry.data;
    if (!editing || !e) return list;
    const acc = list.find((a: any) => a.id === e.accountId);
    if (acc?.locations.some((l: any) => l.id === e.locationId)) return list;
    const loc = { id: e.locationId, name: e.locationName };
    return acc ? list.map((a: any) => a === acc ? { ...a, locations: [...a.locations, loc] } : a)
      : [...list, { id: e.accountId, name: e.accountName, locations: [loc] }];
  }, [opts.data, entry.data, editing]);
  const account = accounts.find((a: any) => a.id === f.accountId);
  const location = account?.locations.find((l: any) => l.id === f.locationId);
  const frequencies = opts.data?.frequencies || [];
  const periods: Record<string, number> = Object.fromEntries(frequencies.map((x: any) => [x.code, x.periodsPerYear]));
  const accountDefault: string | undefined = account?.pda?.defaultFrequency;

  // Default account, and a location that belongs to the chosen account.
  useEffect(() => { if (accounts.length && !account) set('accountId', accounts[0].id); }, [accounts.length]); // eslint-disable-line
  useEffect(() => {
    if (account && !account.locations.some((l: any) => l.id === f.locationId)) set('locationId', account.locations[0]?.id || '');
  }, [f.accountId]); // eslint-disable-line
  // The deduction frequency starts at the account's default.
  useEffect(() => { if (loaded && account && (!f.deductionFrequency || !editing)) set('deductionFrequency', accountDefault || FALLBACK_FREQUENCY); }, [f.accountId, loaded]); // eslint-disable-line
  // Offline-friendly draft (REQ-ACT-11): kept on this device until saved or cleared.
  useEffect(() => { if (!editing) try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ userId: me.user.id, f })); } catch { /* ignore */ } }, [f, me.user.id, editing]);

  // Live preview of the server's formula: AP = premium newly written (the increases) × pay periods per year.
  const enrolled = f.status === 'Enrolled';
  const totals = f.lines.reduce((t: any, l: Line) => ({ current: t.current + num(l.current), change: t.change + num(l.change),
    result: t.result + num(l.current) + num(l.change), written: t.written + Math.max(0, num(l.change)) }), { current: 0, change: 0, result: 0, written: 0 });
  const pays = periods[f.deductionFrequency] || 0;
  const apPreview = totals.written * pays;
  const hasReferral = f.referral === 'Yes';
  const signed = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '') + fmtCurrency(Math.abs(v));

  const reset = () => {
    setF({ ...blank(me.today), accountId: accounts[0]?.id || '', locationId: accounts[0]?.locations[0]?.id || '',
      deductionFrequency: accounts[0]?.pda?.defaultFrequency || FALLBACK_FREQUENCY });
    setError('');
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!accounts.length) { setError('You have no assigned locations. Contact your manager.'); return; }
    if (!f.date) { setError('Enter the meeting date as mm/dd/yyyy.'); return; }
    const referrals = !hasReferral ? [] : [
      { type: 'Group', name: f.groupName.trim(), contact: f.groupContact.trim() || null },
      { type: 'Individual', name: f.individualName.trim(), contact: f.individualContact.trim() || null },
    ].filter(r => r.name);
    const count = hasReferral ? parseInt(f.referralCount, 10) : 0;
    if (hasReferral && !(count >= 1)) { setError('Enter the number of referrals.'); return; }
    if (hasReferral && count < referrals.length) { setError('The number of referrals can\'t be less than the referrals you named.'); return; }
    const lines = (f.lines as Line[]).filter(l => l.carrierId || l.productId || l.current || l.change);
    if (enrolled) {
      if (!lines.length) { setError('Add at least one carrier product to the Payroll Deduction table.'); return; }
      const bad = lines.findIndex(l => !l.productId);
      if (bad >= 0) { setError(`Row ${bad + 1}: choose a carrier and a product.`); return; }
      if (new Set(lines.map(l => l.productId)).size < lines.length) { setError('Each product can only be listed once.'); return; }
      const neg = lines.findIndex(l => num(l.current) < 0 || num(l.current) + num(l.change) < 0);
      if (neg >= 0) { setError(`Row ${neg + 1}: the resulting deduction can't be below $0.`); return; }
    }
    const body: any = {
      date: f.date, accountId: f.accountId, locationId: f.locationId, accountKind: f.accountKind, meetingMode: f.meetingMode,
      employeeName: f.employeeName, status: f.status, notes: f.notes || null, referrals, referralCount: count,
      pdaForm: { employeeId: f.employeeId || null, union: f.union || null, pdaDate: f.pdaDate || null,
        deductionStartDate: f.deductionStartDate || null, pdaStatus: enrolled ? f.pdaStatus || null : null, signatureDate: f.signatureDate || null },
    };
    if (enrolled) {
      body.deductionFrequency = f.deductionFrequency;
      body.productLines = lines.map(l => ({ carrierProductId: l.productId, currentDeduction: num(l.current), changeDeduction: num(l.change) }));
    }
    setBusy(true);
    if (editing) {
      try {
        await patch(`/activity-entries/${editId}`, body, entry.data.version);
        toast('Entry updated');
        qc.invalidateQueries();
        navigate(backTo);
      } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
      return;
    }
    try {
      const saved = await post('/activity-entries', body);
      setSession(s => [saved, ...s]);
      toast(f.status === 'Follow-Up' ? 'Entry saved and added to your follow-ups' : 'Entry saved');
      qc.invalidateQueries();
      reset();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const title = editing ? 'Edit Activity' : 'Log Activity';
  if (editing && entry.isError) return <Shell title={title} pageStyle={{ maxWidth: 1040 }}>
    <div className="notice-banner" role="alert"><span className="notice-text">{(entry.error as Error).message}</span>
      <Link to={backTo} className="btn btn-secondary btn-sm">{backLabel}</Link></div></Shell>;
  if (opts.isLoading || !loaded) return <Shell title={title} pageStyle={{ maxWidth: 1040 }}><Loading /></Shell>;
  const none = !accounts.length;
  const locked = editing && !entry.data?.canChange;

  return (
    <Shell title={title} pageStyle={{ maxWidth: 1040 }}>
      <div className="page-header"><div>
        <h1>{title}</h1>
        <p className="sub">{editing ? `Your entry for ${entry.data.employeeName}, met on ${fmtDate(entry.data.date)}.` : 'Record the meeting and any payroll deduction changes for one employee.'}</p>
      </div>{editing && <Link to={backTo} className="btn btn-secondary">{backLabel}</Link>}</div>
      {none && !editing && <div className="notice-banner" role="alert"><span className="notice-text">{isAdmin ? 'There are no active locations yet. Add one under Accounts & Assignment › Locations.' : 'You have no assigned locations. Contact your manager.'}</span></div>}
      {locked && <div className="notice-banner" role="alert"><span className="notice-text">
        {entry.data.cancelled ? 'This entry was cancelled and can no longer be changed.' : 'This entry is outside the edit window and can no longer be changed.'}</span></div>}

      <form onSubmit={submit} noValidate className="la-form">
        {/* ---------------- Meeting & employee details ---------------- */}
        <section className="card la-card">
          <h2 className="la-title">Meeting &amp; employee details</h2>
          <div className="la-grid la-grid-4">
            <Field label="Account name" htmlFor="f-account">
              <select id="f-account" value={f.accountId} onChange={e => set('accountId', e.target.value)} disabled={none}>
                {none ? <option value="">No locations currently assigned</option> : accounts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select></Field>
            <Field label="Location name" htmlFor="f-location">
              <select id="f-location" value={f.locationId} onChange={e => set('locationId', e.target.value)} disabled={none}>
                {(account?.locations || []).map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select></Field>
            <Field label="Meeting date" htmlFor="f-date"><DateInput id="f-date" max={me.today} value={f.date} onChange={v => set('date', v)} /></Field>
            <Field label="Meeting type" htmlFor="f-mode">
              <select id="f-mode" value={f.meetingMode} onChange={e => set('meetingMode', e.target.value)}>
                <option value="In-Person">In-person</option><option value="Virtual">Virtual</option></select></Field>
            <Field label="Employee name" htmlFor="f-employee"><input type="text" id="f-employee" placeholder="Jane Doe" maxLength={150} value={f.employeeName} onChange={e => set('employeeName', e.target.value)} /></Field>
            <Field label="Employee ID" htmlFor="f-empid"><input type="text" id="f-empid" placeholder="Optional" maxLength={40} value={f.employeeId} onChange={e => set('employeeId', e.target.value)} /></Field>
            <Field label="Union" htmlFor="f-union"><input type="text" id="f-union" placeholder="e.g. UTD" maxLength={60} value={f.union} onChange={e => set('union', e.target.value)} /></Field>
            <Field label="Meeting status"><Segmented label="Meeting status" className="segmented status" value={f.status} onChange={v => set('status', v)}
              options={[['Enrolled', 'Enrolled'], ['Waived', 'Waived'], ['Follow-Up', 'Follow-up']]} /></Field>
          </div>
          <div className="la-strip">
            <span><b>City / State:</b> {location?.cityState || '—'}</span>
            <span><b>District region:</b> {location?.districtZone || '—'}</span>
            <span><b>Pulse region:</b> {location?.regionCode || '—'}</span>
            <span><b>Account:</b>{' '}
              <select aria-label="New or existing account" className="la-inline-select" value={f.accountKind} onChange={e => set('accountKind', e.target.value)}>
                <option value="Existing">Existing</option><option value="New">New</option></select></span>
          </div>
        </section>

        {/* ---------------- Payroll Deduction / PDA ---------------- */}
        {enrolled && <section className="card la-card la-card-accent">
          <h2 className="la-title la-title-lg">Payroll Deduction / PDA</h2>
          <p className="sub" style={{ marginTop: -6 }}>For new, changed, or stopped payroll deductions.</p>
          <div className="la-grid la-grid-4">
            <Field label="PDA date" htmlFor="f-pdadate"><DateInput id="f-pdadate" value={f.pdaDate} onChange={v => set('pdaDate', v)} /></Field>
            <Field label="Payroll deduction start date" htmlFor="f-startdate"><DateInput id="f-startdate" value={f.deductionStartDate} onChange={v => set('deductionStartDate', v)} /></Field>
            <Field label="Deduction frequency" htmlFor="f-frequency">
              <select id="f-frequency" value={f.deductionFrequency} onChange={e => set('deductionFrequency', e.target.value)}>
                {frequencies.map((x: any) => <option key={x.code} value={x.code}>{x.code}{x.code === accountDefault ? '  ·  Account default' : ''}</option>)}
              </select></Field>
            <Field label="Agent name / number" htmlFor="f-agent"><input type="text" id="f-agent" readOnly className="la-readonly"
              value={`${opts.data?.agentName || me.user.name} / ${opts.data?.agentNumber || ''}`} /></Field>
          </div>

          <div className="la-table-wrap">
            <table className="la-table">
              <thead><tr><th>Carrier / provider</th><th>Product</th><th className="num">Current deduction</th><th className="num">New / change (+/−)</th>
                <th className="num">Resulting deduction</th><th style={{ width: 1 }}><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {(f.lines as Line[]).map((l, i) => {
                  const carrier = carriers.find(c => c.id === l.carrierId);
                  const taken = new Set((f.lines as Line[]).filter(o => o.key !== l.key).map(o => o.productId));
                  const ch = num(l.change);
                  return <tr key={l.key}>
                    <td><select aria-label={`Row ${i + 1} carrier`} value={l.carrierId} onChange={e => setLine(l.key, { carrierId: e.target.value, productId: '' })}>
                      <option value="">Select carrier…</option>{carriers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></td>
                    <td><select aria-label={`Row ${i + 1} product`} value={l.productId} disabled={!carrier} onChange={e => setLine(l.key, { productId: e.target.value })}>
                      <option value="">{carrier ? 'Select product…' : 'Choose a carrier first'}</option>
                      {(carrier?.products || []).map((p: any) => <option key={p.id} value={p.id} disabled={taken.has(p.id)}>{p.name}</option>)}</select></td>
                    <td className="num"><div className="la-money"><span>$</span><input type="number" inputMode="decimal" min={0} step="0.01" placeholder="0.00"
                      aria-label={`Row ${i + 1} current deduction`} value={l.current} onChange={e => setLine(l.key, { current: e.target.value })} /></div></td>
                    <td className="num"><div className={'la-money' + (ch > 0 ? ' up' : ch < 0 ? ' down' : '')}><span>$</span><input type="number" inputMode="decimal" step="0.01" placeholder="0.00"
                      aria-label={`Row ${i + 1} new or change amount`} value={l.change} onChange={e => setLine(l.key, { change: e.target.value })} /></div></td>
                    <td className="num"><strong>{fmtCurrency(num(l.current) + ch)}</strong></td>
                    <td>{(f.lines as Line[]).length > 1 && <IconAction icon="trash" tone="danger" tip="Remove row" label={`Remove row ${i + 1}`}
                      onClick={() => set('lines', (f.lines as Line[]).filter(o => o.key !== l.key))} />}</td>
                  </tr>;
                })}
              </tbody>
              <tfoot><tr><td colSpan={2}>Total per pay period</td><td className="num">{fmtCurrency(totals.current)}</td>
                <td className="num">{signed(totals.change)}</td><td className="num">{fmtCurrency(totals.result)}</td><td /></tr></tfoot>
            </table>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => set('lines', [...f.lines, blankLine()])}>+ Add row</button>
          {!carriers.length && <p className="hint" style={{ marginTop: 6 }}>No carriers are set up yet. Ask your administrator to add them under Carriers &amp; Products.</p>}
          <div className="la-strip la-ap">
            <span><b>New annualized premium: {fmtCurrency(apPreview)}</b></span>
            <span className="muted">{fmtCurrency(totals.written)} newly written × {pays || '—'} pays. Existing and stopped deductions are excluded.</span>
          </div>
        </section>}

        {/* ---------------- Signed authorization ---------------- */}
        {enrolled && <section className="card la-card">
          <h2 className="la-title">Signed authorization</h2>
          <div className="la-grid la-grid-4">
            <Field label="PDA status" htmlFor="f-pdastatus">
              <select id="f-pdastatus" value={f.pdaStatus} onChange={e => set('pdaStatus', e.target.value)}>
                {(opts.data?.pdaStatuses || ['Signed', 'Pending', 'Not Signed']).map((s: string) => <option key={s}>{s}</option>)}</select></Field>
            <Field label="Employee signature date" htmlFor="f-sigdate"><DateInput id="f-sigdate" max={me.today} value={f.signatureDate} onChange={v => set('signatureDate', v)} /></Field>
          </div>
          <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>The employee's signature stays on the paper PDA. Saving this activity does not send it to payroll.</p>
        </section>}

        {/* ---------------- Referrals & notes ---------------- */}
        <section className="card la-card">
          <h2 className="la-title">Referrals &amp; notes</h2>
          <div className="form-grid">
            <Field label="Referral"><Segmented label="Referral" value={f.referral} onChange={v => set('referral', v)} options={[['Yes', 'Yes'], ['No', 'No']]} /></Field>
            {hasReferral && <Field label="Number of Referrals" htmlFor="f-refcount">
              <input type="number" id="f-refcount" min="1" step="1" value={f.referralCount} onChange={e => set('referralCount', e.target.value)} /></Field>}
          </div>
          {hasReferral && <div className="form-grid" style={{ marginTop: 14 }}>
            <Field label={<>Group Referral – Name <span className="faint">(optional)</span></>} htmlFor="f-gname">
              <input type="text" id="f-gname" placeholder="Business or group name" value={f.groupName} onChange={e => set('groupName', e.target.value)} /></Field>
            <Field label="Group Referral – Contact Information" htmlFor="f-gcontact">
              <input type="text" id="f-gcontact" placeholder="Contact name, phone or email" value={f.groupContact} onChange={e => set('groupContact', e.target.value)} /></Field>
            <Field label={<>Individual Referral – Name <span className="faint">(optional)</span></>} htmlFor="f-iname">
              <input type="text" id="f-iname" placeholder="Person's name" value={f.individualName} onChange={e => set('individualName', e.target.value)} /></Field>
            <Field label="Individual Referral – Contact Information" htmlFor="f-icontact">
              <input type="text" id="f-icontact" placeholder="Phone or email" value={f.individualContact} onChange={e => set('individualContact', e.target.value)} /></Field>
          </div>}
          <div style={{ marginTop: 14 }}><Field label="Special Notes" htmlFor="f-notes">
            <textarea id="f-notes" placeholder="Optional. Anything worth flagging for next visit or follow-up." value={f.notes} onChange={e => set('notes', e.target.value)} /></Field></div>
        </section>

        <FieldError msg={error} />
        <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
          <button type="submit" className="btn btn-primary" disabled={busy || none || locked}>{busy ? 'Saving…' : editing ? 'Save Changes' : 'Save Entry'}</button>
          {editing ? <button type="button" className="btn btn-secondary" onClick={() => navigate(backTo)}>Discard Changes</button>
            : <button type="button" className="btn btn-secondary" onClick={reset}>Clear</button>}
        </div>
      </form>

      {!editing && <>
      <div className="section-title">Entries Logged This Session</div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Employee</th><th>Location</th><th>Status</th><th>Carrier</th><th>Frequency</th><th>AP</th><th>Referrals</th></tr></thead>
          <tbody>
            {session.length ? session.map(e => (
              <tr key={e.id}>
                <td className="mono">{fmtDate(e.date)}</td>
                <td>{e.employeeName}</td><td className="muted">{e.locationName}</td>
                <td><span className={'badge ' + STATUS_BADGE[e.status]}>{e.status}</span></td>
                <td className="muted">{e.status === 'Enrolled' ? carriersOf(e) : '—'}</td>
                <td className="muted">{e.status === 'Enrolled' ? e.deductionFrequency : '—'}</td>
                <td className="mono">{e.totalAp ? fmtCurrency(e.totalAp) : '—'}</td>
                <td>{e.referralCount ? <span className="badge badge-blue">{e.referralCount} referral{e.referralCount > 1 ? 's' : ''}</span> : <span className="faint">—</span>}</td>
              </tr>
            )) : <tr><td colSpan={8} className="empty-state">Nothing logged yet this session.</td></tr>}
          </tbody>
        </table>
      </div></div>
      </>}
    </Shell>
  );
}
