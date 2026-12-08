import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleBulkepin } from '../supabase/functions/_shared/bulkepin.ts';

const env = { apiKey: 'supplier-test-secret', supabaseUrl: 'https://erp.example', supabaseAnonKey: 'public-test-key' };
const request = (query = 'resource=products&kind=topups', method = 'GET', token = 'user-session') => new Request(`https://erp.example/catalog?${query}`, {
  method,
  headers: token ? { Authorization: `Bearer ${token}` } : {},
});

test('rejects order endpoints, unsupported methods and malformed pagination without network access', async () => {
  const fail = async () => { throw new Error('Unexpected network call'); };
  assert.equal((await handleBulkepin(request('resource=orders'), env, fail)).status, 400);
  assert.equal((await handleBulkepin(request('', 'POST'), env, fail)).status, 405);
  assert.equal((await handleBulkepin(request('resource=products&offset=-1'), env, fail)).status, 400);
  assert.equal((await handleBulkepin(request('resource=offers&id='), env, fail)).status, 400);
  assert.equal((await handleBulkepin(request('resource=products&kind=https://other.example'), env, fail)).status, 400);
});

test('missing, invalid and deactivated ERP sessions cannot use the supplier key', async () => {
  let calls = 0;
  const denied = async () => { calls++; return Response.json(null); };
  assert.equal((await handleBulkepin(request(undefined, 'GET', ''), env, denied)).status, 401);
  assert.equal(calls, 0);
  assert.equal((await handleBulkepin(request(), env, denied)).status, 403);
  assert.equal(calls, 1);
  const inactive = async () => Response.json({ id: 'staff', isActive: false });
  assert.equal((await handleBulkepin(request(), env, inactive)).status, 403);
});

test('catalog reads keep supplier credentials on the fixed upstream host and encode IDs', async () => {
  const calls: { url: string; options?: RequestInit }[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return calls.length === 1 ? Response.json({ id: 'staff', isActive: true }) : Response.json({ ok: true, offers: [{ name: '20 Cash', price_usd: 1.467 }] });
  };
  const result = await handleBulkepin(request('resource=offers&kind=topups&id=game%26other%3Dvalue'), env, fetcher);
  assert.equal(result.status, 200);
  assert.equal(calls[0].url, 'https://erp.example/rest/v1/rpc/erp_current_user');
  assert.equal(new Headers(calls[0].options?.headers).get('authorization'), 'Bearer user-session');
  const upstream = new URL(calls[1].url);
  assert.equal(upstream.origin, 'https://bulkepin.com');
  assert.equal(upstream.pathname, '/api/public/v1/offers');
  assert.equal(upstream.searchParams.get('id'), 'game&other=value');
  assert.equal(new Headers(calls[1].options?.headers).get('authorization'), `Bearer ${env.apiKey}`);
  assert.equal(calls[1].options?.redirect, 'error');
  const body = await result.text();
  assert.ok(body.includes('fetchedAt'));
  assert.ok(!body.includes(env.apiKey));
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
});

test('preserves rate-limit backoff and treats upstream failures as errors', async () => {
  for (const status of [429, 503, 401]) {
    let calls = 0;
    const fetcher = async () => ++calls === 1 ? Response.json({ id: 'staff', isActive: true }) : Response.json({ error: env.apiKey }, { status, headers: { 'Retry-After': '120' } });
    const result = await handleBulkepin(request(), env, fetcher);
    assert.equal(result.status, status === 429 ? 429 : 502);
    if (status === 429) assert.equal(result.headers.get('Retry-After'), '120');
    assert.ok(!(await result.text()).includes(env.apiKey));
  }
});

test('malformed data and accidental key echoes are rejected', async () => {
  for (const body of [{ ok: true }, { ok: false, items: [] }, { ok: true, items: [{ name: env.apiKey }] }]) {
    let calls = 0;
    const fetcher = async () => Response.json(++calls === 1 ? { id: 'staff', isActive: true } : body);
    assert.equal((await handleBulkepin(request(), env, fetcher)).status, 502);
  }
});
