import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, getAll, patch, post, qs } from '../api/client';
import { useAuth, useMe } from '../auth';
import { Shell } from '../components/Shell';
import { DateInput, ErrorBox, FieldError, KpiGrid, Loading, Modal, useToast } from '../components/ui';
import { addDays, fmtDow, fmtLong, fmtShort, fmtTime, isoLocal, mapsUrl, parseISO, startOfWeek } from '../lib/format';
import { timeOf } from './AgentDashboard';

const TYPES: Record<string, { label: string; work?: boolean }> = {
  enrollment: { label: 'Enrollment', work: true }, followup: { label: 'Follow-Up', work: true }, sitevisit: { label: 'Site Visit', work: true },
  meeting: { label: 'Team Meeting' }, training: { label: 'Training' }, timeoff: { label: 'Time Off' }, other: { label: 'Other' }, holiday: { label: 'Holiday' },
};
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
type View = 'month' | 'week' | 'agenda';

export default function CalendarPage() {
  const me = useMe();
  const { setPref } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const isAdmin = me.role === 'admin', isLeader = me.role === 'team_leader';
  const canAssign = isAdmin || isLeader;
  const today = parseISO(me.today);
  const [view, setView] = useState<View>((['month', 'week', 'agenda'].includes(me.preferences.calendarView) ? me.preferences.calendarView : 'month') as View);
  const [cursor, setCursor] = useState(today);
  const [teamId, setTeamId] = useState(isAdmin ? '' : me.user.teamId || '');
  const [member, setMember] = useState('');
  const [active, setActive] = useState<Set<string>>(new Set(Object.keys(TYPES)));
  const [detail, setDetail] = useState<any>(null);
  const [day, setDay] = useState<string | null>(null);
  const [form, setForm] = useState<{ mode: 'event' | 'assign'; date?: string; ev?: any; agentId?: string } | null>(null);

  const period = useMemo(() => {
    if (view === 'month') {
      const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1), last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
      return { start: first, end: last, gridStart: startOfWeek(first), gridEnd: addDays(startOfWeek(last), 6) };
    }
    if (view === 'week') { const s = startOfWeek(cursor); return { start: s, end: addDays(s, 6), gridStart: s, gridEnd: addDays(s, 6) }; }
    return { start: cursor, end: addDays(cursor, 27), gridStart: cursor, gridEnd: addDays(cursor, 27) };
  }, [view, cursor]);

  const teams = useQuery({ queryKey: ['teams'], queryFn: () => get('/teams') });
  const people = useQuery({ queryKey: ['users', 'active'], queryFn: () => getAll('/users?status=Active'), enabled: me.role !== 'agent' });
  const types = [...active].join(',');
  const base = { teamId, userId: member, types: active.size === Object.keys(TYPES).length ? undefined : types };
  const evq = useQuery({ queryKey: ['events', isoLocal(period.gridStart), isoLocal(period.gridEnd), base],
    queryFn: () => get('/events' + qs({ from: isoLocal(period.gridStart), to: isoLocal(period.gridEnd), ...base })) });
  const sumq = useQuery({ queryKey: ['events-summary', isoLocal(period.start), isoLocal(period.end), base], enabled: view === 'month',
    queryFn: () => get('/events' + qs({ from: isoLocal(period.start), to: isoLocal(period.end), ...base })) });
  const summary = (view === 'month' ? sumq.data : evq.data)?.summary;
  const events: any[] = evq.data?.items || [];
  const refetch = () => { qc.invalidateQueries({ queryKey: ['events'] }); qc.invalidateQueries({ queryKey: ['events-summary'] }); qc.invalidateQueries({ queryKey: ['assigned-work'] }); };

  // Deep links: ?ev=<id> opens an event; ?assign=1 or ?assign=<userId> opens Assign Work (REQ-CAL-09)
  useEffect(() => {
    const ev = sp.get('ev'), assign = sp.get('assign');
    if (ev) get(`/events/${ev}`).then(e => { setCursor(parseISO(e.date)); openDetail(e); }).catch(() => toast("That event isn't available."));
    if (assign && canAssign) setForm({ mode: 'assign', agentId: assign !== '1' ? assign : undefined });
    if (ev || assign) setSp({}, { replace: true });
  }, []); // eslint-disable-line

  const openDetail = (e: any) => {
    setDetail(e);
    if (e.isNew) post('/assignments/ack', { eventIds: [e.id] }).then(refetch);
  };
  const occursOn = (e: any, d: string) => e.date <= d && d <= (e.endDate || e.date);
  const eventsOn = (d: string) => events.filter(e => occursOn(e, d));
  const stateClass = (e: any) => (e.status === 'Completed' ? 'done' : e.isOverdue ? 'overdue' : '') + (e.isNew ? ' is-new' : '');
  const whoText = (e: any) => e.attendees.length ? e.attendees.map((a: any) => a.name).join(', ') : e.teamName || 'Everyone (company-wide)';
  const todayIso = me.today;
  const fieldPeople = (people.data || []).filter((u: any) => u.role !== 'admin' && (!teamId || u.teamId === teamId));

  const step = (dir: number) => setCursor(c => view === 'month' ? new Date(c.getFullYear(), c.getMonth() + dir, 1) : addDays(c, dir * (view === 'week' ? 7 : 28)));
  const label = view === 'month' ? cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    : (view === 'week' && evq.data ? 'Week ' + evq.data.weekNumber + ' · ' : '') + fmtShort(period.start) + ' – ' + fmtShort(period.end);

  const chip = (e: any) => (
    <button key={e.id} type="button" className={'ev-chip ' + stateClass(e)} style={{ ['--c' as any]: `var(--ev-${e.type})` }}
      title={`${timeOf(e)} · ${e.title} · ${whoText(e)}`} onClick={ev => { ev.stopPropagation(); openDetail(e); }}>
      {!e.allDay && <span className="t">{fmtTime(e.start).replace(':00', '').replace(' ', '').toLowerCase()}</span>}{e.title}
    </button>
  );
  const card = (e: any, onClick?: () => void) => (
    <button key={e.id} type="button" className={'ev-card ' + stateClass(e)} style={{ ['--c' as any]: `var(--ev-${e.type})` }} onClick={onClick || (() => openDetail(e))}>
      <span className="time">{timeOf(e)}{e.status === 'Completed' ? ' · Done' : e.isOverdue ? ' · Overdue' : ''}</span>
      <span className="ttl">{e.title}</span><span className="who">{whoText(e)}</span>
    </button>
  );

  const body = () => {
    if (evq.isLoading) return <Loading />;
    if (view === 'month') {
      const cells = [];
      for (let d = new Date(period.gridStart); d <= period.gridEnd; d = addDays(d, 1)) {
        const k = isoLocal(d), evs = eventsOn(k), outside = d.getMonth() !== cursor.getMonth();
        cells.push(
          <div key={k} className={'day-cell' + (outside ? ' outside' : '') + (k === todayIso ? ' today' : '')} onClick={() => setDay(k)}
            role="button" tabIndex={0} aria-label={fmtLong(d) + (evs.length ? `, ${evs.length} items` : '')} onKeyDown={e => { if (e.key === 'Enter') setDay(k); }}>
            <span className="day-num">{d.getDate()}</span>
            {evs.slice(0, 3).map(chip)}
            {evs.length > 3 && <span className="more-link">+{evs.length - 3} more</span>}
            {evs.length > 0 && <div className="day-dots">{evs.slice(0, 6).map(e => <span key={e.id} style={{ ['--c' as any]: `var(--ev-${e.type})` }} />)}</div>}
          </div>);
      }
      return <div className="month-grid">{DOW.map(d => <div key={d} className="dow">{d}</div>)}{cells}</div>;
    }
    if (view === 'week') {
      return <div className="week-grid">{Array.from({ length: 7 }, (_, i) => {
        const d = addDays(period.start, i), k = isoLocal(d), evs = eventsOn(k);
        return <div key={k} className={'week-col' + (k === todayIso ? ' today' : '')}>
          <div className="week-head" onClick={() => setDay(k)}><div className="d">{DOW[d.getDay()]}</div><div className="n">{d.getDate()}</div></div>
          <div className="week-body">{evs.length ? evs.map(e => card(e)) : <span className="faint" style={{ fontSize: 12, padding: 4 }}>—</span>}</div>
        </div>;
      })}</div>;
    }
    const days = [];
    for (let d = new Date(period.start); d <= period.end; d = addDays(d, 1)) {
      const k = isoLocal(d), evs = eventsOn(k);
      if (!evs.length) continue;
      days.push(<div key={k} className="agenda-day">
        <div className={'agenda-date' + (k === todayIso ? ' today' : '')}><strong>{fmtDow(d)}</strong>
          <span>{k === todayIso ? 'Today' : evs.length + ' item' + (evs.length > 1 ? 's' : '')}</span></div>
        <div className="agenda-list">{evs.map(e => (
          <button key={e.id} type="button" className="agenda-row" style={{ ['--c' as any]: `var(--ev-${e.type})` }} onClick={() => openDetail(e)}>
            <span className="time">{timeOf(e)}</span>
            <span className="main"><strong>{e.title}</strong><span>{whoText(e)}{e.location && !e.title.includes(e.location.name) ? ' · ' + e.location.name : ''}</span></span>
            <span>{e.isNew && <><span className="badge badge-red">New</span> </>}{e.status === 'Completed' ? <span className="badge badge-green">Completed</span>
              : e.isOverdue ? <span className="badge badge-red">Overdue</span> : e.status ? <span className="badge badge-blue">Assigned</span>
                : <span className="badge type-badge" style={{ ['--c' as any]: `var(--ev-${e.type})` }}>{TYPES[e.type].label}</span>}</span>
          </button>))}</div>
      </div>);
    }
    return days.length ? <>{days}</> : <div className="empty-state">Nothing scheduled in these four weeks for the selected filters.</div>;
  };

  const s = summary;
  const title = isAdmin ? 'Company Calendar' : isLeader ? 'Team Calendar' : 'My Calendar';
  return (
    <Shell title={title}>
      <div className="page-header">
        <div><h1>{title}</h1>
          <p className="sub">{isAdmin ? 'Company-wide schedule. Assign work to agents and track it here.' : isLeader
            ? `${me.team?.name} — your calendar and your team's. Use the Person filter to switch between them.` : 'Your assigned work, appointments and team meetings.'}</p></div>
        <div className="cal-actions">
          <button className="btn btn-secondary" onClick={() => setForm({ mode: 'event' })}>+ Add Event</button>
          {canAssign && <button className="btn btn-primary" onClick={() => setForm({ mode: 'assign', agentId: member || undefined })}>+ Assign Work</button>}
        </div>
      </div>

      <div className="filter-bar">
        {me.role !== 'agent' && <>
          <div className="field"><label htmlFor="f-team">Team</label>
            <select id="f-team" value={teamId} disabled={!isAdmin} onChange={e => { setTeamId(e.target.value); setMember(''); }}>
              {isAdmin && <option value="">All Teams</option>}
              {(teams.data?.items || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select></div>
          <div className="field"><label htmlFor="f-member">Person</label>
            <select id="f-member" value={member} onChange={e => setMember(e.target.value)}>
              <option value="">{isLeader ? 'Whole team' : 'Everyone'}</option>
              {isLeader && <option value={me.user.id}>My calendar</option>}
              {fieldPeople.filter((u: any) => u.id !== me.user.id).map((u: any) => <option key={u.id} value={u.id}>{u.name}{u.role === 'team_leader' ? ' (Leader)' : ''}</option>)}
            </select></div>
        </>}
        <div className="field" style={{ flex: 1, minWidth: 240 }}><label>Show</label>
          <div className="type-chips">{Object.entries(TYPES).map(([k, t]) => (
            <button key={k} type="button" className={'type-chip' + (active.has(k) ? '' : ' off')} style={{ ['--c' as any]: `var(--ev-${k})` }} aria-pressed={active.has(k)}
              onClick={() => { const n = new Set(active); n.has(k) ? n.delete(k) : n.add(k); setActive(n); }}><span className="sw" />{t.label}</button>
          ))}</div></div>
      </div>

      <ErrorBox error={evq.error} />
      {s && <KpiGrid cards={[
        { label: 'Interviews Scheduled', value: s.interviewsScheduled, sub: s.interviewsScheduled ? `${s.interviewsCompleted} completed · enrollment sessions + follow-ups` : 'Enrollment sessions + follow-ups' },
        { label: 'Assigned Work', value: s.assignedWork, sub: 'In this period' },
        { label: 'Completed', value: s.completed, sub: s.assignedWork ? Math.round(s.completed / s.assignedWork * 100) + '% of assigned' : 'No work scheduled' },
        { label: 'Overdue', value: s.overdue, sub: 'Past date, not marked complete', danger: s.overdue > 0 },
        { label: 'Time Off', value: s.timeOff, sub: 'Out-of-office blocks' },
      ]} />}

      <div className="card">
        <div className="cal-toolbar">
          <div className="cal-nav">
            <button className="btn btn-secondary btn-sm nav-arrow" aria-label="Previous" onClick={() => step(-1)}>‹</button>
            <button className="btn btn-secondary btn-sm" onClick={() => setCursor(today)}>Today</button>
            <button className="btn btn-secondary btn-sm nav-arrow" aria-label="Next" onClick={() => step(1)}>›</button>
            <span className="cal-period">{label}</span>
          </div>
          <div className="range-tabs" role="group" aria-label="Calendar view">
            {(['month', 'week', 'agenda'] as View[]).map(v => <button key={v} type="button" className={view === v ? 'active' : ''} aria-pressed={view === v}
              onClick={() => { setView(v); setPref('calendarView', v); }}>{v[0].toUpperCase() + v.slice(1)}</button>)}
          </div>
        </div>
        <div>{body()}</div>
      </div>

      <Modal open={!!day} title={day ? fmtLong(parseISO(day)) : ''} onClose={() => setDay(null)} wide
        footer={<><button className="btn btn-secondary" onClick={() => { const d = day!; setDay(null); setForm({ mode: 'event', date: d }); }}>+ Add Event</button>
          {canAssign && <button className="btn btn-primary" onClick={() => { const d = day!; setDay(null); setForm({ mode: 'assign', date: d }); }}>+ Assign Work</button>}</>}>
        <div className="day-list">{day && (eventsOn(day).length ? eventsOn(day).map(e => card(e, () => { setDay(null); openDetail(e); })) : <div className="empty-state">Nothing scheduled.</div>)}</div>
      </Modal>

      <EventDetail ev={detail} onClose={() => setDetail(null)} onChanged={refetch}
        onEdit={e => { setDetail(null); setForm({ mode: canAssign && TYPES[e.type].work && e.assignedBy ? 'assign' : 'event', ev: e }); }} />
      {form && <EventForm {...form} people={me.role === 'agent' ? [] : (people.data || []).filter((u: any) => u.role !== 'admin')} teams={teams.data?.items || []}
        personalTypes={evq.data?.personalTypes || []} defaultDate={cursor >= today ? isoLocal(cursor) : me.today}
        onClose={() => setForm(null)} onSaved={(ev, msg) => { setForm(null); setCursor(parseISO(ev.date)); refetch(); toast(msg); }} />}
    </Shell>
  );
}

function EventDetail({ ev, onClose, onChanged, onEdit }: { ev: any; onClose: () => void; onChanged: () => void; onEdit: (e: any) => void }) {
  const toast = useToast();
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(false), [ev]);
  if (!ev) return null;
  const dateText = ev.endDate && ev.endDate !== ev.date
    ? `${fmtShort(parseISO(ev.date))} – ${fmtShort(parseISO(ev.endDate))}` : fmtLong(parseISO(ev.date));
  const who = ev.attendees.length ? ev.attendees.map((a: any) => a.name).join(', ') : ev.teamName || 'Everyone (company-wide)';
  const act = async (fn: () => Promise<any>, msg: string) => {
    try { await fn(); onChanged(); onClose(); toast(msg); }
    catch (e: any) { toast(e.code === 'STALE_VERSION' ? 'This event changed. Reload to see the latest.' : e.message); }
  };
  return (
    <Modal open title={ev.title} onClose={onClose} wide footer={<>
      {ev.canEdit && <button className="btn btn-ghost" style={{ color: 'var(--red)' }}
        onClick={() => armed ? act(() => del(`/events/${ev.id}`, ev.version), 'Event deleted') : setArmed(true)}>{armed ? 'Click again to delete' : 'Delete'}</button>}
      <span className="spacer" />
      {ev.canEdit && <button className="btn btn-secondary" onClick={() => onEdit(ev)}>Edit</button>}
      {ev.canComplete && <button className={'btn ' + (ev.status === 'Completed' ? 'btn-secondary' : 'btn-primary')}
        onClick={() => act(() => post(`/events/${ev.id}/complete`, { completed: ev.status !== 'Completed' }, ev.version), ev.status === 'Completed' ? 'Reopened' : 'Marked complete')}>
        {ev.status === 'Completed' ? 'Reopen' : 'Mark Complete'}</button>}
      {!ev.canEdit && !ev.canComplete && <button className="btn btn-secondary" onClick={onClose}>Close</button>}
    </>}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <span className="badge type-badge" style={{ ['--c' as any]: `var(--ev-${ev.type})` }}>{TYPES[ev.type].label}</span>
        {ev.isNew && <span className="badge badge-red">New</span>}
        {ev.status && (ev.status === 'Completed' ? <span className="badge badge-green">Completed</span> : ev.isOverdue ? <span className="badge badge-red">Overdue</span> : <span className="badge badge-blue">Assigned</span>)}
      </div>
      <dl className="detail-rows">
        <dt>When</dt><dd>{dateText}<br /><span className="muted">{timeOf(ev)}</span></dd>
        <dt>{ev.status ? 'Assigned to' : 'Who'}</dt><dd>{who}</dd>
        {ev.teamName && <><dt>Team</dt><dd>{ev.teamName}</dd></>}
        {ev.location && <><dt>Location</dt><dd>{ev.location.name}{ev.location.accountName !== ev.location.name && <><br /><span className="muted">{ev.location.accountName}</span></>}
          {ev.location.address && <><br /><span className="muted">{ev.location.address}</span><br />
            <a className="btn btn-ghost btn-sm" style={{ paddingLeft: 0 }} href={mapsUrl(ev.location.address)} target="_blank" rel="noopener noreferrer">Get directions ↗</a></>}</dd></>}
        {ev.type === 'enrollment' && <><dt>Interviews</dt><dd>{ev.interviews ? ev.interviews + ' scheduled' : <span className="muted">Not set</span>}</dd></>}
        {ev.type === 'followup' && <><dt>Interviews</dt><dd>1 (follow-up)</dd></>}
        {ev.assignedByName && <><dt>Assigned by</dt><dd>{ev.assignedByName}</dd></>}
        {ev.notes && <><dt>Notes</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{ev.notes}</dd></>}
      </dl>
    </Modal>
  );
}

function EventForm({ mode, date, ev, agentId, people, teams, personalTypes, defaultDate, onClose, onSaved }: {
  mode: 'event' | 'assign'; date?: string; ev?: any; agentId?: string; people: any[]; teams: any[]; personalTypes: string[];
  defaultDate: string; onClose: () => void; onSaved: (ev: any, msg: string) => void;
}) {
  const me = useMe();
  const isAdmin = me.role === 'admin', isLeader = me.role === 'team_leader';
  const types = mode === 'assign' ? ['enrollment', 'followup'] : personalTypes;
  const typeOpts = ev && !types.includes(ev.type) ? [...types, ev.type] : types;
  const d0 = date || ev?.date || defaultDate;
  const assignable = isAdmin ? people : people.filter(u => u.teamId === me.user.teamId);
  const initialWho = ev ? (ev.userIds.length ? 'user:' + ev.userIds[0] : ev.teamId ? 'team:' + ev.teamId : 'company') : '';
  const [f, setF] = useState({
    type: ev?.type || typeOpts[0], agentId: ev?.userIds?.[0] || (agentId && assignable.some(u => u.id === agentId) ? agentId : ''),
    agent2: ev?.userIds?.[1] || '', who: initialWho, locationId: ev?.locationId || '', title: ev?.title || '',
    from: ev?.date || d0, to: ev?.endDate || ev?.date || d0, start: ev?.start || '09:00',
    end: ev?.end || (mode === 'assign' ? '11:00' : '10:00'), notes: ev?.notes || '', interviews: ev?.interviews ? String(ev.interviews) : '',
  });
  const [err, setErr] = useState('');
  const set = (k: string, v: string) => setF(s => ({ ...s, [k]: v }));
  // Picking a first day after the last day moves the last day with it.
  const setFrom = (v: string) => setF(s => ({ ...s, from: v, to: !s.to || (v && s.to < v) ? v : s.to }));
  const personLoc = mode === 'event' && (f.type === 'followup' || f.type === 'sitevisit');
  const showWho = mode === 'event' && !(personLoc && !isAdmin && !isLeader);

  const whoOptions = (): [string, string][] => {
    if (f.type === 'training' || (f.type === 'meeting' && isAdmin))
      return [...(f.type === 'training' ? [['company', 'Everyone (company-wide)'] as [string, string]] : []), ...teams.map((t: any) => ['team:' + t.id, t.name] as [string, string])];
    if (f.type === 'other' && isAdmin)
      return [['company', 'Everyone (company-wide)'], ...teams.map((t: any) => ['team:' + t.id, t.name] as [string, string]),
        ...assignable.map(u => ['user:' + u.id, u.name] as [string, string])];
    if (f.type === 'meeting') return [['team:' + me.user.teamId, 'Entire ' + me.team?.name]];
    if (!isAdmin && !isLeader) return [['user:' + me.user.id, `Me (${me.user.name})`]];
    return assignable.map(u => ['user:' + u.id, u.name]);
  };
  const who = whoOptions();
  useEffect(() => { if (showWho && !who.some(([v]) => v === f.who)) set('who', who[0]?.[0] || ''); }, [f.type]); // eslint-disable-line
  const locAgent = mode === 'assign' ? f.agentId : (f.who.startsWith('user:') ? f.who.slice(5) : me.user.id);
  const locs = useQuery({ queryKey: ['loc-options', locAgent], enabled: !!locAgent && (mode === 'assign' || personLoc) && !(me.role === 'admin' && locAgent === me.user.id),
    queryFn: () => get('/calendar/location-options?agentId=' + locAgent) });

  const save = async () => {
    setErr('');
    if (!f.from || !f.to) return setErr(f.type === 'timeoff' ? 'Choose the first and last day off.' : 'Choose the first and last day.');
    if (f.to < f.from) return setErr('The last day must be on or after the first day.');
    const body: any = { mode, type: f.type, notes: f.notes, date: f.from, endDate: f.to };
    if (f.type !== 'timeoff') { body.start = f.start; body.end = f.end; }
    if (mode === 'assign') {
      Object.assign(body, { agentId: f.agentId || null, secondAgentId: f.type === 'enrollment' && f.agent2 ? f.agent2 : null,
        locationId: f.locationId || null, interviews: f.type === 'enrollment' ? (parseInt(f.interviews) || null) : null });
    } else {
      body.who = showWho ? f.who : 'user:' + me.user.id;
      body.title = f.title; body.locationId = personLoc ? f.locationId || null : null;
    }
    try {
      const saved = ev ? await patch(`/events/${ev.id}`, body, ev.version) : await post('/events', body);
      onSaved(saved, ev ? 'Changes saved' : mode === 'assign' ? 'Work assigned to ' + (saved.attendees[0]?.name || '') : 'Event added');
    } catch (e: any) { setErr(e.code === 'STALE_VERSION' ? 'This event changed. Close and reopen to see the latest.' : e.message); }
  };

  const agentSelect = (id: string, value: string, onChange: (v: string) => void, allowNone: boolean, exclude?: string) => {
    const byTeam = teams.filter((t: any) => assignable.some(u => u.teamId === t.id));
    const opt = (u: any) => <option key={u.id} value={u.id} disabled={u.id === exclude}>{u.name}{u.role === 'team_leader' ? ' (Leader)' : ''}</option>;
    return <select id={id} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{allowNone ? '— None —' : 'Select an agent…'}</option>
      {byTeam.length > 1 ? byTeam.map((t: any) => <optgroup key={t.id} label={`${t.name} · ${t.regionName}`}>{assignable.filter(u => u.teamId === t.id).map(opt)}</optgroup>) : assignable.map(opt)}
    </select>;
  };

  return (
    <Modal open wide title={ev ? (mode === 'assign' ? 'Edit Assigned Work' : 'Edit Event') : (mode === 'assign' ? 'Assign Work' : 'Add Event')} onClose={onClose}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>{ev ? 'Save Changes' : mode === 'assign' ? 'Assign' : 'Add Event'}</button></>}>
      <div className="field-group"><label htmlFor="ev-type">Type</label>
        <select id="ev-type" value={f.type} onChange={e => set('type', e.target.value)}>{typeOpts.map(k => <option key={k} value={k}>{TYPES[k].label}</option>)}</select></div>
      {mode === 'assign' && <div className="field-group"><label htmlFor="ev-agent">Assign to</label>{agentSelect('ev-agent', f.agentId, v => set('agentId', v), false)}</div>}
      {f.type === 'enrollment' && <div className="field-group"><label htmlFor="ev-interviews">Interviews scheduled</label>
        <input type="number" id="ev-interviews" min={1} max={200} step={1} inputMode="numeric" value={f.interviews} onChange={e => set('interviews', e.target.value)} />
        <span className="hint">How many employee interviews are booked for this session. Counts toward the agent's weekly Interviews Remaining.</span></div>}
      {mode === 'assign' && f.type === 'enrollment' && <div className="field-group"><label htmlFor="ev-agent2">Second agent <span className="hint">(optional)</span></label>
        {agentSelect('ev-agent2', f.agent2, v => set('agent2', v), true, f.agentId)}</div>}
      {showWho && <div className="field-group"><label htmlFor="ev-who">Who</label>
        <select id="ev-who" value={f.who} onChange={e => set('who', e.target.value)}>{who.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>}
      {(mode === 'assign' || personLoc) && <div className="field-group"><label htmlFor="ev-location">Location{f.type === 'followup' && <span className="hint"> (optional)</span>}</label>
        <select id="ev-location" value={f.locationId} onChange={e => set('locationId', e.target.value)} disabled={!locs.data}>
          {!locs.data ? <option value="">Choose an agent first</option> : <>
            <option value="">Select a location…</option>
            {locs.data.assigned.length > 0 && <optgroup label={`Assigned to ${locs.data.agentName}`}>{locs.data.assigned.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</optgroup>}
            {locs.data.region.length > 0 && <optgroup label={`Other ${locs.data.regionName} locations`}>{locs.data.region.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</optgroup>}
          </>}
        </select></div>}
      {!(mode === 'assign' || personLoc) && <div className="field-group"><label htmlFor="ev-title">Title</label>
        <input type="text" id="ev-title" value={f.title} onChange={e => set('title', e.target.value)}
          placeholder={({ training: 'e.g. Carrier product training', meeting: 'e.g. Team huddle', timeoff: 'e.g. Vacation', other: 'e.g. Dentist appointment' } as any)[f.type] || ''} /></div>}
      <div className="form-grid">
        <div className="field-group"><label htmlFor="ev-from">{f.type === 'timeoff' ? 'From' : 'Date'}</label><DateInput id="ev-from" value={f.from} onChange={setFrom} /></div>
        <div className="field-group"><label htmlFor="ev-to">{f.type === 'timeoff' ? 'To' : 'Through'}</label>
          <DateInput id="ev-to" value={f.to} min={f.from} onChange={v => set('to', v)} />
          {f.type !== 'timeoff' && <span className="hint">Pick a later day for an event that spans several days.</span>}</div>
      </div>
      {f.type !== 'timeoff' && <div className="form-grid">
        <div className="field-group"><label htmlFor="ev-start">Start time</label><input type="time" id="ev-start" step={900} value={f.start} onChange={e => set('start', e.target.value)} /></div>
        <div className="field-group"><label htmlFor="ev-end">End time</label><input type="time" id="ev-end" step={900} value={f.end} onChange={e => set('end', e.target.value)} /></div>
      </div>}
      <div className="field-group"><label htmlFor="ev-notes">Notes</label>
        <textarea id="ev-notes" placeholder="Instructions, contacts, what to bring…" value={f.notes} onChange={e => set('notes', e.target.value)} /></div>
      <FieldError msg={err} />
    </Modal>
  );
}
