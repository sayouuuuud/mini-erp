import { useEffect, useState } from 'react';
import { Button } from '../../components/common/Button';
import { BulkepinOffers } from './BulkepinOffers';
import { fetchSupplierCatalog, supplierImageUrl, supplierKinds, supplierProductId, type SupplierKind, type SupplierProduct, type SupplierProducts } from '../../services/catalog/bulkepinCatalog';

export function BulkepinCatalogTab() {
  const [kind, setKind] = useState<SupplierKind>('topups');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<SupplierProducts | null>(null);
  const [selected, setSelected] = useState<SupplierProduct | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(null);
    setError('');
    fetchSupplierCatalog<SupplierProducts>({ resource: 'products', kind, offset: String(offset), search: query }, controller.signal)
      .then(next => { if (!controller.signal.aborted) setData(next); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'تعذر تحميل المنتجات.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [kind, offset, query, refresh]);

  return <div className="space-y-4">
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); setOffset(0); setSelected(null); setQuery(search.trim()); setRefresh(value => value + 1); }}>
      <label className="space-y-2 w-full sm:w-auto">نوع المنتجات
        <select className="block w-full sm:w-auto p-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900" value={kind} onChange={event => { setKind(event.target.value as SupplierKind); setOffset(0); setSelected(null); }}>
          {Object.entries(supplierKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="space-y-2 w-full sm:w-auto sm:flex-1 sm:min-w-40">بحث في منتجات المورد
        <input className="block w-full p-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900" type="search" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} />
      </label>
      <Button type="submit" loading={loading}>بحث وتحديث</Button>
    </form>
    {error && <p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}
    {loading && <p role="status">جارٍ تحميل منتجات Bulkepin…</p>}
    {data?.items.length === 0 && <p role="status">لا توجد منتجات مطابقة للبحث.</p>}
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(220px,1fr)_minmax(0,2fr)] gap-6">
      <div className="space-y-3 min-w-0">
        {data && <p role="status" className="text-zinc-500">{data.total} منتج · عرض {Math.min(offset + 1, data.total)}–{Math.min(offset + data.items.length, data.total)}</p>}
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {data?.items.map(product => {
            const id = supplierProductId(product, kind);
            const image = supplierImageUrl(product.imageurl);
            return <li key={id || product.name}><button type="button" disabled={!id} aria-pressed={selected === product} onClick={() => setSelected(product)} className={`flex items-center gap-3 p-3 w-full min-w-0 text-right rounded-lg focus-visible:outline-2 focus-visible:outline-orange-500 disabled:opacity-50 ${selected === product ? 'bg-orange-500/10 text-orange-600 dark:text-orange-400' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800'}`}>
              {image && <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" className="w-12 h-12 rounded-lg object-cover shrink-0" />}
              <span className="font-bold min-w-0 break-words">{product.name}</span>
            </button></li>;
          })}
        </ul>
        {data && <nav aria-label="صفحات منتجات المورد" className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={offset === 0 || loading} onClick={() => { setOffset(value => Math.max(0, value - 20)); setSelected(null); }}>السابق</Button>
          <Button variant="outline" size="sm" disabled={offset + data.items.length >= data.total || loading} onClick={() => { setOffset(value => value + 20); setSelected(null); }}>التالي</Button>
        </nav>}
      </div>
      {selected ? <BulkepinOffers key={`${kind}:${supplierProductId(selected, kind)}`} product={selected} kind={kind} /> : <p className="text-zinc-500 py-6">اختر منتجًا لعرض تفاصيله وباقاته وأسعاره.</p>}
    </div>
  </div>;
}
