import { createContext, InputHTMLAttributes, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtDate, isoLocal, parseUS } from '../lib/format';

// ---------------- Icons (same paths as the mockup) ----------------
const ICON_PATHS: Record<string, string> = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  barchart: '<path d="M3 3v18h18"/><rect x="7" y="12" width="3" height="6"/><rect x="12" y="8" width="3" height="10"/><rect x="17" y="5" width="3" height="13"/>',
  building: '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 21v-4h6v4"/><path d="M8 7h.01M12 7h.01M16 7h.01M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01"/>',
  clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><rect x="9" y="2" width="6" height="4" rx="1"/><path d="M9 12l2 2 4-4"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.2c2.4.4 4.5 2.4 4.5 5.8"/>',
  upload: '<path d="M12 16V4"/><path d="M6 10l6-6 6 6"/><path d="M4 20h16"/>',
  report: '<path d="M6 3h9l5 5v13H6z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6M9 9h2"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 20 3"/><path d="M16 7l3 3"/><path d="M14 9l2 2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M8 3v4M16 3v4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18Z"/>',
  settings: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  menu: '<path d="M3 6h18"/><path d="M3 12h18"/><path d="M3 18h18"/>',
  chevron: '<path d="M15 6l-6 6 6 6"/>',
  chevrondown: '<path d="M6 9l6 6 6-6"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.4M12 19.1v2.4M4.4 4.4l1.7 1.7M17.9 17.9l1.7 1.7M2.5 12h2.4M19.1 12h2.4M4.4 19.6l1.7-1.7M17.9 6.1l1.7-1.7"/>',
  moon: '<path d="M20.5 13.4A8.5 8.5 0 1 1 10.6 3.5a6.8 6.8 0 0 0 9.9 9.9Z"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  trend: '<path d="M4 4v16h16"/><path d="M7 15l4-4 3 3 5-6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  arrowright: '<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>',
  download: '<path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/>',
  xcircle: '<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/>',
  trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/><path d="M9 7V4h6v3"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
  power: '<path d="M12 3v9"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/>',
  eyeoff: '<path d="M9.9 5.2A9.6 9.6 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-2.9 3.8"/><path d="M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7c1.9 0 3.6-.6 5-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3 3l18 18"/>',
};

export function Icon({ name }: { name: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] || '' }} />;
}

/** Icon-only row action with a tooltip (data-tip) and an accessible label. Pass `to` for a link. */
export function IconAction({ icon, tip, label, onClick, to, tone }: {
  icon: string; tip: string; label?: string; onClick?: () => void; to?: string; tone?: 'danger' | 'ok';
}) {
  const cls = 'row-icon-btn' + (tone === 'danger' ? ' warn' : tone === 'ok' ? ' ok' : '');
  if (to) return <Link className={cls} to={to} data-tip={tip} aria-label={label || tip}><Icon name={icon} /></Link>;
  return <button type="button" className={cls} data-tip={tip} aria-label={label || tip} onClick={onClick}><Icon name={icon} /></button>;
}

/** Right-aligned group of IconActions for the last column of a table row. */
export function RowActions({ children }: { children: ReactNode }) {
  return <div className="row-actions">{children}</div>;
}

/** A date field that always reads mm/dd/yyyy, whatever the browser's language. Type it, or pick it from the calendar.
 *  `value` and `onChange` use ISO yyyy-mm-dd ('' when empty or not yet a full, real date). */
export function DateInput({ id, value, onChange, min, max, disabled, ariaLabel }: {
  id?: string; value: string; onChange: (iso: string) => void; min?: string; max?: string; disabled?: boolean; ariaLabel?: string;
}) {
  const shown = value ? fmtDate(value) : '';
  const [text, setText] = useState(shown);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => { if (parseUS(text) !== (value || null)) setText(shown); }, [value]); // eslint-disable-line
  const type = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 8);
    const t = digits.length > 4 ? `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
      : digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
    setText(t);
    const iso = parseUS(t);
    if (iso) onChange(iso); else if (!t) onChange('');
  };
  const bad = text.length === 10 && (!parseUS(text) || (min && parseUS(text)! < min) || (max && parseUS(text)! > max));
  return <div className="date-wrap">
    <input type="text" id={id} inputMode="numeric" placeholder="mm/dd/yyyy" maxLength={10} autoComplete="off"
      value={text} disabled={disabled} aria-label={ariaLabel} aria-invalid={bad || undefined}
      onChange={e => type(e.target.value)} onBlur={() => { if (!parseUS(text)) setText(shown); }} />
    <button type="button" className="date-pick" tabIndex={-1} disabled={disabled} aria-label="Open calendar" title="Open calendar"
      onClick={() => { const p = picker.current; if (!p) return; try { p.showPicker(); } catch { p.focus(); p.click(); } }}>
      <Icon name="calendar" />
    </button>
    <input ref={picker} type="date" className="date-native" tabIndex={-1} aria-hidden="true" min={min} max={max}
      value={value || ''} onChange={e => { onChange(e.target.value); setText(e.target.value ? fmtDate(e.target.value) : ''); }} />
  </div>;
}

/** A password input with an eye button that shows or hides what was typed. */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [show, setShow] = useState(false);
  return <div className="pw-wrap">
    <input {...props} type={show ? 'text' : 'password'} />
    <button type="button" className="pw-toggle" onClick={() => setShow(!show)} aria-pressed={show}
      aria-label={show ? 'Hide password' : 'Show password'} title={show ? 'Hide password' : 'Show password'}>
      <Icon name={show ? 'eyeoff' : 'eye'} />
    </button>
  </div>;
}

/** The JM Benefits emblem (files in public/brand). "auto" follows the light/dark theme; "dark" always uses the
 *  dark artwork, for surfaces that are dark in both themes (the login hero). */
export function BrandMark({ variant = 'auto' }: { variant?: 'auto' | 'dark' }) {
  if (variant === 'dark') return <img className="brand-img brand-img-tile" src="/brand/mark-dark.png" alt="" aria-hidden="true" />;
  return <>
    <img className="brand-img brand-img-light" src="/brand/mark-light.png" alt="" aria-hidden="true" />
    <img className="brand-img brand-img-dark brand-img-tile" src="/brand/mark-dark.png" alt="" aria-hidden="true" />
  </>;
}

// ---------------- Toast ----------------
const ToastCtx = createContext<(text: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  const [show, setShow] = useState(false);
  const timer = useRef<number>();
  const toast = useCallback((t: string) => {
    setText(t); setShow(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setShow(false), 2800);
  }, []);
  return (
    <ToastCtx.Provider value={toast}>
      {children}
      <div className={'toast' + (show ? ' show' : '')} role="status" aria-live="polite"><span className="dot" /><span>{text}</span></div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------------- Modal ----------------
export function Modal({ open, title, onClose, children, footer, wide, maxWidth }: {
  open: boolean; title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; maxWidth?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    window.setTimeout(() => {
      const el = ref.current?.querySelector<HTMLElement>('input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea, button.btn-primary');
      el?.focus();
    }, 0);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-overlay open" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={'modal' + (wide ? ' wide' : '')} style={maxWidth ? { maxWidth } : undefined} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} ref={ref}>
        <div className="modal-header"><h3>{title}</h3><button className="close-x" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

// ---------------- Confirm ----------------
type ConfirmOpts = { title: string; body: ReactNode; confirmLabel?: string; danger?: boolean; infoOnly?: boolean };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>(resolve => setState({ ...o, resolve })), []);
  const close = (v: boolean) => { state?.resolve(v); setState(null); };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Modal open={!!state} title={state?.title || ''} onClose={() => close(false)} maxWidth={440}
        footer={state?.infoOnly
          ? <button className="btn btn-primary" onClick={() => close(false)}>OK</button>
          : <>
            <button className="btn btn-secondary" onClick={() => close(false)}>Cancel</button>
            <button className={'btn ' + (state?.danger ? 'btn-danger' : 'btn-primary')} onClick={() => close(true)}>{state?.confirmLabel || 'Confirm'}</button>
          </>}>
        <p className="sub">{state?.body}</p>
      </Modal>
    </ConfirmCtx.Provider>
  );
}
export const useConfirm = () => useContext(ConfirmCtx);

// ---------------- Range control (Today / Week / Month / Year / Custom) ----------------
export type RangeState = { range: string; start?: string; end?: string };
export function rangeQuery(r: RangeState) {
  return { range: r.range, start: r.range === 'custom' ? r.start : undefined, end: r.range === 'custom' ? r.end : undefined };
}

export function RangeControl({ value, onChange, today, custom = true }: {
  value: RangeState; onChange: (r: RangeState) => void; today: string; custom?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState(value.start || '');
  const [e, setE] = useState(value.end || today);
  const [err, setErr] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDoc = (ev: MouseEvent) => { if (wrap.current && !wrap.current.contains(ev.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  const label = value.range === 'custom' && value.start && value.end ? `${fmtDate(value.start)} – ${fmtDate(value.end)}` : 'Custom';
  const tabs: [string, string][] = [['today', 'Today'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year']];
  return (
    <div className="range-tabs-wrap" ref={wrap}>
      <div className="range-tabs" role="group" aria-label="Date range">
        {tabs.map(([k, l]) => (
          <button key={k} type="button" className={value.range === k ? 'active' : ''} aria-pressed={value.range === k}
            onClick={() => { setOpen(false); onChange({ range: k }); }}>{l}</button>
        ))}
        {custom && <button type="button" className={value.range === 'custom' ? 'active' : ''} aria-expanded={open}
          onClick={() => {
            if (!open) {
              const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() - 29);
              setS(value.start || isoLocal(d)); setE(value.end || today); setErr(false);
            }
            setOpen(!open);
          }}>{label}</button>}
      </div>
      <div className={'custom-range-popover' + (open ? ' open' : '')}>
        <div className="field-group" style={{ marginBottom: 10 }}>
          <label htmlFor="rc-start">Start Date</label>
          <DateInput id="rc-start" value={s} max={today} onChange={setS} />
        </div>
        <div className="field-group" style={{ marginBottom: 6 }}>
          <label htmlFor="rc-end">End Date</label>
          <DateInput id="rc-end" value={e} max={today} onChange={setE} />
        </div>
        {err && <div className="hint" style={{ color: 'var(--red)', marginBottom: 8 }}>End date must be on or after the start date.</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(false)}>Cancel</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => {
            if (!s || !e || e < s) { setErr(true); return; }
            setOpen(false); onChange({ range: 'custom', start: s, end: e });
          }}>Apply</button>
        </div>
      </div>
    </div>
  );
}

// ---------------- KPI cards ----------------
export type Kpi = { label: string; value: ReactNode; sub?: ReactNode; accent?: boolean; danger?: boolean; to?: string };
export function KpiGrid({ cards }: { cards: Kpi[] }) {
  return (
    <div className="kpi-grid">
      {cards.map(c => {
        const body = <>
          <div className="kpi-label">{c.label}</div>
          <div className="kpi-value" style={c.danger ? { color: 'var(--red)' } : undefined}>{c.value}</div>
          {c.sub && <div className="kpi-sub">{c.sub}</div>}
        </>;
        const cls = 'kpi-card' + (c.accent ? ' accent' : '');
        return c.to
          ? <Link key={c.label} to={c.to} className={cls + ' kpi-link'} title={`See the ${c.label} breakdown`}>{body}</Link>
          : <div key={c.label} className={cls}>{body}</div>;
      })}
    </div>
  );
}

export function Loading({ text = 'Loading…' }: { text?: string }) { return <div className="loading">{text}</div>; }
export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error-box" role="alert">{(error as Error).message || 'Something went wrong.'}</div>;
}

export function PillTabs<T extends string>({ value, options, onChange, style, label }: {
  value: T; options: [T, ReactNode][]; onChange: (v: T) => void; style?: React.CSSProperties; label?: string;
}) {
  return (
    <div className="pill-tabs" style={style} role="group" aria-label={label}>
      {options.map(([k, l]) => (
        <button key={k} type="button" className={value === k ? 'active' : ''} aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, className = 'segmented', label }: {
  value: T; options: [T, string][]; onChange: (v: T) => void; className?: string; label?: string;
}) {
  return (
    <div className={className} role="group" aria-label={label}>
      {options.map(([k, l]) => (
        <button key={k} type="button" data-val={k} className={value === k ? 'active' : ''} aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>
      ))}
    </div>
  );
}

/** A dropdown you can type into to filter a long list. `value` is the selected option's value ('' = the empty option).
 *  Matches anywhere in the label, ignoring case. Arrow keys move, Enter picks, Escape closes and restores the selection. */
export type ComboOption = { value: string; label: string };
const COMBO_MAX = 100;
export function ComboBox({ id, value, options, onChange, emptyLabel, placeholder, disabled, loading }: {
  id: string; value: string; options: ComboOption[]; onChange: (v: string) => void;
  emptyLabel: string; placeholder?: string; disabled?: boolean; loading?: boolean;
}) {
  const selectedLabel = options.find(o => o.value === value)?.label ?? '';
  const [text, setText] = useState(selectedLabel);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = id + '-list';

  // Show the selected option's name whenever the selection (or its list) changes from outside.
  useEffect(() => { if (!open) setText(selectedLabel); }, [selectedLabel, open]);

  const q = typed ? text.trim().toLowerCase() : '';
  const matches = q ? options.filter(o => o.label.toLowerCase().includes(q)) : options;
  const shown = matches.slice(0, COMBO_MAX);
  const items: ComboOption[] = q ? shown : [{ value: '', label: emptyLabel }, ...shown];

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const openList = () => {
    if (disabled) return;
    setOpen(true); setTyped(false);
    const i = items.findIndex(o => o.value === value);
    setActive(i < 0 ? 0 : i);
  };
  const close = () => { setOpen(false); setTyped(false); setText(selectedLabel); };
  const pick = (o: ComboOption) => { onChange(o.value); setOpen(false); setTyped(false); setText(o.value ? o.label : ''); };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return openList();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      setActive(a => Math.max(0, Math.min(items.length - 1, a + d)));
    } else if (e.key === 'Enter') {
      if (open && items[active]) { e.preventDefault(); pick(items[active]); }
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); close(); }
    }
  };

  return (
    <div className="combo">
      <input type="text" id={id} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={open && items[active] ? `${id}-opt-${active}` : undefined}
        autoComplete="off" spellCheck={false} disabled={disabled}
        placeholder={loading ? 'Loading…' : (placeholder ?? emptyLabel)} value={text}
        onFocus={e => { openList(); e.target.select(); }} onClick={() => { if (!open) openList(); }}
        onBlur={close} onKeyDown={onKey}
        onChange={e => { setText(e.target.value); setTyped(true); setOpen(true); setActive(0); }} />
      <span className="combo-caret" aria-hidden="true"><Icon name="chevrondown" /></span>
      {open && (
        <ul className="combo-list" id={listId} role="listbox" ref={listRef}>
          {items.map((o, i) => (
            <li key={o.value || '__empty'} id={`${id}-opt-${i}`} data-idx={i} role="option" aria-selected={o.value === value}
              className={(i === active ? 'active ' : '') + (o.value === value ? 'selected' : '') + (o.value ? '' : ' combo-empty-opt')}
              onMouseDown={e => { e.preventDefault(); pick(o); }} onMouseEnter={() => setActive(i)}>{o.label}</li>
          ))}
          {q && !matches.length && <li className="combo-note" role="presentation">No matches for “{text.trim()}”</li>}
          {matches.length > COMBO_MAX && <li className="combo-note" role="presentation">Showing {COMBO_MAX} of {matches.length}. Keep typing to narrow the list.</li>}
        </ul>
      )}
    </div>
  );
}

export function Field({ label, htmlFor, hint, children, span2, id }: {
  label: ReactNode; htmlFor?: string; hint?: ReactNode; children: ReactNode; span2?: boolean; id?: string;
}) {
  return (
    <div className={'field-group' + (span2 ? ' span2' : '')} id={id}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export function FieldError({ msg }: { msg?: string | null }) {
  return msg ? <p className="field-error" role="alert">{msg}</p> : null;
}

export const errMsg = (e: unknown) => (e as Error)?.message || 'Something went wrong.';
