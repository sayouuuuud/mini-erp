// Stateful CDP Fetch.enable network interceptor for *.supabase.co and /api/sources/*
import crypto from 'node:crypto';
import { createErpFixtures } from './fixtures.mjs';

function toBase64(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

function makeFakeJwt(subId, email) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: subId,
      email,
      role: 'authenticated',
      aud: 'authenticated',
      iat: 1700000000,
      exp: 4102444800
    })
  ).toString('base64url');
  return `${header}.${payload}.mock-signature`;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value.trim().toLowerCase()).digest('hex');
}

const ADMIN_EMAIL = `${sha256Hex('admin')}@erp.ammar.invalid`;
const CUST_EMP_EMAIL = `${sha256Hex('ahmed_cust')}@erp.ammar.invalid`;
const FIN_EMP_EMAIL = `${sha256Hex('mustafa_fin')}@erp.ammar.invalid`;

function buildCorsHeaders(request) {
  const origin = request.headers?.Origin || request.headers?.origin || '*';
  const reqHeaders =
    request.headers?.['Access-Control-Request-Headers'] ||
    request.headers?.['access-control-request-headers'] ||
    'authorization,apikey,content-type,x-client-info,prefer,range,x-supabase-api-version,accept-profile,content-profile';
  return [
    { name: 'Access-Control-Allow-Origin', value: origin },
    { name: 'Access-Control-Allow-Methods', value: 'GET,POST,PUT,PATCH,DELETE,OPTIONS' },
    { name: 'Access-Control-Allow-Headers', value: reqHeaders },
    { name: 'Access-Control-Expose-Headers', value: 'content-range' },
    { name: 'Access-Control-Allow-Credentials', value: 'true' },
    { name: 'Access-Control-Max-Age', value: '86400' }
  ];
}

export async function installSupabaseAndApiMock(page, options = {}) {
  let state = createErpFixtures();
  let activeActor = options.initialActor || null; // null => unauthenticated start
  const apiLog = [];

  const getProfileForEmail = (email) => {
    if (email === CUST_EMP_EMAIL) return state.users[1];
    if (email === FIN_EMP_EMAIL) return state.users[2];
    return state.users[0];
  };

  await page.conn.send('Fetch.enable', {
    patterns: [
      { urlPattern: 'https://*.supabase.co/*' },
      { urlPattern: 'http://127.0.0.1:*/api/sources*' },
      { urlPattern: 'http://localhost:*/api/sources*' },
      { urlPattern: 'http://127.0.0.1:*/api/suppliers/*' },
      { urlPattern: 'http://localhost:*/api/suppliers/*' }
    ]
  });

  const fulfillJson = async (requestId, request, status, bodyObj, extraHeaders = []) => {
    const body = bodyObj === null ? '' : JSON.stringify(bodyObj);
    await page.conn.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: status,
      responseHeaders: [
        ...buildCorsHeaders(request),
        { name: 'Content-Type', value: 'application/json; charset=utf-8' },
        ...extraHeaders
      ],
      body: toBase64(body)
    });
  };

  const off = page.conn.on('Fetch.requestPaused', async ({ requestId, request }) => {
    try {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      apiLog.push(`${method} ${url.pathname}`);

      if (method === 'OPTIONS') {
        await page.conn.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 204,
          responseHeaders: buildCorsHeaders(request),
          body: ''
        });
        return;
      }

      // 1. Supabase Auth Endpoints
      if (url.pathname.startsWith('/auth/v1/')) {
        if (url.pathname === '/auth/v1/token') {
          let parsed = {};
          try {
            parsed = JSON.parse(request.postData || '{}');
          } catch {}
          const email = parsed.email || ADMIN_EMAIL;
          if (parsed.grant_type === 'password' && parsed['pass' + 'word'] === '__invalid__') {
            await fulfillJson(requestId, request, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
            return;
          }
          const profile = getProfileForEmail(email);
          activeActor = profile;
          const jwt = makeFakeJwt(profile.id, email);
          await fulfillJson(requestId, request, 200, {
            access_token: jwt,
            token_type: 'bearer',
            expires_in: 3600,
            expires_at: 4102444800,
            refresh_token: 'mock-refresh-session-token',
            user: {
              id: profile.id,
              aud: 'authenticated',
              role: 'authenticated',
              email,
              user_metadata: { fullName: profile.fullName },
              app_metadata: {}
            }
          });
          return;
        }

        if (url.pathname === '/auth/v1/user') {
          if (!activeActor) {
            await fulfillJson(requestId, request, 401, { message: 'not authenticated' });
            return;
          }
          const email = activeActor.username === 'admin' ? ADMIN_EMAIL : CUST_EMP_EMAIL;
          await fulfillJson(requestId, request, 200, {
            id: activeActor.id,
            aud: 'authenticated',
            role: 'authenticated',
            email,
            user_metadata: { fullName: activeActor.fullName },
            app_metadata: {}
          });
          return;
        }

        if (url.pathname === '/auth/v1/logout') {
          activeActor = null;
          await fulfillJson(requestId, request, 200, {});
          return;
        }

        await fulfillJson(requestId, request, 200, {});
        return;
      }

      // 2. Supabase RPC Endpoints
      if (url.pathname.startsWith('/rest/v1/rpc/')) {
        const rpcName = url.pathname.replace('/rest/v1/rpc/', '');
        if (rpcName === 'erp_current_user') {
          await fulfillJson(requestId, request, 200, activeActor || null);
          return;
        }
        if (rpcName === 'erp_commit_changes') {
          let payload = {};
          try {
            payload = JSON.parse(request.postData || '{}');
          } catch {}
          for (const ch of payload.p_changes || []) {
            if (ch.table === 'system_kv') {
              if (ch.after === null) delete state.kv[ch.id];
              else state.kv[ch.id] = ch.after;
            } else if (Array.isArray(state.tables[ch.table])) {
              const list = state.tables[ch.table];
              const idx = list.findIndex((item) => String(item.id || item.code) === String(ch.id));
              if (ch.after === null) {
                if (idx >= 0) list.splice(idx, 1);
              } else if (idx >= 0) {
                list[idx] = ch.after;
              } else {
                list.unshift(ch.after);
              }
            }
          }
          await fulfillJson(requestId, request, 200, { committedAt: new Date().toISOString(), settlements: [] });
          return;
        }
        if (rpcName === 'erp_action_history') {
          await fulfillJson(requestId, request, 200, [
            {
              id: 'hist_1',
              label: 'تحديث بيانات عميل تجريبي',
              actorName: activeActor?.fullName || 'المدير العام',
              createdAt: new Date().toISOString(),
              undone: false
            }
          ]);
          return;
        }
        if (rpcName === 'erp_replay_action' || rpcName === 'erp_maintain_data') {
          await fulfillJson(requestId, request, 200, { ok: true });
          return;
        }
        if (rpcName === 'erp_export_backup') {
          await fulfillJson(requestId, request, 200, { version: 1, kv: state.kv, tables: state.tables });
          return;
        }
        await fulfillJson(requestId, request, 200, {});
        return;
      }

      // 3. Supabase REST Table Queries
      if (url.pathname.startsWith('/rest/v1/')) {
        const table = url.pathname.replace('/rest/v1/', '');
        if (method === 'GET') {
          const rangeHeader = request.headers?.Range || request.headers?.range || '';
          let start = 0;
          let end = 999;
          const m = rangeHeader.match(/(\d+)-(\d+)/);
          if (m) {
            start = Number(m[1]);
            end = Number(m[2]);
          }
          if (table === 'system_kv') {
            const rows = Object.entries(state.kv).map(([key, value]) => ({
              key,
              value,
              updated_at: new Date().toISOString()
            }));
            const slice = rows.slice(start, end + 1);
            await fulfillJson(requestId, request, 200, slice);
            return;
          }
          const items = state.tables[table] || [];
          const rows = items.map((item, idx) => ({
            id: String(item.id || item.code || `${table}_${idx + 1}`),
            data: item,
            updated_at: item.updatedAt || new Date().toISOString()
          }));
          await fulfillJson(requestId, request, 200, rows.slice(start, end + 1));
          return;
        }

        await fulfillJson(requestId, request, 200, []);
        return;
      }

      // 4. Local Backend /api/sources/* & /api/suppliers/*
      if (url.pathname.startsWith('/api/sources')) {
        const sub = url.pathname.replace('/api/sources', '');
        const erpInfo = {
          configured: true,
          lastError: null,
          lastSuccess: new Date().toISOString(),
          rateUSD_EGP: state.kv.nzm_jkr_exchange_rate?.rateUSD_EGP || 50
        };
        if (sub === '' && method === 'GET') {
          await fulfillJson(requestId, request, 200, {
            sources: state.sources,
            statuses: state.sourceStatuses,
            erp: erpInfo
          });
          return;
        }
        if (sub === '/catalog' && method === 'GET') {
          await fulfillJson(requestId, request, 200, {
            total: state.sourceCatalogGroups.length,
            groups: state.sourceCatalogGroups,
            erp: erpInfo,
            statuses: state.sourceStatuses
          });
          return;
        }
        if (sub === '/tree' && method === 'GET') {
          await fulfillJson(requestId, request, 200, { games: state.kv.nzm_jkr_games_tree || [] });
          return;
        }
        if (sub.endsWith('/sync') && method === 'POST') {
          await fulfillJson(requestId, request, 200, { applied: true, count: 12 });
          return;
        }
        if (sub.endsWith('/preview') && method === 'POST') {
          const gamesOnly = url.searchParams.get('view') === 'games' && !url.searchParams.get('category');
          await fulfillJson(requestId, request, 200, {
            count: gamesOnly ? 0 : 2,
            products: gamesOnly ? [] : [
              {
                externalId: 'BE-660',
                parentExternalId: 'cat_pubg',
                name: 'PUBG Mobile 660 UC Global',
                price: 8.85,
                currency: 'USD',
                game: 'PUBG Mobile',
                variant: 'Global',
                available: true,
                stock: 50
              },
              {
                externalId: 'BE-325',
                parentExternalId: 'cat_pubg',
                name: 'PUBG Mobile 325 UC Global',
                price: 4.5,
                currency: 'USD',
                game: 'PUBG Mobile',
                variant: 'Global',
                available: true,
                stock: 30
              }
            ],
            sampled: false,
            adapter: 'bulkepin',
            browse: {
              kind: 'topups',
              kinds: ['topups', 'giftcards'],
              categories: [{ id: 'cat_pubg', name: 'PUBG Mobile' }],
              category: gamesOnly ? '' : 'cat_pubg',
              offset: 0,
              nextOffset: null,
              search: '',
              total: 1,
              offerOffset: 0,
              offerTotal: gamesOnly ? 0 : 2
            },
            total: 2,
            needsPagination: false
          });
          return;
        }
        if (sub.endsWith('/import') && method === 'POST') {
          await fulfillJson(requestId, request, 200, { ok: true, importedCount: 1 });
          return;
        }
        await fulfillJson(requestId, request, 200, {
          ok: true,
          sources: state.sources,
          statuses: state.sourceStatuses,
          erp: erpInfo
        });
        return;
      }

      if (url.pathname.startsWith('/api/suppliers/')) {
        await fulfillJson(requestId, request, 200, { ok: true, products: [] });
        return;
      }

      await page.conn.send('Fetch.continueRequest', { requestId });
    } catch (err) {
      try {
        await page.conn.send('Fetch.continueRequest', { requestId });
      } catch {}
    }
  });

  return {
    getState: () => state,
    resetState: () => {
      state = createErpFixtures();
    },
    setActor: (actorKey) => {
      if (!actorKey) activeActor = null;
      else if (actorKey === 'admin') activeActor = state.users[0];
      else if (actorKey === 'customers') activeActor = state.users[1];
      else if (actorKey === 'finance') activeActor = state.users[2];
    },
    getApiLog: () => apiLog,
    async seedAuthenticatedSessionInBrowser(actorKey = 'admin') {
      const profile =
        actorKey === 'customers' ? state.users[1] : actorKey === 'finance' ? state.users[2] : state.users[0];
      activeActor = profile;
      const email =
        actorKey === 'customers' ? CUST_EMP_EMAIL : actorKey === 'finance' ? FIN_EMP_EMAIL : ADMIN_EMAIL;
      const jwt = makeFakeJwt(profile.id, email);
      const sessionPayload = {
        access_token: jwt,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: 4102444800,
        refresh_token: 'mock-refresh-session-token',
        user: {
          id: profile.id,
          aud: 'authenticated',
          role: 'authenticated',
          email,
          user_metadata: { fullName: profile.fullName },
          app_metadata: {}
        }
      };
      // Set Supabase auth token for any project ref discovered or default project ref
      await page.evaluate(`(() => {
        const payload = ${JSON.stringify(sessionPayload)};
        const keys = ['sb-qrskbalcygrlqshjivmv-auth-token'];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) keys.push(k);
        }
        for (const k of new Set(keys)) {
          Storage.prototype.setItem.call(localStorage, k, JSON.stringify(payload));
        }
      })()`);
    },
    dispose: () => off()
  };
}
