/** Display formatting only. Business formulas live on the server (PRD §5); the client never recomputes them. */
export const fmtCurrency = (n: number | null | undefined) => '$' + Math.round(n || 0).toLocaleString('en-US');
export const fmtMoney2 = (n: number) =>
  '$' + (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmtPercent = (n: number | null | undefined) => (n == null || !isFinite(n) ? '—' : Math.round(n * 100) + '%');
export const fmtNumber = (n: number | null | undefined) => Math.round(n || 0).toLocaleString('en-US');

export function parseISO(iso: string) { return new Date(iso + 'T00:00:00'); }
// Every date PULSE shows is American style: mm/dd/yyyy.
const pad2 = (n: number) => String(n).padStart(2, '0');
/** mm/dd/yyyy */
export function usDate(d: Date) { return pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) + '/' + d.getFullYear(); }
/** ISO yyyy-mm-dd (or a timestamp) → mm/dd/yyyy */
export function fmtDate(iso?: string | null) {
  if (!iso) return '—';
  return usDate(parseISO(iso.slice(0, 10)));
}
/** Timestamp → mm/dd/yyyy h:mm AM */
export function fmtDateTime(ts?: string | null) {
  if (!ts) return '—';
  const d = new Date(ts);
  return usDate(d) + ' ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}
/** mm/dd/yyyy (kept as a separate name for range labels) */
export function fmtShort(d: Date) { return usDate(d); }
/** Wednesday, mm/dd/yyyy */
export function fmtLong(d: Date) { return d.toLocaleDateString('en-US', { weekday: 'long' }) + ', ' + usDate(d); }
/** Wed, mm/dd/yyyy */
export function fmtDow(d: Date) { return d.toLocaleDateString('en-US', { weekday: 'short' }) + ', ' + usDate(d); }
/** mm/dd/yyyy → ISO yyyy-mm-dd, or null if it isn't a real date. */
export function parseUS(s: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const [mm, dd, yyyy] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(yyyy, mm - 1, dd);
  if (d.getFullYear() !== yyyy || d.getMonth() !== mm - 1 || d.getDate() !== dd) return null;
  return yyyy + '-' + pad2(mm) + '-' + pad2(dd);
}
export function fmtTime(t?: string | null) {
  if (!t) return '';
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return h + (m ? ':' + String(m).padStart(2, '0') : '') + ' ' + ap;
}
export function isoLocal(d: Date) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
export function addDays(d: Date, n: number) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
/** Days from `today` (org date from the server) to iso. */
export function daysBetween(todayIso: string, iso: string) {
  return Math.round((parseISO(iso).getTime() - parseISO(todayIso).getTime()) / 86400000);
}
export function initials(name: string) { return name.split(' ').map(p => p[0]).join('').slice(0, 2).toUpperCase(); }
export const mapsUrl = (address: string) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address);
export const startOfWeek = (d: Date) => addDays(d, -d.getDay());

/** An activity entry's carriers: the distinct carriers on its Payroll Deduction rows, else its single carrier. */
export const carriersOf = (e: { carrier?: string | null; productLines?: { carrier: string }[] }) =>
  e.productLines?.length ? [...new Set(e.productLines.map(p => p.carrier))].join(', ') : e.carrier || '';
