import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { KpiGrid, useConfirm, useToast } from '../../components/ui';
import { fmtNumber } from '../../lib/format';

/** Run a write; toast success; on conflict show the server's message (409 / 403 / 400). */
export function useAction() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  return async function run(fn: () => Promise<any>, success: string | ((r: any) => string), opts?: { onError?: (e: ApiError) => boolean }) {
    try {
      const r = await fn();
      await qc.invalidateQueries();
      toast(typeof success === 'function' ? success(r) : success);
      return r;
    } catch (e: any) {
      if (opts?.onError?.(e)) return null;
      if (e.status === 409 && e.code !== 'STALE_VERSION') await confirm({ title: 'Not possible', body: e.message, infoOnly: true });
      else toast(e.code === 'STALE_VERSION' ? 'Someone else changed this record. The list has been refreshed.' : e.message);
      if (e.code === 'STALE_VERSION') qc.invalidateQueries();
      return null;
    }
  };
}

export function Summary({ cards }: { cards: [string, number | string][] }) {
  return <KpiGrid cards={cards.map(([label, v]) => ({ label, value: typeof v === 'number' ? fmtNumber(v) : v }))} />;
}

export const StatusBadge = ({ s }: { s: string }) =>
  s === 'Active' ? <span className="badge badge-green">Active</span> : <span className="badge badge-gray">Disabled</span>;

export function AgentsCell({ a, empty = '— Not assigned —' }: { a: any; empty?: string }) {
  if (!a) return <span className="faint">{empty}</span>;
  return <>
    <div style={{ whiteSpace: 'nowrap' }}>{a.primaryAgentName} <span className="badge badge-blue">Primary</span></div>
    {a.secondaryAgentName && <div className="muted" style={{ fontSize: 12.5, marginTop: 4, whiteSpace: 'nowrap' }}>{a.secondaryAgentName} <span className="badge badge-gray">Secondary</span></div>}
  </>;
}
