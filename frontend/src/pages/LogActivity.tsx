import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { get, patch, post } from '../api/client';
import { useMe } from '../auth';
import { Shell } from '../components/Shell';
import { DateInput, Field, FieldError, Loading, Segmented, useToast } from '../components/ui';
import { fmtCurrency, fmtDate } from '../lib/format';

/** Agent Activity Entry, as specified in Requirement_v1. The same form for every account and location. */
const STATUS_BADGE: Record<string, string> = { Enrolled: 'badge-green', Waived: 'badge-gray', 'Follow-Up': 'badge-amber' };
const DRAFT_KEY = 'pulse_activity_draft_v2';
const DEFAULT_FREQUENCY = 'Bi-Weekly';

const blank = (today: string) => ({
  date: today, accountId: '', locationId: '', accountKind: 'Existing', meetingMode: 'In-Person',
  employeeName: '', status: 'Enrolled', deductionFrequency: DEFAULT_FREQUENCY, deductionAmount: '', carrier: 'Aflac',
  referral: 'No', referralCount: '1', groupName: '', groupContact: '', individualName: '', individualContact: '', notes: '',
});

/** The form's state for an entry being edited (from My Activity). */
const fromEntry = (e: any, today: string) => {
  const group = (e.referrals || []).find((r: any) => r.type === 'Group');
  const indiv = (e.referrals || []).find((r: any) => r.type === 'Individual');
  return {
    ...blank(today), date: e.date, accountId: e.accountId, locationId: e.locationId, accountKind: e.accountKind,
    meetingMode: e.meetingMode, employeeName: e.employeeName, status: e.status,
    deductionFrequency: e.deductionFrequency || DEFAULT_FREQUENCY,
    deductionAmount: e.deductionAmount != null ? String(e.deductionAmount) : '', carrier: e.carrier || 'Aflac',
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
  const opts = useQuery({ queryKey: ['activity-options'], queryFn: () => get('/activity/options') });
  const entry = useQuery({ queryKey: ['activity-entry', editId], queryFn: () => get(`/activity-entries/${editId}`),
    enabled: editing, staleTime: 0, gcTime: 0 });
  const [loaded, setLoaded] = useState(!editing);
  const [f, setF] = useState(() => {
    if (!editing) try { const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); if (d && d.userId === me.user.id) return { ...blank(me.today), ...d.f, date: me.today }; } catch { /* ignore */ }
    return blank(me.today);
  });
  useEffect(() => { if (editing && entry.data && !loaded) { setF(fromEntry(entry.data, me.today)); setLoaded(true); } }, [entry.data]); // eslint-disable-line
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<any[]>([]);
  const set = (k: string, v: any) => setF((s: any) => ({ ...s, [k]: v }));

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
  const frequencies = opts.data?.frequencies || [];
  const periods = Object.fromEntries(frequencies.map((x: any) => [x.code, x.periodsPerYear]));

  // Default account, and a location that belongs to the chosen account.
  useEffect(() => { if (accounts.length && !account) set('accountId', accounts[0].id); }, [accounts.length]); // eslint-disable-line
  useEffect(() => {
    if (account && !account.locations.some((l: any) => l.id === f.locationId)) set('locationId', account.locations[0]?.id || '');
  }, [f.accountId]); // eslint-disable-line
  // Offline-friendly draft (REQ-ACT-11): kept on this device until saved or cleared.
  useEffect(() => { if (!editing) try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ userId: me.user.id, f })); } catch { /* ignore */ } }, [f, me.user.id, editing]);

  // Live preview of the server formula (§5.2): deduction × pay periods per year. The server stores the real value.
  const enrolled = f.status === 'Enrolled';
  const apPreview = (parseFloat(f.deductionAmount) || 0) * (periods[f.deductionFrequency] || 0);
  const hasReferral = f.referral === 'Yes';

  const reset = () => {
    setF({ ...blank(me.today), accountId: accounts[0]?.id || '', locationId: accounts[0]?.locations[0]?.id || '' });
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
    const body: any = {
      date: f.date, accountId: f.accountId, locationId: f.locationId, accountKind: f.accountKind, meetingMode: f.meetingMode,
      employeeName: f.employeeName, status: f.status, notes: f.notes || null, referrals, referralCount: count,
    };
    if (enrolled) {
      body.deductionFrequency = f.deductionFrequency;
      body.deductionAmount = f.deductionAmount ? parseFloat(f.deductionAmount) : null;
      body.carrier = f.carrier;
    }
    setBusy(true);
    if (editing) {
      try {
        await patch(`/activity-entries/${editId}`, body, entry.data.version);
        toast('Entry updated');
        qc.invalidateQueries();
        navigate('/my-activity');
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
  if (editing && entry.isError) return <Shell title={title} pageStyle={{ maxWidth: 920 }}>
    <div className="notice-banner" role="alert"><span className="notice-text">{(entry.error as Error).message}</span>
      <Link to="/my-activity" className="btn btn-secondary btn-sm">Back to My Activity</Link></div></Shell>;
  if (opts.isLoading || !loaded) return <Shell title={title} pageStyle={{ maxWidth: 920 }}><Loading /></Shell>;
  const none = !accounts.length;
  const locked = editing && !entry.data?.canChange;

  return (
    <Shell title={title} pageStyle={{ maxWidth: 920 }}>
      <div className="page-header"><div>
        <h1>{title}</h1>
        <p className="sub">{editing ? `Your entry for ${entry.data.employeeName}, met on ${fmtDate(entry.data.date)}.` : 'Enter each employee right after you meet them.'}</p>
      </div>{editing && <Link to="/my-activity" className="btn btn-secondary">Back to My Activity</Link>}</div>
      {none && !editing && <div className="notice-banner" role="alert"><span className="notice-text">You have no assigned locations. Contact your manager.</span></div>}
      {locked && <div className="notice-banner" role="alert"><span className="notice-text">
        {entry.data.cancelled ? 'This entry was cancelled and can no longer be changed.' : 'This entry is outside the edit window and can no longer be changed.'}</span></div>}

      <div className="card"><div className="card-body">
        <form onSubmit={submit} noValidate>
          <div className="section-title" style={{ marginTop: 0 }}>Meeting Details</div>
          <div className="form-grid">
            <Field label="Date" htmlFor="f-date"><DateInput id="f-date" max={me.today} value={f.date} onChange={v => set('date', v)} /></Field>
            <Field label="Account Name" htmlFor="f-account" hint="Accounts where you have an assigned location.">
              <select id="f-account" value={f.accountId} onChange={e => set('accountId', e.target.value)} disabled={none}>
                {none ? <option value="">No locations currently assigned</option> : accounts.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select></Field>
            <Field label="Location Name" htmlFor="f-location" hint="Only your assigned locations for this account.">
              <select id="f-location" value={f.locationId} onChange={e => set('locationId', e.target.value)} disabled={none}>
                {(account?.locations || []).map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select></Field>
            <Field label="New / Existing Account"><Segmented label="New or existing account" value={f.accountKind} onChange={v => set('accountKind', v)} options={[['New', 'New Account'], ['Existing', 'Existing Account']]} /></Field>
            <Field label="In-Person / Virtual" span2><Segmented label="In-person or virtual" value={f.meetingMode} onChange={v => set('meetingMode', v)} options={[['In-Person', 'In-Person'], ['Virtual', 'Virtual']]} /></Field>
          </div>

          <div className="section-title">Employee</div>
          <div className="form-grid">
            <Field label="Employee Name" htmlFor="f-employee"><input type="text" id="f-employee" placeholder="Jane Doe" value={f.employeeName} onChange={e => set('employeeName', e.target.value)} /></Field>
            <Field label="Status"><Segmented label="Status" className="segmented status" value={f.status} onChange={v => set('status', v)} options={[['Enrolled', 'Enrolled'], ['Waived', 'Waived'], ['Follow-Up', 'Follow-Up']]} /></Field>
          </div>

          {enrolled && <>
            <div className="section-title">Enrollment &amp; Premium</div>
            <div className="form-grid">
              <Field label="Deduction Frequency" htmlFor="f-frequency">
                <select id="f-frequency" value={f.deductionFrequency} onChange={e => set('deductionFrequency', e.target.value)}>
                  {frequencies.map((x: any) => <option key={x.code} value={x.code}>{x.label}</option>)}
                </select></Field>
              <Field label="Deduction Amount" htmlFor="f-deduction" hint="Per pay period.">
                <input type="number" id="f-deduction" min="0" step="0.01" placeholder="0.00" value={f.deductionAmount} onChange={e => set('deductionAmount', e.target.value)} /></Field>
              <Field label="Carrier" htmlFor="f-carrier">
                <select id="f-carrier" value={f.carrier} onChange={e => set('carrier', e.target.value)}>
                  {(opts.data.carriers || []).map((c: string) => <option key={c}>{c}</option>)}
                </select></Field>
              <Field label="Total Annualized Premium" htmlFor="f-ap" hint="Auto-calculated: deduction amount × pay periods per year.">
                <input type="text" id="f-ap" readOnly className="ap-box" value={apPreview ? fmtCurrency(apPreview) : ''} /></Field>
            </div>
          </>}

          <div className="section-title">Referrals</div>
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

          <div className="section-title">Notes</div>
          <Field label="Special Notes" htmlFor="f-notes"><textarea id="f-notes" placeholder="Optional. Anything worth flagging for next visit or follow-up." value={f.notes} onChange={e => set('notes', e.target.value)} /></Field>

          <div style={{ marginTop: 14 }}><FieldError msg={error} /></div>
          <div style={{ display: 'flex', gap: 10, marginTop: 22 }}>
            <button type="submit" className="btn btn-primary" disabled={busy || none || locked}>{busy ? 'Saving…' : editing ? 'Save Changes' : 'Save Entry'}</button>
            {editing ? <button type="button" className="btn btn-secondary" onClick={() => navigate('/my-activity')}>Discard Changes</button>
              : <button type="button" className="btn btn-secondary" onClick={reset}>Clear</button>}
          </div>
        </form>
      </div></div>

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
                <td className="muted">{e.status === 'Enrolled' ? e.carrier : '—'}</td>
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
