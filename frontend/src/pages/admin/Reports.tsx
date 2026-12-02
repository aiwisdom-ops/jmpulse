import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { download, get, qs } from '../../api/client';
import { useMe } from '../../auth';
import { Shell } from '../../components/Shell';
import { ErrorBox, Loading, PillTabs, RangeControl, RangeState, rangeQuery, useToast } from '../../components/ui';

type Name = 'production' | 'unworked' | 'referrals' | 'leaderboard' | 'followups';

export default function Reports() {
  const me = useMe();
  const toast = useToast();
  const [name, setName] = useState<Name>('production');
  const [range, setRange] = useState<RangeState>({ range: 'month' });
  const params = qs(rangeQuery(range));
  const r = useQuery({ queryKey: ['report', name, params], queryFn: () => get(`/reports/${name}${params}`) });
  return (
    <Shell title="Reports">
      <div className="page-header">
        <div><h1>Reports</h1><p className="sub">Pre-built reports drawn from the same activity data as the dashboards. Export any report to CSV.</p></div>
        <RangeControl value={range} onChange={setRange} today={me.today} />
      </div>
      <PillTabs value={name} onChange={setName} label="Report" options={[['production', 'Production Summary'], ['unworked', 'Unworked Locations'],
        ['referrals', 'Referral Report'], ['leaderboard', 'Closing Ratio Leaderboard'], ['followups', 'Follow-Up Aging']]} />
      <div className="card">
        <div className="card-header"><h3>{r.data?.title || '…'}</h3>
          <button className="btn btn-secondary btn-sm" onClick={() => download(`/reports/${name}${params}${params ? '&' : '?'}format=csv`, `${name}-report.csv`).catch(e => toast(e.message))}>⬇ Export CSV</button></div>
        <div className="card-body">
          <p className="sub" style={{ marginBottom: 14 }}>{r.data?.description}</p>
          <ErrorBox error={r.error} />
          {r.isLoading ? <Loading /> : r.data && <div className="table-wrap">
            <table>
              <thead><tr>{r.data.headers.map((h: string) => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>
                {r.data.rows.map((row: any, i: number) => <tr key={i}>{r.data.headers.map((h: string) => <td key={h} className={typeof row[h] === 'number' ? 'mono' : ''}>{row[h]}</td>)}</tr>)}
                {!r.data.rows.length && <tr><td colSpan={r.data.headers.length} className="empty-state">No data for this report in the selected period.</td></tr>}
              </tbody>
            </table>
          </div>}
        </div>
      </div>
    </Shell>
  );
}
