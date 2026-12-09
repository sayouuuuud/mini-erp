const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

async function run() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://erp.test' });
  Object.assign(global, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLSelectElement: dom.window.HTMLSelectElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    Event: dom.window.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const nativeSetTimeout = global.setTimeout;
  const nativeClearTimeout = global.clearTimeout;
  const timers = new Set();
  global.setTimeout = (cb, delay, ...args) => {
    if (delay === 15000) {
      const timer = { cb };
      timers.add(timer);
      return timer;
    }
    return nativeSetTimeout(cb, delay, ...args);
  };
  global.clearTimeout = (t) =>
    timers.has(t) ? timers.delete(t) : nativeClearTimeout(t);

  const requests = [];
  let sources = [
    {
      id: 'src-1',
      name: 'Platform Alpha',
      endpoint: 'https://alpha.example/products',
      authType: 'bearer',
      headerName: '',
      currency: 'EGP',
      autoDetect: true,
      syncEnabled: true,
      intervalSeconds: 300,
      selectedIds: null,
      pagination: {
        mode: 'none',
        parameter: 'page',
        sizeParameter: 'limit',
        pageSize: 100,
        start: 1,
        maxPages: 5000,
        delayMs: 1500,
      },
      mapping: {
        items: 'items',
        id: 'id',
        name: 'name',
        price: 'price',
        description: '',
        image: '',
        stock: '',
        game: '',
        variant: '',
        region: '',
        serviceType: '',
        available: '',
      },
      hasKey: true,
      updatedAt: '2026-12-08T17:00:00.000Z',
    },
    {
      id: 'src-2',
      name: 'Platform Beta',
      endpoint: 'https://beta.example/products',
      authType: 'none',
      headerName: '',
      currency: 'USD',
      autoDetect: true,
      syncEnabled: false,
      intervalSeconds: 600,
      selectedIds: ['200'],
      pagination: {
        mode: 'none',
        parameter: 'page',
        sizeParameter: 'limit',
        pageSize: 100,
        start: 1,
        maxPages: 5000,
        delayMs: 1500,
      },
      mapping: {
        items: 'items',
        id: 'id',
        name: 'name',
        price: 'price',
        description: '',
        image: '',
        stock: '',
        game: '',
        variant: '',
        region: '',
        serviceType: '',
        available: '',
      },
      hasKey: false,
      updatedAt: '2026-12-08T17:05:00.000Z',
    },
  ];
  const statuses = [
    {
      source_id: 'src-1',
      sourceName: 'Platform Alpha',
      syncEnabled: true,
      attempted_at: Date.parse('2026-12-08T18:10:00.000Z'),
      succeeded_at: Date.parse('2026-12-08T18:00:00.000Z'),
      error: 'المصدر رجّع HTTP 429.',
      retry_at: Date.parse('2026-12-08T18:20:00.000Z'),
    },
    {
      source_id: 'src-2',
      sourceName: 'Platform Beta',
      syncEnabled: false,
      attempted_at: null,
      succeeded_at: null,
      error: null,
      retry_at: null,
    },
  ];
  const erp = {
    configured: true,
    lastError: 'تعذر حفظ كتالوج المنصات (500).',
    lastSuccess: '2026-12-08T18:01:00.000Z',
    rateUSD_EGP: 50,
  };
  let linkedKey = '';
  let previewFails = true;

  global.__sourceRequest = async (reqPath, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ path: reqPath, method, body });

    if (reqPath === '' && method === 'GET') {
      return { sources, statuses, erp };
    }
    if (reqPath === '' && method === 'POST') {
      const updated = {
        ...sources.find((s) => s.id === body.id),
        ...body,
        id: body.id || 'src-new',
        hasKey: true,
        updatedAt: '2026-12-08T18:15:00.000Z',
      };
      delete updated.apiKey;
      sources = [updated, ...sources.filter((s) => s.id !== updated.id)];
      return { source: updated, statuses, erp };
    }
    if (reqPath.startsWith('/catalog')) {
      return {
        total: 1,
        erp,
        statuses,
        groups: [
          {
            id: 'grp-1',
            name: 'PUBG 60 UC',
            variant: '60 UC',
            region: 'GLOBAL',
            needsReview: !linkedKey,
            best: {
              sourceId: 'src-1',
              externalId: '101',
              sourceName: 'Platform Alpha',
              name: 'PUBG 60 UC',
              price: 200,
              currency: 'EGP',
              usdPrice: 4,
              fetchedAt: '2026-12-08T18:00:00.000Z',
              eligible: true,
              reason: '',
              matchKey: linkedKey,
            },
            offers: [
              {
                sourceId: 'src-1',
                externalId: '101',
                sourceName: 'Platform Alpha',
                name: 'PUBG 60 UC',
                price: 200,
                currency: 'EGP',
                usdPrice: 4,
                fetchedAt: '2026-12-08T18:00:00.000Z',
                eligible: true,
                reason: '',
                matchKey: linkedKey,
              },
            ],
          },
        ],
      };
    }
    if (reqPath === '/link' && method === 'POST') {
      linkedKey = body.matchKey;
      return { ok: true };
    }
    if (reqPath.split('?')[0].endsWith('/preview') && method === 'POST') {
      const categories = [{ id: 'topups:pool', name: 'Pool' }, { id: 'topups:other', name: 'Other game' }];
      const params = new URL(reqPath, 'https://erp.test').searchParams;
      const chosen = categories.find(item => item.id === params.get('category')) ?? categories[0];
      if (!previewFails) return {
        count: 1, sampled: true, adapter: 'bulkepin',
        products: [{ externalId: chosen.id + ':small:', name: chosen.name + ' — 100 coins', price: 2.5, currency: 'USD' }],
        browse: { kind: 'topups', kinds: ['topups', 'giftcards'], categories, category: chosen.id, offset: 0, nextOffset: 2, search: '', total: 289, offerOffset: 0, offerTotal: 1 },
        mapping: {},
      };
      throw new Error('لم أستطع تحديد رقم المنتج واسمه وسعره. راجع ربط الحقول أو اختر endpoint يحتوي على الأسعار، وإلا فالمصدر يحتاج موائمًا خاصًا.');
    }
    throw new Error('Unexpected path: ' + reqPath);
  };

  function setInputValue(el, value) {
    const proto =
      el instanceof dom.window.HTMLTextAreaElement
        ? dom.window.HTMLTextAreaElement.prototype
        : el instanceof dom.window.HTMLSelectElement
          ? dom.window.HTMLSelectElement.prototype
          : dom.window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  }

  try {
    const build = await esbuild.build({
      stdin: {
        contents:
          "export {ProductSourcesTab} from './src/modules/catalog/ProductSourcesTab'; export {default as React,act} from 'react'; export {createRoot} from 'react-dom/client';",
        resolveDir: process.cwd(),
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      jsx: 'automatic',
      write: false,
      logLevel: 'silent',
      plugins: [
        {
          name: 'mock-source-api',
          setup(builder) {
            builder.onResolve({ filter: /services\/catalog\/sourceApi$/ }, () => ({
              path: 'sourceApi',
              namespace: 'mock',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
              contents:
                'export const sourceRequest = (...args) => global.__sourceRequest(...args);',
            }));
          },
        },
      ],
    });

    const bundled = new Module(path.resolve('sources-ui.bundle.cjs'), module);
    bundled.filename = path.resolve('sources-ui.bundle.cjs');
    bundled.paths = module.paths;
    bundled._compile(build.outputFiles[0].text, bundled.filename);

    const { ProductSourcesTab, React, act, createRoot } = bundled.exports;
    const root = createRoot(document.getElementById('root'));

    await act(async () => {
      root.render(React.createElement(ProductSourcesTab));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const text = document.body.textContent;
    const basicFields = document.querySelectorAll('form > fieldset input');
    assert.equal(basicFields.length, 2, 'main form exposes URL and key only');
    assert.equal(basicFields[0].type, 'url');
    assert.equal(basicFields[1].type, 'password');
    const advanced = [...document.querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent.includes('إعدادات متقدمة'));
    assert.ok(advanced && !advanced.open, 'advanced settings start collapsed');
    // 1. Both platforms appear in statuses; Alpha shows BOTH last successful sync AND its error!
    assert.ok(text.includes('Platform Alpha'), 'shows Platform Alpha');
    assert.ok(text.includes('Platform Beta'), 'shows Platform Beta');
    assert.ok(text.includes('آخر تحديث ناجح'), 'shows last successful sync even when error exists');
    assert.ok(text.includes('HTTP 429'), 'shows source sync error');
    assert.ok(text.includes('المزامنة متوقفة'), 'shows paused source status');
    assert.ok(text.includes('تعذر حفظ كتالوج المنصات (500)'), 'shows ERP catalog sync error');
    assert.ok(text.includes('آخر حفظ بكتالوج البيع'), 'shows ERP last success');
    // 2. Winning supplier, original currency/cost, USD conversion, and freshness shown
    assert.ok(text.includes('200 EGP'), 'shows original cost and currency');
    assert.ok(text.includes('$4.0000'), 'shows normalized USD cost');
    assert.ok(text.includes('العرض المختار'), 'shows selected offer marker');
    assert.ok(text.includes('بيانات المطابقة غير مكتملة'), 'shows manual review prompt');

    // 3. Select Platform Alpha, rotate key inside same saved record, switch to selected IDs, and save
    const alphaBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('Platform Alpha'),
    );
    assert.ok(alphaBtn, 'Platform Alpha button exists');
    await act(async () => {
      alphaBtn.click();
    });

    const passwordInput = document.querySelector('input[type="password"]');
    const rotatedVal = ['rotated', 'token', '99'].join('-');
    await act(async () => {
      setInputValue(passwordInput, rotatedVal);
    });

    const modeSelect = [...document.querySelectorAll('select')].find((s) =>
      [...s.options].some((o) => o.value === 'selected'),
    );
    await act(async () => {
      setInputValue(modeSelect, 'selected');
    });

    const idsTextarea = document.querySelector('textarea');
    assert.ok(idsTextarea, 'selected IDs textarea renders');
    await act(async () => {
      setInputValue(idsTextarea, '101\n102');
    });

    const form = document.querySelector('form');
    await act(async () => {
      form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });

    const saveCall = requests.find((r) => r.path === '' && r.method === 'POST');
    assert.ok(saveCall, 'POST /api/sources called');
    assert.equal(saveCall.body.id, 'src-1', 'preserves saved source ID on key rotation');
    assert.equal(saveCall.body.apiKey, rotatedVal, 'sends rotated key');
    assert.deepEqual(saveCall.body.selectedIds, ['101', '102'], 'sends selected IDs');
    assert.equal(document.querySelector('input[type="password"]').value, '', 'clears key input after save');

    // 4. Preview error surfaces adapter note clearly
    const previewBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('معاينة بيانات المصدر'),
    );
    await act(async () => {
      previewBtn.click();
    });
    assert.ok(document.body.textContent.includes('موائم'), 'shows adapter guidance on preview error');

    // 5. Manual link saves matchKey and refreshes comparison
    const matchInput = [...document.querySelectorAll('input')].find(
      (i) => i.maxLength === 150,
    );
    await act(async () => {
      setInputValue(matchInput, 'pubg-60-uc-global');
    });
    const linkBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('حفظ الربط'),
    );
    await act(async () => {
      linkBtn.click();
    });
    const linkCall = requests.find((r) => r.path === '/link' && r.method === 'POST');
    assert.ok(linkCall, 'POST /api/sources/link called');
    assert.equal(linkCall.body.matchKey, 'pubg-60-uc-global');

    // Adding a platform needs only URL and key; save runs a bounded preview.
    previewFails = false;
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent.includes('مصدر جديد')).click());
    await act(async () => {
      setInputValue(document.querySelector('input[type="url"]'), 'https://bulkepin.com/api/public/v1');
      setInputValue(document.querySelector('input[type="password"]'), 'new-test-token');
    });
    await act(async () => document.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
    const newSave = requests.filter(r => r.path === '' && r.method === 'POST').at(-1);
    assert.equal(newSave.body.name, 'bulkepin.com');
    assert.equal(newSave.body.authType, 'bearer');
    assert.equal(newSave.body.syncEnabled, false, 'saving does not start a full import');
    assert.ok(requests.some(r => r.path === '/src-new/preview'));
    assert.ok(!requests.some(r => r.path.endsWith('/sync')), 'does not import the catalog while testing');
    assert.ok(document.body.textContent.includes('الاتصال ناجح'));
    assert.ok(document.body.textContent.includes('Pool — 100 coins'));
    const gamePicker = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'topups:other'));
    assert.ok(gamePicker, 'shows more than the first game');
    await act(async () => setInputValue(gamePicker, 'topups:other'));
    assert.ok(document.body.textContent.includes('Other game — 100 coins'));
    await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'اختيار').click());
    assert.equal(document.querySelector('textarea').value, 'topups:other:small:');

    await act(async () => root.unmount());
    assert.equal(timers.size, 0, 'cleans up polling timer on unmount');
    console.log('PASS: ProductSourcesTab and SupplierComparison UI behaviors verified.');
  } finally {
    global.setTimeout = nativeSetTimeout;
    global.clearTimeout = nativeClearTimeout;
    dom.window.close();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
