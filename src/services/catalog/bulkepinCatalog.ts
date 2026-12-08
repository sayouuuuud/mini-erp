import { supabase, supabaseUrl, supabaseAnonKey } from '../../lib/supabase';

export const supplierKinds = {
  topups: 'شحن الألعاب',
  giftcards: 'بطاقات الهدايا',
  gamekeys: 'مفاتيح الألعاب',
  manual: 'الخدمات',
  'steam-gift': 'هدايا Steam',
};
export type SupplierKind = keyof typeof supplierKinds;
export interface SupplierProduct {
  name: string;
  note?: string;
  info?: string;
  region?: string;
  platform?: string;
  imageurl?: string | null;
  category_id?: string;
  game_id?: string;
  app_id?: string | number;
  appid?: string | number;
  manual_service_id?: string;
  id?: string;
}
export interface SupplierField { key: string; label?: string; required?: boolean }
export interface SupplierOffer {
  name?: string;
  price_usd?: number;
  description?: string;
  note_product?: string;
  delivery_minutes?: number;
  region?: string;
  currency?: string;
  stock?: number;
  ui?: { fields?: SupplierField[] };
}
export interface SupplierProducts {
  items: SupplierProduct[];
  total: number;
  fetchedAt: string;
}
export interface SupplierOffers {
  offers: SupplierOffer[];
  fields?: SupplierField[];
  ui?: { fields?: SupplierField[] };
  fetchedAt: string;
}

export function supplierProductId(product: SupplierProduct, kind: SupplierKind): string {
  const keys = { topups: 'category_id', giftcards: 'category_id', gamekeys: 'game_id', manual: 'manual_service_id', 'steam-gift': 'app_id' } as const;
  return String(product[keys[kind]] ?? (kind === 'steam-gift' ? product.appid : undefined) ?? product.id ?? '');
}

export function supplierImageUrl(value?: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value, 'https://bulkepin.com');
    return url.protocol === 'https:' ? url.href : undefined;
  } catch { return undefined; }
}

export class SupplierCatalogError extends Error {
  retryAfter = 60;
}

export async function fetchSupplierCatalog<T>(params: Record<string, string>, signal: AbortSignal): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new SupplierCatalogError('سجّل الدخول لعرض كتالوج المورد.');
  const endpoint = import.meta.env.DEV
    ? '/api/suppliers/bulkepin'
    : `${supabaseUrl}/functions/v1/bulkepin-catalog`;
  const result = await fetch(`${endpoint}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${session.access_token}`, apikey: supabaseAnonKey },
    cache: 'no-store',
    signal,
  });
  if (!result.ok) {
    const error = new SupplierCatalogError(result.status === 429
      ? 'وصل المورد لحد الطلبات. هنعيد المحاولة تلقائيًا.'
      : result.status === 401 || result.status === 403
        ? 'انتهت الجلسة أو الحساب غير متاح. سجّل الدخول مجددًا.'
        : 'تعذر تحديث بيانات المورد. أعد المحاولة.');
    const retry = Number(result.headers.get('Retry-After'));
    if (Number.isFinite(retry) && retry > 0) error.retryAfter = Math.max(60, retry);
    throw error;
  }
  return result.json();
}
