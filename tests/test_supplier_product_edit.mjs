import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import ts from 'typescript';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { buildErpCatalog } from '../server/erp-catalog.mjs';

const config = { rateUSD_EGP: 50, manualFixedCostEGP: 5, defaultProfitMarginPercent: 7 };
const groups = [{ id: 'edit-regression', name: 'Test 100 coins', best: {
  usdPrice: 4, sourceId: 'one', sourceName: 'One', externalId: '100',
  fetchedAt: '2026-12-09T00:00:00.000Z',
} }];
const freshTree = () => buildErpCatalog([], groups, config);
const outage = tree => buildErpCatalog(tree, [{ ...groups[0], best: null }], config);

// Render the real catalog and edit form. Only external services and unrelated
// dialogs are isolated; edits must go through the actual form save handler.
const catalogPath = path.resolve('src/modules/catalog/CatalogModule.tsx');
const source = ts.createSourceFile(catalogPath, readFileSync(catalogPath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const unrelated = new Map();
for (const node of source.statements) {
  if (!ts.isImportDeclaration(node)) continue;
  const specifier = node.moduleSpecifier.text;
  const bindings = node.importClause?.namedBindings;
  if (bindings && ts.isNamedImports(bindings)) unrelated.set(specifier, bindings.elements.map(e => e.name.text));
}
const mocks = {
  '../../database/db': 'export const db=globalThis.__productEditDB;',
  '../../context/AuthContext': "export const useAuth=()=>({user:{role:'admin',fullName:'Test'}});",
  '../../context/NotificationContext': 'export const useNotifications=()=>({showToast:()=>{}});',
  '../../context/LayoutOrderContext': 'export const useLayoutOrder=()=>({getOrderedItems:(_,items)=>items});',
  '../../services/eventBus': 'export const eventBus={subscribe:()=>()=>{},publish:()=>{}}; export const SYSTEM_EVENTS={};',
  '../../services/pricing/pricingEngine': `export const PricingEngine={getConfig:()=>(${JSON.stringify(config)}),getPricingConfig:()=>(${JSON.stringify(config)}),getEffectiveProductPrice:p=>p.calculatedPriceEGP,calculateSellingPrice:()=>({finalSellingPriceEGP:250,dealerPriceEGP:240,firstOrderCostPriceEGP:200})};`,
  '../../services/financial/jkrWalletEngine': 'export const JKRWalletEngine={getWallets:()=>[],getWalletById:()=>undefined};',
  '../../components/common/Modal': "import React from 'react'; export const Modal=({isOpen,title,children})=>isOpen?<div role='dialog' aria-label={title}>{children}</div>:null;",
};
const bundled = await build({
  stdin: { contents: "export {CatalogModule} from './src/modules/catalog/CatalogModule';", resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, platform: 'node', format: 'cjs', write: false,
  external: ['react', 'react-dom', 'react-dom/*'],
  plugins: [{ name: 'isolated-catalog-services', setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => {
      if (/\/database\/db$/.test(args.path)) return { path: '../../database/db', namespace: 'mock' };
      if (args.importer !== catalogPath) return;
      if (args.path in mocks) return { path: args.path, namespace: 'mock' };
      if (args.path.startsWith('./') || args.path.startsWith('../../components/') && !/common\/(Button|Input|Card|Badge)$/.test(args.path)) {
        return { path: args.path, namespace: 'mock' };
      }
    });
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({
      contents: mocks[args.path] ?? (unrelated.get(args.path) || []).map(name => `export const ${name}=()=>null;`).join('\n'),
      loader: 'tsx', resolveDir: process.cwd(),
    }));
  } }],
});

async function edit(tree, action) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://erp.test' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document,
    localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement, IS_REACT_ACT_ENVIRONMENT: true });
  let saved;
  globalThis.__productEditDB = new Proxy({
    getGameTree: () => structuredClone(tree),
    getExchangeRate: () => ({ rateUSD_EGP: 50, fixedCostPerOrderEGP: 5 }),
    saveGameProduct: product => {
      saved = structuredClone(product);
      const game = tree.find(game => game.id === product.gameId);
      game.products[game.products.findIndex(item => item.id === product.id)] = saved;
    },
  }, { get: (target, key) => target[key] ?? (() => []) });
  const require = createRequire(import.meta.url);
  const Module = require('node:module');
  const m = new Module(path.resolve('product-edit.bundle.cjs'));
  m.filename = path.resolve('product-edit.bundle.cjs'); m.paths = require.resolve.paths('react');
  m._compile(bundled.outputFiles[0].text, m.filename);
  const React = require('react');
  const { act } = React;
  const { createRoot } = require('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  try {
    await act(async () => root.render(React.createElement(m.exports.CatalogModule)));
    const editButton = document.querySelector('button[title="تعديل"]');
    assert.ok(editButton, 'product edit button is rendered');
    await act(async () => editButton.click());
    const form = document.querySelector('[role="dialog"] form');
    assert.ok(form, 'real product edit form opens');
    const fill = async (input, value) => act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    const status = () => [...form.querySelectorAll('label')].find(label => /حالة توفر المنتج|التفعيل الإداري/.test(label.textContent))?.querySelector('input');
    await action({ form, status, fill, act });
    await act(async () => form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
    assert.ok(saved, 'save reaches product persistence');
    return tree;
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete globalThis.__productEditDB;
  }
}

test('editing a supplier product preserves its link and manual price through the next sync', async () => {
  const tree = freshTree();
  const before = structuredClone(tree[0].products[0]);
  Object.assign(tree[0].products[0], { autoPricingEnabled: false, useCustomPricing: true, calculatedPriceEGP: 333, customSellingPriceEGP: 333 });
  const edited = await edit(tree, async ({ form, fill }) => {
    await fill([...form.querySelectorAll('input')].find(input => input.value === before.name), 'Edited product');
  });
  const product = edited[0].products[0];
  for (const key of ['supplierCatalogId', 'supplierSourceId', 'supplierExternalId', 'supplierName', 'supplierFetchedAt']) assert.equal(product[key], before[key], key);
  assert.equal(product.name, 'Edited product');
  const synced = buildErpCatalog(edited, groups, config)[0].products;
  assert.equal(synced.length, 1, 'no duplicate supplier product');
  assert.equal(synced[0].calculatedPriceEGP, 333, 'manual selling price is retained');
});

test('admin can disable during an outage and recovery respects the saved decision', async () => {
  const tree = await edit(outage(freshTree()), async ({ form, status, fill, act }) => {
    assert.equal(status().checked, true, 'supplier outage does not turn off administrative activation');
    await act(async () => status().click());
    await fill(form.querySelector('input[placeholder="مثال: نفاد المخزون أو صيانة المزود"]'), 'Administrative pause');
  });
  const result = buildErpCatalog(tree, groups, config)[0].products;
  assert.equal(result.length, 1);
  assert.equal(result[0].isActive, false);
  assert.equal(result[0].disabledReason, 'Administrative pause');
});

test('saving keeps supplier state refreshed while the edit form was open', async () => {
  const tree = freshTree();
  const edited = await edit(tree, async () => {
    const updated = outage(tree);
    Object.assign(updated[0].products[0], {
      supplierSourceId: 'new-winner', supplierExternalId: '200',
      supplierName: 'New winner', supplierFetchedAt: '2026-12-09T00:05:00.000Z',
    });
    tree.splice(0, tree.length, ...updated);
  });
  const product = edited[0].products[0];
  assert.equal(product.supplierSourceId, 'new-winner');
  assert.equal(product.supplierExternalId, '200');
  assert.equal(product.supplierName, 'New winner');
  assert.equal(product.supplierFetchedAt, '2026-12-09T00:05:00.000Z');
  assert.equal(product.supplierUnavailable, true);
  assert.equal(product.isActive, false, 'saving must respect the latest supplier outage');
  assert.equal(buildErpCatalog(edited, groups, config)[0].products.length, 1);
});

test('ordinary product edits still save administrative status and manual prices', async () => {
  const tree = freshTree();
  const product = tree[0].products[0];
  for (const key of Object.keys(product)) if (key.startsWith('supplier')) delete product[key];
  Object.assign(product, { autoPricingEnabled: false, useCustomPricing: true, calculatedPriceEGP: 333, customSellingPriceEGP: 333 });
  const edited = await edit(tree, async ({ status, act }) => {
    await act(async () => status().click());
  });
  assert.equal(edited[0].products[0].isActive, false);
  assert.equal(edited[0].products[0].calculatedPriceEGP, 333);
  assert.equal(edited[0].products[0].supplierCatalogId, undefined);
});

test('editing during outage retains automatic recovery, while enabling waits for a fresh offer', async () => {
  let tree = await edit(outage(freshTree()), async ({ status }) => assert.equal(status().checked, true));
  assert.equal(tree[0].products[0].isActive, false, 'cannot sell while supplier is unavailable');
  tree = buildErpCatalog(tree, groups, config);
  assert.equal(tree[0].products[0].isActive, true, 'unchanged admin activation survives an ordinary edit');
  tree[0].products[0].isActive = false;
  tree[0].products[0].disabledReason = 'Administrative pause';
  tree = await edit(outage(tree), async ({ status, act }) => {
    assert.equal(status().checked, false);
    await act(async () => status().click());
  });
  assert.equal(tree[0].products[0].isActive, false, 'admin enable cannot bypass unavailable offer');
  tree = buildErpCatalog(tree, groups, config);
  assert.equal(tree[0].products[0].isActive, true);
  assert.equal(tree[0].products[0].disabledReason, undefined);
});

test('legacy administrative reason set during outage survives repeated failures and recovery', () => {
  for (const repeatOutage of [false, true]) {
    let tree = outage(freshTree());
    tree[0].products[0].disabledReason = 'Administrative pause';
    if (repeatOutage) tree = outage(tree);
    tree = buildErpCatalog(tree, groups, config);
    assert.equal(tree[0].products[0].isActive, false);
    assert.equal(tree[0].products[0].disabledReason, 'Administrative pause');
  }
});
