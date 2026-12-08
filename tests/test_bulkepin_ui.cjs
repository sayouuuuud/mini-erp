const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');

async function run() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://erp.test' });
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  let calls = 0;
  let pendingSignal;
  let poll;
  const timers = new Set();
  const nativeSetTimeout = global.setTimeout;
  const nativeClearTimeout = global.clearTimeout;
  global.setTimeout = (callback, delay, ...args) => {
    if (delay === 60000) {
      const timer = { callback };
      timers.add(timer);
      poll = timer;
      return timer;
    }
    return nativeSetTimeout(callback, delay, ...args);
  };
  global.clearTimeout = timer => timers.has(timer) ? timers.delete(timer) : nativeClearTimeout(timer);
  global.__supplierFetch = async (_params, signal) => {
    calls++;
    pendingSignal = signal;
    if (calls === 2) throw new Error('تعذر الاتصال بالمورد.');
    return {
      offers: [{ name: '20 Cash', price_usd: calls === 1 ? 1.467 : 1.6 }],
      fields: [{ key: 'user_id', label: 'Unique ID', required: true }],
      fetchedAt: '2026-12-08T16:00:00Z',
    };
  };

  try {
    const build = await esbuild.build({
      stdin: { contents: "export {BulkepinOffers} from './src/modules/catalog/BulkepinOffers'; export {default as React,act} from 'react'; export {createRoot} from 'react-dom/client';", resolveDir: process.cwd() },
      bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', write: false, logLevel: 'silent',
      plugins: [{ name: 'isolated-supplier', setup(builder) {
        builder.onResolve({ filter: /services\/catalog\/bulkepinCatalog$/ }, () => ({ path: 'supplier', namespace: 'mock' }));
        builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const fetchSupplierCatalog=(...args)=>global.__supplierFetch(...args); export const supplierProductId=p=>p.category_id; export class SupplierCatalogError extends Error {}' }));
      } }],
    });
    const bundled = new Module(path.resolve('bulkepin-ui.bundle.cjs'), module);
    bundled.filename = path.resolve('bulkepin-ui.bundle.cjs');
    bundled.paths = module.paths;
    bundled._compile(build.outputFiles[0].text, bundled.filename);
    const { BulkepinOffers, React, act, createRoot } = bundled.exports;
    const root = createRoot(document.getElementById('root'));
    await act(async () => root.render(React.createElement(BulkepinOffers, { product: { name: '8 Ball Pool', category_id: '8_ball_pool' }, kind: 'topups' })));
    assert.equal(calls, 1);
    assert.ok(document.body.textContent.includes('$1.4670'));
    assert.ok(document.body.textContent.includes('Unique ID *'));
    assert.equal(timers.size, 1);

    // The scheduled refresh fails. Preserve the last successful price and mark it stale.
    await act(async () => { const timer = poll; timers.delete(timer); await timer.callback(); });
    assert.ok(document.body.textContent.includes('$1.4670'));
    assert.ok(document.querySelector('[role="alert"]').textContent.includes('آخر تحديث ناجح'));
    assert.equal(timers.size, 1);

    await act(async () => { const timer = poll; timers.delete(timer); await timer.callback(); });
    assert.ok(document.body.textContent.includes('$1.6000'));
    assert.equal(document.querySelector('[role="alert"]'), null);
    await act(async () => root.unmount());
    assert.equal(pendingSignal.aborted, true);
    assert.equal(timers.size, 0);
    console.log('PASS: supplier prices refresh, failures retain marked stale data, recovery clears errors, navigation cancels polling.');
  } finally {
    global.setTimeout = nativeSetTimeout;
    global.clearTimeout = nativeClearTimeout;
    dom.window.close();
  }
}

run().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
