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
  dom.window.scrollTo = () => {};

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
      provider: 'bulkepin',
      name: 'Bulkepin',
      endpoint: 'https://bulkepin.com/api/public/v1',
      authType: 'bearer',
      headerName: '',
      currency: 'USD',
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
      provider: 'epinby',
      name: 'Epinby',
      endpoint: 'https://epinby.com/api/v1/products',
      authType: 'header',
      headerName: 'X-API-KEY',
      currency: 'USD',
      autoDetect: true,
      syncEnabled: false,
      intervalSeconds: 600,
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
      updatedAt: '2026-12-08T17:05:00.000Z',
    },
  ];
  let statuses = [
    {
      source_id: 'src-1',
      sourceName: 'Bulkepin',
      provider: 'bulkepin',
      syncEnabled: true,
      offerCount: 2,
      attempted_at: Date.parse('2026-12-08T18:10:00.000Z'),
      succeeded_at: Date.parse('2026-12-08T18:00:00.000Z'),
      error: 'المصدر رجّع HTTP 429.',
      retry_at: Date.parse('2026-12-08T18:20:00.000Z'),
    },
    {
      source_id: 'src-2',
      sourceName: 'Epinby',
      provider: 'epinby',
      syncEnabled: false,
      offerCount: 0,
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

  global.__sourceRequest = async (reqPath, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ path: reqPath, method, body });

    if (reqPath === '' && method === 'GET') {
      return { sources, statuses, erp };
    }
    if (reqPath === '' && method === 'POST') {
      const updated = {
        ...(sources.find((s) => s.id === body.id) || {}),
        ...body,
        id: body.id || 'src-new',
        hasKey: true,
        updatedAt: '2026-12-08T18:15:00.000Z',
      };
      delete updated.apiKey;
      sources = [updated, ...sources.filter((s) => s.id !== updated.id)];
      return { source: updated, statuses, erp };
    }
    if (reqPath === '/tree' && method === 'GET') {
      return {
        games: [
          {
            id: 'game_pubg',
            name: 'PUBG Mobile',
            sections: [{ id: 'sec_global', name: 'شحن عالمي' }],
          },
        ],
      };
    }
    if (reqPath.startsWith('/src-new/preview') && method === 'POST') {
      return {
        count: 2,
        skippedCount: 2,
        review: {
          examples: [
            { reason: 'invalid_cost', name: 'Bad Offer', game: 'PUBG Mobile', price: 0, currency: 'USD' },
          ],
        },
        mapping: {
          items: 'games',
          id: 'game_id',
          name: 'game_title',
          price: 'cost_usd',
          image: 'cover_img',
          description: 'about',
          game: 'category_name',
          stock: '',
          variant: '',
          region: '',
          serviceType: '',
          available: '',
        },
        availableFields: [
          { path: 'game_id', sample: 'g-1' },
          { path: 'game_title', sample: 'PUBG 60 UC' },
          { path: 'cost_usd', sample: '$0.99' },
          { path: 'cover_img', sample: 'https://cdn.example/pubg.png' },
          { path: 'about', sample: 'Official instant top-up' },
        ],
        availableContainers: [{ path: 'games', rowCount: 4, hasCore: true }],
        products: [
          {
            externalId: 'g-1',
            name: 'PUBG 60 UC',
            price: 0.99,
            currency: 'USD',
            image: 'https://cdn.example/pubg.png',
            description: 'Official instant top-up',
            game: 'PUBG Mobile',
            available: true,
          },
        ],
      };
    }
    if (reqPath.startsWith('/src-1/preview') && method === 'POST') {
      const params = new URLSearchParams(reqPath.split('?')[1]);
      const category = params.get('category') || '';
      const isPubg = category === 'topups:pubg';
      return {
        adapter: 'bulkepin',
        count: category ? 1 : 0,
        products: !category ? [] : isPubg
          ? [
              {
                externalId: 'topups:pubg:60uc:',
                name: 'PUBG Mobile — 60 UC',
                price: 1.0,
                currency: 'USD',
                game: 'PUBG Mobile',
                available: true,
              },
            ]
          : [
              {
                externalId: 'topups:8ball:20cash:',
                name: '8 Ball Pool — 20 Cash',
                price: 1.5,
                currency: 'USD',
                game: '8 Ball Pool',
                available: true,
              },
            ],
        browse: {
          kind: 'topups',
          kinds: ['topups', 'giftcards'],
          categories: [
            { id: 'topups:8ball', name: '8 Ball Pool', offerCount: 14 },
            { id: 'topups:pubg', name: 'PUBG Mobile', offerCount: 22 },
          ],
          category,
          offset: 0,
          nextOffset: 10,
          search: '',
          total: 165000,
          offerOffset: 0,
          offerTotal: category ? 1 : 0,
        },
      };
    }
    if (reqPath === '/src-1/import' && method === 'POST') {
      return {
        ok: true,
        importedCount: body.offers?.length || body.categories?.length || 10,
        backgroundSyncStarted: !!body.importAll,
        source: sources[0],
        statuses,
        erp,
      };
    }
    if (reqPath.startsWith('/src-2/preview') && method === 'POST') {
      const next = reqPath.includes('pageToken=game-page-2');
      return {
        adapter: 'json', count: 1, nextPageToken: next ? undefined : 'game-page-2', pagePosition: Number(next),
        products: [{ externalId: next ? 'p2' : 'p1', game: next ? 'Mobile Legends' : 'Free Fire',
          name: 'Bundle', price: 4, currency: 'USD', gameImage: 'https://cdn.example/game.webp' }],
      };
    }
    if (reqPath === '/src-2/import' && method === 'POST') {
      return { ok: true, importedCount: 2, source: sources.find(item => item.id === 'src-2'), statuses };
    }
    if (reqPath === '/src-new/discover-docs' && method === 'POST') {
      return { revision: 'test-revision', settings: { docsUrl: body.docsUrl, catalogEndpoint: 'https://custom-games.example/products' },
        products: [{ externalId: 'sample', name: 'Sample offer', price: 2, currency: 'USD' }],
        logs: [{ timestamp: '2026-12-14T10:00:00Z', endpoint: '/products', status: 200, message: 'وصل رد الكتالوج.' }] };
    }
    if (reqPath === '/src-2' && method === 'DELETE') {
      sources = sources.filter((s) => s.id !== 'src-2');
      statuses = statuses.filter((s) => s.source_id !== 'src-2');
      return { ok: true, sources, statuses, erp };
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
              sourceName: 'Bulkepin',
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
                sourceName: 'Bulkepin',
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
    throw new Error('Unexpected request: ' + method + ' ' + reqPath);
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

    // 1. Platform cards render cleanly with Bulkepin and Epinby
    assert.ok(document.body.textContent.includes('Bulkepin'), 'shows Bulkepin card');
    assert.ok(document.body.textContent.includes('Epinby'), 'shows Epinby card');
    assert.ok(document.body.textContent.includes('HTTP 429'), 'shows sync error on card');

    // 2. Open Browse & Import Popup Modal for Bulkepin, switch to PUBG Mobile, tick checkbox, and import into existing ERP tree
    const browseBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('تصفح واستيراد المنتجات'),
    );
    assert.ok(browseBtn, 'browse & import button exists');
    await act(async () => {
      browseBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    assert.ok(document.querySelector('[role="dialog"]'), 'opens popup modal');
    assert.ok(document.body.textContent.includes('8 Ball Pool'), 'shows first game');
    assert.ok(document.body.textContent.includes('(14 باقة)'), 'shows package count on game card');
    assert.ok(document.body.textContent.includes('PUBG Mobile'), 'shows second game');
    assert.ok(!document.querySelector('[role="dialog"] table'), 'initial game grid opens without an offer table');
    assert.ok(requests.some(r => r.path === '/src-1/preview?view=games'), 'requests the games-first preview');

    const pubgGameBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('PUBG Mobile'),
    );
    await act(async () => {
      pubgGameBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    assert.ok(document.body.textContent.includes('PUBG Mobile — 60 UC'), 'loads chosen game offers');

    const checkbox = document.querySelector('[role="dialog"] input[type="checkbox"][aria-label="اختيار PUBG Mobile — 60 UC"]');
    assert.ok(checkbox, 'offer checkbox exists');
    await act(async () => {
      checkbox.click();
    });
    const backToGames = [...document.querySelectorAll('[role="dialog"] button')]
      .find(button => button.textContent.trim() === "رجوع للألعاب");
    await act(async () => { backToGames.click(); });
    assert.ok(!document.querySelector('[role="dialog"] table'), 'returning to the grid hides the offer table');

    const importNowBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('1 باقة'),
    );
    assert.ok(importNowBtn, 'import button shows count 1');
    await act(async () => {
      importNowBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const importReq = requests.find((r) => r.path === '/src-1/import' && r.method === 'POST');
    assert.ok(importReq, 'POST /api/sources/src-1/import called');
    assert.equal(importReq.body.offers[0].externalId, 'topups:pubg:60uc:');
    assert.equal(importReq.body.placement.mode, 'existing');
    assert.equal(importReq.body.placement.gameId, 'game_pubg');

    // 2b. Test selecting a WHOLE GAME via category checkbox + importing
    const wholeGameCheckbox = document.querySelector(
      '[role="dialog"] input[type="checkbox"][aria-label="اختيار لعبة 8 Ball Pool بالكامل"]',
    );
    assert.ok(wholeGameCheckbox, 'whole-game checkbox exists in games list');
    await act(async () => {
      wholeGameCheckbox.click();
    });
    const wholeGameBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('1 لعبة'),
    );
    assert.ok(wholeGameBtn, 'import button reflects 1 whole game selected');
    await act(async () => {
      wholeGameBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const catImportReq = requests.filter((r) => r.path === '/src-1/import' && r.method === 'POST')[1];
    assert.equal(catImportReq.body.categories[0].id, 'topups:8ball');

    // 2c. Test "import all services at once" button
    const importAllScopeBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('سحب كل منتجات وخدمات المنصة مرة واحدة'),
    );
    assert.ok(importAllScopeBtn, 'import all platform button exists');
    await act(async () => {
      importAllScopeBtn.click();
    });
    const startAllBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('بدء استيراد كل المنصة'),
    );
    assert.ok(startAllBtn, 'submit button updates for import all');
    await act(async () => {
      startAllBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const allImportReq = requests.filter((r) => r.path === '/src-1/import' && r.method === 'POST')[2];
    assert.equal(allImportReq.body.importAll, true);
    assert.equal(allImportReq.body.placement.mode, 'auto_by_game');

    // Close import modal
    const closeImportBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.trim() === 'إغلاق',
    );
    await act(async () => {
      closeImportBtn.click();
    });

    const gameButton = ([...document.querySelectorAll('button')].filter(b =>
      b.textContent.includes('تصفح واستيراد المنتجات')))[1];
    const dialogButton = text => [...document.querySelectorAll('[role="dialog"] button')]
      .find(button => button.textContent.includes(text));
    await act(async () => { gameButton.click(); });
    await act(async () => { dialogButton('تحديد كل الألعاب الظاهرة').click(); });
    assert.ok(dialogButton('Free Fire ×'), 'whole games selected by title also appear in removable chips');
    await act(async () => { dialogButton('الصفحة التالية').click(); });
    assert.ok(dialogButton('Free Fire ×'), 'selected game survives page change');
    await act(async () => { dialogButton('تحديد كل الألعاب الظاهرة').click(); });
    assert.ok(dialogButton('Mobile Legends ×'));
    await act(async () => { dialogButton('استيراد المحدد الآن').click(); });
    const flatImport = requests.find(request => request.path === '/src-2/import');
    assert.deepEqual(flatImport.body.categories.map(game => game.id), ['game:free fire', 'game:mobile legends']);
    assert.equal(flatImport.body.placement.mode, 'auto_by_game');
    await act(async () => { dialogButton('إغلاق').click(); });

    // 3. Delete Epinby platform via inline confirm
    const deleteBtns = [...document.querySelectorAll('button')].filter(
      (b) => b.textContent.trim() === 'حذف',
    );
    await act(async () => {
      deleteBtns.find(button => button.closest("article").textContent.includes("Epinby")).click();
    });
    const confirmDeleteBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('تأكيد الحذف'),
    );
    await act(async () => {
      confirmDeleteBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    assert.ok(
      requests.some((r) => r.path === '/src-2' && r.method === 'DELETE'),
      'DELETE /api/sources/src-2 called',
    );

    // 4. Open Add Platform Modal and verify Reloadly preset shows Client ID & Secret
    const addBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('إضافة منصة جديدة'),
    );
    await act(async () => {
      addBtn.click();
    });
    const reloadlyPresetBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('Reloadly'),
    );
    assert.ok(reloadlyPresetBtn, 'Reloadly preset card exists');
    await act(async () => {
      reloadlyPresetBtn.click();
    });
    assert.ok(document.body.textContent.includes('Client ID'), 'shows Reloadly Client ID');
    assert.ok(document.body.textContent.includes('Client Secret'), 'shows Reloadly Client Secret');

    // 4b. Switch to Custom platform preset, save & test, verify smart auto-detected mapping summary and manual override prefill
    const customPresetBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('منصة مخصصة'),
    );
    assert.ok(customPresetBtn, 'Custom preset card exists');
    await act(async () => {
      customPresetBtn.click();
    });
    const dialogInputs = [...document.querySelectorAll('[role="dialog"] input')];
    const nameInput = dialogInputs.find((i) => i.placeholder.includes('Bulkepin'));
    const urlInput = dialogInputs.find((i) => i.type === 'url');
    const keyInput = dialogInputs.find((i) => i.type === 'password');
    await act(async () => {
      setInputValue(nameInput, 'Custom Games API');
      setInputValue(urlInput, 'https://custom-games.example/api/games');
      setInputValue(keyInput, 'custom-secret-key');
    });
    const submitBtn = [...document.querySelectorAll('[role="dialog"] button[type="submit"]')]
      .find(button => button.textContent.includes('حفظ واختبار الاتصال'));
    await act(async () => {
      submitBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const dialogText = document.querySelector('[role="dialog"]').textContent;
    assert.ok(dialogText.includes('نتيجة التعرّف التلقائي'), 'shows smart auto-detect mapping summary');
    assert.ok(dialogText.includes('games'), 'shows detected container path games');
    assert.ok(dialogText.includes('game_title'), 'shows detected name field');
    assert.ok(dialogText.includes('cover_img'), 'shows detected image field');
    assert.ok(dialogText.includes('about'), 'shows detected description field');
    assert.ok(dialogText.includes('تخطي 2'), 'shows skipped count notice');

    const tweakBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('تعديل ربط الحقول يدويًا'),
    );
    assert.ok(tweakBtn, 'manual tweak mapping button exists');
    await act(async () => {
      tweakBtn.click();
    });
    const allDialogInputsAfter = [...document.querySelectorAll('[role="dialog"] input')];
    assert.ok(
      allDialogInputsAfter.some((i) => i.value === 'cover_img'),
      'prefills detected image path into manual mapping input',
    );
    assert.ok(
      allDialogInputsAfter.some((i) => i.value === 'about'),
      'prefills detected description path into manual mapping input',
    );

    const cancelConfigBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.trim() === 'إلغاء',
    );
    await act(async () => {
      cancelConfigBtn.click();
    });

    // Verify contextual review action button & destination summary in SourceImportModal
    const newBrowseBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent.includes('تصفح واستيراد المنتجات'),
    );
    await act(async () => { newBrowseBtn.click(); });
    await act(async () => { await Promise.resolve(); });
    assert.ok(document.body.textContent.includes('باقات تحتاج مراجعة'), 'shows review box on skipped rows');
    const fixCostBtn = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.includes('حدد حقل التكلفة'),
    );
    assert.ok(fixCostBtn, 'shows contextual focus button for invalid_cost');
    await act(async () => { fixCostBtn.click(); });
    await act(async () => { await Promise.resolve(); });
    assert.ok(document.querySelector('[data-focus-field="price"]'), 'opens SourceConfigModal directly focused on price mapping field');
    const closeAfterFocus = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent.trim() === 'إلغاء',
    );
    await act(async () => { closeAfterFocus.click(); });

    await act(async () => { newBrowseBtn.click(); });
    await act(async () => { dialogButton('حل المشكلة عبر رابط التوثيق (AI)').click(); });
    const docsInput = document.querySelector('[data-focus-field="docsUrl"]');
    assert.ok(docsInput.closest('details').open);
    await act(async () => { setInputValue(docsInput, 'https://demo.example/docs'); });
    await act(async () => { dialogButton('تحليل التوثيق واكتشاف المسارات').click(); });
    assert.ok(document.querySelector('[aria-label="سجل التشخيص والتصحيح التلقائي"]'));
    assert.ok(document.body.textContent.includes('Sample offer'));
    await act(async () => { dialogButton('اعتماد وحفظ المسارات المكتشفة').click(); });
    assert.ok(requests.some(request => request.body?.expectedRevision === 'test-revision' &&
      request.body.catalogEndpoint === 'https://custom-games.example/products'));
    await act(async () => { dialogButton('إلغاء').click(); });

    // 5. Switch to Comparison tab and verify statuses, ERP errors, currency/USD, and manual linking
    const comparisonTab = [...document.querySelectorAll('[role="tab"]')].find((b) =>
      b.textContent.includes('مقارنة الأسعار'),
    );
    await act(async () => {
      comparisonTab.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const compText = document.body.textContent;
    assert.ok(compText.includes('آخر تحديث ناجح'), 'shows last successful sync even with error');
    assert.ok(compText.includes('تعذر حفظ كتالوج المنصات (500)'), 'shows ERP error');
    assert.ok(compText.includes('200 EGP'), 'shows original price and currency');
    assert.ok(compText.includes('$4.0000'), 'shows USD equivalent');
    assert.ok(compText.includes('العرض المختار'), 'shows winning offer marker');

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
    assert.ok(
      requests.some((r) => r.path === '/link' && r.body.matchKey === 'pubg-60-uc-global'),
      'manual link saved',
    );

    await act(async () => root.unmount());
    assert.equal(timers.size, 0, 'cleans up polling timers on unmount');
    console.log('PASS: Modal-driven ProductSourcesTab, presets, Popup Importer, delete, and SupplierComparison verified.');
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
