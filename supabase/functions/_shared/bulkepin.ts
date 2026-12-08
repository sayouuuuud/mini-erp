export interface BulkepinEnvironment {
  apiKey: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
}

const kinds = new Set(['topups', 'giftcards', 'gamekeys', 'manual', 'steam-gift']);
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Cache-Control': 'no-store',
};

function response(status: number, body: unknown, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { ...cors, ...headers } });
}

// This proxy exposes only catalog reads. Supplier credentials stay on the server.
export async function handleBulkepin(
  request: Request,
  env: BulkepinEnvironment,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'GET') return response(405, { error: 'method_not_allowed' });

  const query = new URL(request.url).searchParams;
  const resource = query.get('resource');
  const kind = query.get('kind') || 'topups';
  if (!['products', 'offers'].includes(resource || '') || !kinds.has(kind)) {
    return response(400, { error: 'invalid_catalog_request' });
  }

  const upstream = new URL(`https://bulkepin.com/api/public/v1/${resource}`);
  upstream.searchParams.set('kind', kind);
  if (resource === 'products') {
    const offset = Number(query.get('offset') || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return response(400, { error: 'invalid_offset' });
    upstream.searchParams.set('limit', '20');
    upstream.searchParams.set('offset', String(offset));
    upstream.searchParams.set('search', (query.get('search') || '').slice(0, 100));
  } else {
    const id = query.get('id');
    if (!id || id.length > 200) return response(400, { error: 'invalid_product_id' });
    upstream.searchParams.set('id', id);
  }

  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return response(401, { error: 'sign_in_required' });
  if (!env.apiKey || !env.supabaseUrl || !env.supabaseAnonKey) {
    return response(503, { error: 'supplier_not_configured' });
  }

  try {
    // Reuse the ERP's active-user and session checks, including account deactivation.
    const actorResponse = await fetcher(`${env.supabaseUrl}/rest/v1/rpc/erp_current_user`, {
      method: 'POST',
      headers: { authorization, apikey: env.supabaseAnonKey, 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(10000),
    });
    if (!actorResponse.ok) return response(401, { error: 'sign_in_required' });
    const actor = await actorResponse.json() as { id?: string; isActive?: boolean } | null;
    if (!actor?.id || !actor.isActive) return response(403, { error: 'active_user_required' });

    const result = await fetcher(upstream, {
      headers: { Authorization: `Bearer ${env.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
    });
    if (result.status === 429) {
      const seconds = Number(result.headers.get('Retry-After'));
      const retry = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60;
      return response(429, { error: 'supplier_rate_limited' }, { 'Retry-After': String(retry) });
    }
    if (!result.ok) {
      return response(502, { error: result.status === 401 ? 'supplier_key_rejected' : 'supplier_unavailable' });
    }
    const data = await result.json() as Record<string, unknown> | null;
    if (!data || data.ok !== true || !Array.isArray(data[resource === 'products' ? 'items' : 'offers'])) {
      return response(502, { error: 'invalid_supplier_response' });
    }
    // Return catalog data only. A malformed upstream response cannot echo our key.
    const serialized = JSON.stringify({ ...data, fetchedAt: new Date().toISOString() });
    if (serialized.includes(env.apiKey)) return response(502, { error: 'invalid_supplier_response' });
    return new Response(serialized, { headers: { ...cors, 'Content-Type': 'application/json' } });
  } catch {
    return response(502, { error: 'supplier_unavailable' });
  }
}
