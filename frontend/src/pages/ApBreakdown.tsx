import { Fragment, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get, qs } from '../api/client';
import { useMe } from '../auth';
import { Shell } from '../components/Shell';
import { ErrorBox, KpiGrid, Loading, RangeControl, RangeState, rangeQuery } from '../components/ui';
import { fmtCurrency, fmtDate, fmtNumber, fmtPercent } from '../lib/format';

const FILTER_KEYS = ['regionId', 'teamId', 'agentId', 'accountId', 'locationId'] as const;
const FILTER_LABELS: [string, string][] = [
  ['regionName', 'Region'], ['teamName', 'Team'], ['agentName', 'Agent'], ['accountName', 'Account'], ['locationName', 'Location'],
];

/** Total AP card drill-down: the same range and filters as the dashboard it came from, split by carrier and product. */
export default function ApBreakdown() {
  const me = useMe();
  const [sp, setSp] = useSearchParams();
  const range: RangeState = { range: sp.get('range') || 'month', start: sp.get('start') || undefined, end: sp.get('end') || undefined };
  const filters = Object.fromEntries(FILTER_KEYS.map(k => [k, sp.get(k) || undefined]));
  const params = { ...rangeQuery(range), ...filters };
  const q = useQuery({ queryKey: ['ap-breakdown', params], queryFn: () => get('/metrics/ap-breakdown' + qs(params)) });
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const setRange = (r: RangeState) => {
    const next = new URLSearchParams(sp);
    next.set('range', r.range);
    for (const k of ['start', 'end'] as const) {
      const v = r.range === 'custom' ? r[k] : undefined;
      if (v) next.set(k, v); else next.delete(k);
    }
    setSp(next, { replace: true });
  };

  const own = me.role === 'agent' || sp.get('agentId') === me.user.id;   // opened from the user's own dashboard
  const back = own && me.role !== 'admin' ? '/dashboard' : '/management';
  const d = q.data;
  const carriers: any[] = d?.carriers || [];
  const applied = d ? FILTER_LABELS.filter(([k]) => d.filters?.[k]).map(([k, l]) => `${l}: ${d.filters[k]}`) : [];

  return (
    <Shell title="Total AP Breakdown">
      <div className="page-header">
        <div>
          <p className="sub" style={{ marginBottom: 4 }}><Link to={back}>← Back to dashboard</Link></p>
          <h1>Total AP Breakdown</h1>
          <p className="sub">
            {d ? `${fmtDate(d.start)} – ${fmtDate(d.end)}` : ' '}
            {' · '}{own ? 'Your enrollments' : applied.length ? applied.join(' · ') : me.role === 'team_leader' ? 'Your team' : 'Company-wide'}
          </p>
        </div>
        <RangeControl value={range} onChange={setRange} today={me.today} />
      </div>

      <ErrorBox error={q.error} />
      {q.isLoading ? <Loading /> : d && <>
        <KpiGrid cards={[
          { label: 'Total AP', value: fmtCurrency(d.totalAp), accent: true },
          { label: 'Enrollments', value: fmtNumber(d.enrollments), sub: 'Enrolled entries with premium' },
          { label: 'Carriers', value: fmtNumber(carriers.length) },
          { label: 'Products', value: fmtNumber(carriers.reduce((n, c) => n + c.products.length, 0)) },
        ]} />

        <div className="card">
          <div className="card-header">
            <h3>Premium by Carrier &amp; Product</h3>
            {carriers.length > 0 && (
              <button className="btn btn-secondary btn-sm" onClick={() => {
                const anyOpen = carriers.some(c => !collapsed[c.carrier]);
                setCollapsed(Object.fromEntries(carriers.map(c => [c.carrier, anyOpen])));
              }}>{carriers.some(c => !collapsed[c.carrier]) ? 'Collapse all' : 'Expand all'}</button>
            )}
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Carrier / Product</th><th>Enrollments</th><th>Total AP</th><th>Share of Total AP</th><th style={{ width: '22%' }}></th></tr></thead>
              <tbody>
                {carriers.map(c => {
                  const open = !collapsed[c.carrier];
                  return (
                    <Fragment key={c.carrier}>
                      <tr className="apb-carrier">
                        <td><button aria-expanded={open} onClick={() => setCollapsed(s => ({ ...s, [c.carrier]: open }))}>
                          <span aria-hidden="true">{open ? '▾' : '▸'}</span><strong>{c.carrier}</strong>
                          <span className="muted">({c.products.length} product{c.products.length === 1 ? '' : 's'})</span>
                        </button></td>
                        <td className="mono">{fmtNumber(c.enrollments)}</td>
                        <td className="mono"><strong>{fmtCurrency(c.totalAp)}</strong></td>
                        <td className="mono">{fmtPercent(c.share)}</td>
                        <td><div className="apb-bar"><span style={{ width: `${c.share * 100}%` }} /></div></td>
                      </tr>
                      {open && c.products.map((p: any) => (
                        <tr key={p.product} className="apb-product">
                          <td className={p.product.startsWith('Unspecified') ? 'muted' : undefined}>{p.product}</td>
                          <td className="mono">{fmtNumber(p.enrollments)}</td>
                          <td className="mono">{fmtCurrency(p.totalAp)}</td>
                          <td className="mono muted">{fmtPercent(p.share)}</td>
                          <td><div className="apb-bar" style={{ opacity: 0.6 }}><span style={{ width: `${p.share * 100}%` }} /></div></td>
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
                {carriers.length > 0 && (
                  <tr className="apb-total">
                    <td>Total</td><td className="mono">{fmtNumber(d.enrollments)}</td>
                    <td className="mono">{fmtCurrency(d.totalAp)}</td><td className="mono">{fmtPercent(1)}</td><td></td>
                  </tr>
                )}
                {!carriers.length && <tr><td colSpan={5} className="empty-state">No premium written for the selected range and filters.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 12.5, padding: '10px 18px 14px' }}>
            Each enrollment's AP is shared across its products by the newly written premium on each row, so the products add up to the carrier and the carriers add up to Total AP.
            An enrollment with several products counts once per product and once per carrier. "Unspecified product" covers entries logged without product rows.
          </p>
        </div>
      </>}
    </Shell>
  );
}
