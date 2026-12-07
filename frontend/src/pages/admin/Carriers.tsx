import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { del, get, patch, post } from '../../api/client';
import { Shell } from '../../components/Shell';
import { Field, FieldError, IconAction, Loading, Modal, RowActions, useConfirm } from '../../components/ui';
import { Summary, useAction } from './common';

type Product = { id: string; carrierId: string; name: string; version: number };
type Carrier = { id: string; name: string; version: number; products: Product[] };
type Editing = { kind: 'carrier'; c: Carrier | null } | { kind: 'product'; c: Carrier; p: Product | null };

export default function Carriers() {
  const carriers = useQuery({ queryKey: ['carriers'], queryFn: () => get('/carriers') });
  const run = useAction(); const confirm = useConfirm();
  const [q, setQ] = useState(''); const [edit, setEdit] = useState<Editing | null>(null);
  const list: Carrier[] = carriers.data?.items || [];
  const rows = list.filter(c => !q || c.name.toLowerCase().includes(q) || c.products.some(p => p.name.toLowerCase().includes(q)));
  const productCount = list.reduce((n, c) => n + c.products.length, 0);
  const remove = async (c: Carrier) => {
    const n = c.products.length;
    if (await confirm({ title: `Delete ${c.name}?`, body: n ? `Its ${n} product${n === 1 ? '' : 's'} will be deleted too.` : 'This carrier has no products.',
      confirmLabel: 'Delete Carrier', danger: true }))
      run(() => del(`/carriers/${c.id}`, c.version), `${c.name} deleted`);
  };
  return (
    <Shell title="Carriers & Products">
      <div className="page-header">
        <div><h1>Carriers & Products</h1><p className="sub">The insurance carriers PULSE sells and the products each carrier offers.</p></div>
        <button className="btn btn-primary" onClick={() => setEdit({ kind: 'carrier', c: null })}>+ Add Carrier</button>
      </div>
      <Summary cards={[['Carriers', list.length], ['Products', productCount], ['Without Products', list.filter(c => !c.products.length).length]]} />
      <div className="filter-bar"><div className="search-input" style={{ flex: 1, minWidth: 220 }}>
        <input type="text" placeholder="Search carrier or product…" aria-label="Search carrier or product" value={q} onChange={e => setQ(e.target.value.toLowerCase())} /></div></div>
      <div className="card"><div className="table-wrap">
        <table>
          <thead><tr><th>Carrier</th><th>Products</th><th></th></tr></thead>
          <tbody>
            {carriers.isLoading && <tr><td colSpan={3}><Loading /></td></tr>}
            {rows.map(c => (
              <tr key={c.id}>
                <td style={{ verticalAlign: 'top' }}><strong>{c.name}</strong>
                  <div className="muted" style={{ fontSize: 12.5 }}>{c.products.length} product{c.products.length === 1 ? '' : 's'}</div></td>
                <td>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {c.products.map(p => (
                      <button key={p.id} type="button" className="badge badge-blue" style={{ border: 0, cursor: 'pointer' }} title={`Edit ${p.name}`}
                        onClick={() => setEdit({ kind: 'product', c, p })}>{p.name}</button>
                    ))}
                    <button className="btn btn-ghost btn-sm" onClick={() => setEdit({ kind: 'product', c, p: null })}>+ Add Product</button>
                  </div>
                </td>
                <td style={{ verticalAlign: 'top' }}><RowActions>
                  <IconAction icon="edit" tip="Edit carrier" label={`Edit ${c.name}`} onClick={() => setEdit({ kind: 'carrier', c })} />
                  <IconAction icon="trash" tone="danger" tip="Delete carrier" label={`Delete ${c.name}`} onClick={() => remove(c)} /></RowActions></td>
              </tr>
            ))}
            {carriers.data && !rows.length && <tr><td colSpan={3} className="empty-state">{list.length ? 'No carriers or products match your search.' : 'No carriers yet. Add your first carrier, then its products.'}</td></tr>}
          </tbody>
        </table>
      </div></div>
      {edit?.kind === 'carrier' && <CarrierModal c={edit.c} onClose={() => setEdit(null)} />}
      {edit?.kind === 'product' && <ProductModal c={edit.c} p={edit.p} onClose={() => setEdit(null)} />}
    </Shell>
  );
}

function CarrierModal({ c, onClose }: { c: Carrier | null; onClose: () => void }) {
  const run = useAction();
  const [name, setName] = useState(c?.name || '');
  const [err, setErr] = useState('');
  const save = async () => {
    const res = await run(() => c ? patch(`/carriers/${c.id}`, { name }, c.version) : post('/carriers', { name }),
      c ? `${name.trim()} updated` : `${name.trim()} added`, { onError: e => { setErr(e.message); return true; } });
    if (res) onClose();
  };
  return (
    <Modal open title={c ? 'Edit Carrier' : 'Add Carrier'} onClose={onClose} maxWidth={440}
      footer={<><button className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" onClick={save}>{c ? 'Save Changes' : 'Add Carrier'}</button></>}>
      <Field label="Carrier Name" htmlFor="c-name">
        <input type="text" id="c-name" placeholder="e.g. Chubb" maxLength={100} value={name} autoFocus
          onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(); }} /></Field>
      <FieldError msg={err} />
    </Modal>
  );
}

function ProductModal({ c, p, onClose }: { c: Carrier; p: Product | null; onClose: () => void }) {
  const run = useAction(); const confirm = useConfirm();
  const [name, setName] = useState(p?.name || '');
  const [err, setErr] = useState('');
  const save = async () => {
    const res = await run(() => p ? patch(`/carrier-products/${p.id}`, { name }, p.version) : post(`/carriers/${c.id}/products`, { name }),
      p ? `${name.trim()} updated` : `${name.trim()} added to ${c.name}`, { onError: e => { setErr(e.message); return true; } });
    if (res) onClose();
  };
  const remove = async () => {
    if (!p) return;
    if (await confirm({ title: `Delete ${p.name}?`, body: `It will be removed from ${c.name}.`, confirmLabel: 'Delete Product', danger: true })) {
      const res = await run(() => del(`/carrier-products/${p.id}`, p.version), `${p.name} deleted`);
      if (res) onClose();
    }
  };
  return (
    <Modal open title={p ? 'Edit Product' : `Add Product to ${c.name}`} onClose={onClose} maxWidth={440}
      footer={<>
        {p && <button className="btn btn-ghost" style={{ color: 'var(--red)' }} onClick={remove}>Delete</button>}
        <span className="spacer" />
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={save}>{p ? 'Save Changes' : 'Add Product'}</button></>}>
      <Field label="Carrier" htmlFor="p-carrier"><input type="text" id="p-carrier" value={c.name} disabled /></Field>
      <Field label="Product Name" htmlFor="p-name">
        <input type="text" id="p-name" placeholder="e.g. Group Hospital Indemnity" maxLength={100} value={name} autoFocus
          onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(); }} /></Field>
      <FieldError msg={err} />
    </Modal>
  );
}
