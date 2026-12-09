import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '../../components/common/Button';
import { fetchSupplierCatalog, SupplierCatalogError, supplierProductId, type SupplierKind, type SupplierOffers, type SupplierProduct } from '../../services/catalog/bulkepinCatalog';

export function BulkepinOffers({ product, kind }: { product: SupplierProduct; kind: SupplierKind }) {
  const [data, setData] = useState<SupplierOffers | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [retryAt, setRetryAt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      let delay = 60000;
      setLoading(true);
      try {
        const next = await fetchSupplierCatalog<SupplierOffers>({ resource: 'offers', kind, id: supplierProductId(product, kind) }, controller.signal);
        if (controller.signal.aborted) return;
        setData(next);
        setError('');
        setRetryAt(0);
      } catch (cause) {
        if (controller.signal.aborted) return;
        delay = cause instanceof SupplierCatalogError ? cause.retryAfter * 1000 : 60000;
        setError(cause instanceof Error ? cause.message : 'تعذر الاتصال بالمورد.');
        setRetryAt(Date.now() + delay);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = setTimeout(load, delay);
        }
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [product, kind, refresh]);

  return (
    <section className="space-y-4 min-w-0" aria-label={`باقات ${product.name}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-bold text-sm">{product.name}</h3>
          <p className="text-zinc-500 mt-1">أسعار المورد بالدولار · تحديث كل دقيقة أثناء فتح المنتج</p>
        </div>
        <Button variant="outline" size="sm" loading={loading} disabled={!!error && Date.now() < retryAt} onClick={() => setRefresh(value => value + 1)} icon={<RefreshCw className="w-4 h-4" />}>تحديث الأسعار</Button>
      </div>
      {(product.note || product.info) && <p className="whitespace-pre-line text-zinc-600 dark:text-zinc-400">{product.note || product.info}</p>}
      {product.region && <p className="text-zinc-500">المنطقة {product.region}</p>}
      {product.platform && <p className="text-zinc-500">المنصة {product.platform}</p>}
      {error && <p role="alert" className="text-red-600 dark:text-red-400">{error} {data && 'الأسعار المعروضة من آخر تحديث ناجح.'}</p>}
      {data && <p role="status" className="text-zinc-500">آخر تحديث ناجح {new Date(data.fetchedAt).toLocaleTimeString('ar-EG')}</p>}
      {loading && !data && <p role="status">جارٍ تحميل الباقات والأسعار…</p>}
      {data && data.offers.length === 0 && <p role="status">لا توجد باقات متاحة لهذا المنتج حاليًا.</p>}
      {!!data?.offers.length && <div className="overflow-x-auto w-full">
        <table className="w-full min-w-[460px] text-right">
          <caption className="sr-only">باقات {product.name} وتكلفتها بالدولار</caption>
          <thead><tr className="border-b border-zinc-200 dark:border-zinc-700"><th className="py-3 px-2">الباقة</th><th className="py-3 px-2">تكلفة USD</th><th className="py-3 px-2">التفاصيل</th></tr></thead>
          <tbody>{data.offers.map((offer, index) => {
            const fields = offer.ui?.fields ?? data.ui?.fields ?? data.fields ?? [];
            return <tr key={index} className="border-b border-zinc-100 dark:border-zinc-800">
              <td className="p-2 font-bold">{offer.name || 'باقة'}</td>
              <td className="p-2 font-mono" dir="ltr">{typeof offer.price_usd === 'number' && Number.isFinite(offer.price_usd) && offer.price_usd >= 0 ? `$${offer.price_usd.toFixed(4)}` : 'السعر غير متاح'}</td>
              <td className="p-2 text-zinc-500 space-y-1">
                {offer.description && <p>{offer.description}</p>}
                {offer.note_product && <p className="whitespace-pre-line">{offer.note_product}</p>}
                {typeof offer.delivery_minutes === 'number' && <p>وقت التسليم المتوقع {offer.delivery_minutes} دقيقة</p>}
                {offer.region && <p>المنطقة {offer.region}</p>}
                {offer.currency && <p>العملة {offer.currency}</p>}
                {typeof offer.stock === 'number' && <p>المخزون {offer.stock}</p>}
                {!!fields.length && <p>بيانات الشحن المطلوبة {fields.map(field => `${field.label || field.key}${field.required ? ' *' : ''}`).join('، ')}</p>}
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
    </section>
  );
}
