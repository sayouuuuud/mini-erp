import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyBulkCatalogPatch,
  BulkCatalogPatch,
  getScopeExclusionItems,
  previewBulkCatalogImpact,
} from '../src/services/catalog/bulkCatalogPricing';
import { resolveProductPointsCost } from '../src/services/pricing/calculateSellingPricePure';
import type { PricingConfig } from '../src/types/pricing.types';
import type { GameProduct, GameTreeItem } from '../src/types/topup.types';
import { buildErpCatalog, canonicalJson, createErpCatalogWriter } from '../server/erp-catalog.mjs';

const baseConfig: PricingConfig = {
  id: 'cfg_pricing_v3',
  version: 1,
  rateUSD_EGP: 50,
  defaultProfitMarginPercent: 7,
  fixedCostMode: 'manual',
  manualFixedCostEGP: 5,
  monthlyBreakEvenTargetOrders: 1500,
  currencyDisplay: 'EGP',
  minCashbackAmountEGP: 2,
  cashbackPercent: 1,
  referralPercent: 2,
  reservePercent: 0,
  developmentPercent: 0,
  offersPercent: 0,
  safetyMarginPercent: 0,
  updatedAt: '2026-12-16T00:00:00.000Z',
  updatedBy: 'test',
};

function makeProduct(overrides: Partial<GameProduct>): GameProduct {
  return {
    id: 'p1',
    gameId: 'g1',
    gameName: 'Game 1',
    sectionId: 's1',
    sectionName: 'Section 1',
    name: 'Pack 1',
    sku: 'SKU-1',
    costUSD: 10,
    pointsCostPerUnit: 0,
    fixedCostPerOrder: 5,
    profitMarginPercent: 7,
    partnerCommissionPercent: 2,
    cashbackPercent: 1,
    reservePercent: 0,
    developmentPercent: 0,
    calculatedPriceEGP: 557,
    firstOrderCostPriceEGP: 500,
    walletTypeId: 'default',
    autoPricingEnabled: true,
    isCashbackEnabled: true,
    isReferralEnabled: true,
    isActive: true,
    createdAt: '2026-12-16T00:00:00.000Z',
    ...overrides,
  };
}

function makeFixtureTree(): GameTreeItem[] {
  return [
    {
      id: 'g_telegram',
      name: 'Telegram',
      code: 'TG',
      icon: '✈️',
      publisher: 'Telegram',
      cashbackEnabled: true,
      referralEnabled: true,
      isActive: true,
      sections: [
        { id: 'sec_tg_direct', gameId: 'g_telegram', name: 'شحن الألعاب', productsCount: 2 },
      ],
      groups: [], // section without groups (direct products only)
      products: [
        makeProduct({ id: 'tg_3m', gameId: 'g_telegram', gameName: 'Telegram', sectionId: 'sec_tg_direct', sectionName: 'شحن الألعاب', name: '3 months premium', costUSD: 12.23 }),
        makeProduct({ id: 'tg_stars', gameId: 'g_telegram', gameName: 'Telegram', sectionId: 'sec_tg_direct', sectionName: 'شحن الألعاب', name: 'stars50', costUSD: 0.77, pointsCostPerUnit: 1.5, pointsCostManualOverride: true }),
      ],
    },
    {
      id: 'g_mbll',
      name: 'MBLL',
      code: 'MBLL',
      icon: '⚔️',
      publisher: 'Moonton',
      cashbackEnabled: false,
      referralEnabled: true,
      isActive: true,
      sections: [
        { id: 'sec_mbll_prices', gameId: 'g_mbll', name: 'اسعار MBLL', productsCount: 3 },
        { id: 'sec_mbll_sub', gameId: 'g_mbll', parentId: 'sec_mbll_prices', name: 'عروض فرعية', productsCount: 1 },
        { id: 'sec_mbll_other', gameId: 'g_mbll', name: 'قسم آخر', productsCount: 1 },
      ],
      groups: [
        { id: 'grp_weekly', gameId: 'g_mbll', sectionId: 'sec_mbll_prices', name: 'Weekly Pass', isActive: true },
      ],
      products: [
        makeProduct({ id: 'mb_wp1', gameId: 'g_mbll', gameName: 'MBLL', sectionId: 'sec_mbll_prices', sectionName: 'اسعار MBLL', groupId: 'grp_weekly', groupName: 'Weekly Pass', name: 'Weekly Diamond Pass', costUSD: 2.0 }),
        makeProduct({ id: 'mb_direct', gameId: 'g_mbll', gameName: 'MBLL', sectionId: 'sec_mbll_prices', sectionName: 'اسعار MBLL', name: 'Direct 86 Diamonds', costUSD: 1.5 }),
        makeProduct({ id: 'mb_sub', gameId: 'g_mbll', gameName: 'MBLL', sectionId: 'sec_mbll_sub', sectionName: 'عروض فرعية', name: 'Sub Offer', costUSD: 3.0 }),
        makeProduct({ id: 'mb_manual', gameId: 'g_mbll', gameName: 'MBLL', sectionId: 'sec_mbll_other', sectionName: 'قسم آخر', name: 'Manual Price Pack', costUSD: 5.0, autoPricingEnabled: false, useCustomPricing: true, customSellingPriceEGP: 499, calculatedPriceEGP: 499 }),
      ],
    },
  ];
}

const emptyPatch = (overrides: Partial<BulkCatalogPatch>): BulkCatalogPatch => ({
  excludedIds: [],
  applyWallets: false,
  applyBenefits: false,
  cashbackState: 'unchanged',
  referralState: 'unchanged',
  applyPricing: false,
  skipManualPricingProducts: true,
  ...overrides,
});

test('resolveProductPointsCost auto-syncs from costUSD when zero and respects manual override', () => {
  assert.equal(resolveProductPointsCost({ costUSD: 12.23, pointsCostPerUnit: 0 }), 12.23);
  assert.equal(resolveProductPointsCost({ costUSD: 12.23, pointsCostPerUnit: undefined }), 12.23);
  assert.equal(resolveProductPointsCost({ costUSD: 0.77, pointsCostPerUnit: 1.5, pointsCostManualOverride: true }), 1.5);
  assert.equal(resolveProductPointsCost({ costUSD: 10, pointsCostPerUnit: 25 }), 25);
});

test('Cascading bulk pricing across Catalog -> Game -> Section (nested + direct + groups) -> Group preserves costUSD and respects exclusions', () => {
  const tree0 = makeFixtureTree();

  // Level 0: Catalog with Telegram excluded
  const step0 = applyBulkCatalogPatch(
    tree0,
    { level: 'catalog' },
    emptyPatch({
      excludedIds: ['g_telegram'],
      applyWallets: true,
      primaryWalletId: 'w_catalog',
      alternativeWalletIds: ['w_alt'],
      applyPricing: true,
      profitMarginPercent: 10,
      cashbackPercent: 2,
      partnerCommissionPercent: 3,
      reservePercent: 1,
      developmentPercent: 0.5,
      fixedCostPerOrder: 6,
      skipManualPricingProducts: true,
    }),
    baseConfig
  );

  assert.equal(step0.targetedGamesCount, 1);
  // Telegram was excluded -> untouched
  const tgAfter0 = step0.nextTree.find(g => g.id === 'g_telegram')!;
  assert.equal(tgAfter0.products[0].profitMarginPercent, 7);
  assert.equal(tgAfter0.products[0].walletTypeId, 'default');

  // MBLL auto products updated, costUSD preserved, pointsCostPerUnit synced to costUSD
  const mbllAfter0 = step0.nextTree.find(g => g.id === 'g_mbll')!;
  const wp0 = mbllAfter0.products.find(p => p.id === 'mb_wp1')!;
  assert.equal(wp0.costUSD, 2.0);
  assert.equal(wp0.pointsCostPerUnit, 2.0);
  assert.equal(wp0.primaryWalletId, 'w_catalog');
  assert.deepEqual(wp0.alternativeWalletIds, ['w_alt']);
  assert.equal(wp0.profitMarginPercent, 10);
  assert.equal(wp0.companyNetMarginPercent, 10);

  // Manual pricing product skipped for pricing margins, BUT wallet bound & points synced!
  const manual0 = mbllAfter0.products.find(p => p.id === 'mb_manual')!;
  assert.equal(manual0.primaryWalletId, 'w_catalog');
  assert.equal(manual0.pointsCostPerUnit, 5.0);
  assert.equal(manual0.customSellingPriceEGP, 499);
  assert.equal(manual0.calculatedPriceEGP, 499);
  assert.equal(manual0.profitMarginPercent, 7);
  assert.equal(step0.skippedManualPricingCount, 1);

  // Level 1: Game (Telegram) overrides Catalog
  const step1 = applyBulkCatalogPatch(
    step0.nextTree,
    { level: 'game', gameId: 'g_telegram' },
    emptyPatch({
      applyWallets: true,
      primaryWalletId: 'w_tg',
      applyPricing: true,
      profitMarginPercent: 15,
    }),
    baseConfig
  );
  const tgAfter1 = step1.nextTree.find(g => g.id === 'g_telegram')!;
  assert.equal(tgAfter1.products[0].profitMarginPercent, 15);
  assert.equal(tgAfter1.products[0].costUSD, 12.23);
  assert.equal(tgAfter1.products[0].pointsCostPerUnit, 12.23);
  assert.equal(tgAfter1.products[0].primaryWalletId, 'w_tg');
  // Manual points override on stars50 MUST be preserved
  assert.equal(tgAfter1.products[1].pointsCostPerUnit, 1.5);
  assert.equal(tgAfter1.products[1].costUSD, 0.77);

  // Level 2: Section (sec_mbll_prices) includes nested sec_mbll_sub AND excludes grp_weekly
  const step2 = applyBulkCatalogPatch(
    step1.nextTree,
    { level: 'section', gameId: 'g_mbll', sectionId: 'sec_mbll_prices' },
    emptyPatch({
      excludedIds: ['grp_weekly'],
      applyPricing: true,
      profitMarginPercent: 18,
    }),
    baseConfig
  );
  const mbllAfter2 = step2.nextTree.find(g => g.id === 'g_mbll')!;
  assert.equal(mbllAfter2.products.find(p => p.id === 'mb_direct')!.profitMarginPercent, 18);
  assert.equal(mbllAfter2.products.find(p => p.id === 'mb_sub')!.profitMarginPercent, 18);
  assert.equal(mbllAfter2.products.find(p => p.id === 'mb_wp1')!.profitMarginPercent, 10); // excluded group kept level 0 value!

  // Level 3: Group (grp_weekly) overrides for Weekly Pass only, excluding nothing
  const step3 = applyBulkCatalogPatch(
    step2.nextTree,
    { level: 'group', gameId: 'g_mbll', sectionId: 'sec_mbll_prices', groupId: 'grp_weekly' },
    emptyPatch({
      applyPricing: true,
      profitMarginPercent: 25,
      fixedCostPerOrder: 12,
    }),
    baseConfig
  );
  const mbllAfter3 = step3.nextTree.find(g => g.id === 'g_mbll')!;
  const wp3 = mbllAfter3.products.find(p => p.id === 'mb_wp1')!;
  assert.equal(wp3.profitMarginPercent, 25);
  assert.equal(wp3.fixedCostPerOrder, 12);
  assert.equal(wp3.costUSD, 2.0);
  // Previous direct product remains at 18%
  assert.equal(mbllAfter3.products.find(p => p.id === 'mb_direct')!.profitMarginPercent, 18);
});

test('Benefits sync updates game.cashbackEnabled cleanly on full-game and partial-section enables without leaking to sibling products', () => {
  const tree = makeFixtureTree();
  // Enable cashback ONLY on sec_mbll_prices inside MBLL (whose game.cashbackEnabled was false!)
  const partialEnable = applyBulkCatalogPatch(
    tree,
    { level: 'section', gameId: 'g_mbll', sectionId: 'sec_mbll_prices' },
    emptyPatch({
      applyBenefits: true,
      cashbackState: 'enable',
    }),
    baseConfig
  );
  const mbllPartial = partialEnable.nextTree.find(g => g.id === 'g_mbll')!;
  assert.equal(mbllPartial.cashbackEnabled, true);
  assert.equal(mbllPartial.products.find(p => p.id === 'mb_wp1')!.isCashbackEnabled, true);
  assert.equal(mbllPartial.products.find(p => p.id === 'mb_direct')!.isCashbackEnabled, true);
  assert.equal(mbllPartial.products.find(p => p.id === 'mb_sub')!.isCashbackEnabled, true);
  // Untargeted product inside sec_mbll_other MUST remain disabled!
  assert.equal(mbllPartial.products.find(p => p.id === 'mb_manual')!.isCashbackEnabled, false);

  // Full-game disable on Telegram sets game.cashbackEnabled = false too
  const fullDisable = applyBulkCatalogPatch(
    partialEnable.nextTree,
    { level: 'game', gameId: 'g_telegram' },
    emptyPatch({
      applyBenefits: true,
      cashbackState: 'disable',
      referralState: 'disable',
    }),
    baseConfig
  );
  const tgFull = fullDisable.nextTree.find(g => g.id === 'g_telegram')!;
  assert.equal(tgFull.cashbackEnabled, false);
  assert.equal(tgFull.referralEnabled, false);
  assert.equal(tgFull.products.every(p => p.isCashbackEnabled === false && p.isReferralEnabled === false), true);
});

test('Exclusion list & atomic B% >= 80% rejection & server erp-catalog pointsCostPerUnit sync', () => {
  const tree = makeFixtureTree();

  // Direct-products-only section lists products; mixed section lists groups + direct products
  const tgItems = getScopeExclusionItems(tree, { level: 'section', gameId: 'g_telegram', sectionId: 'sec_tg_direct' });
  assert.equal(tgItems.length, 2);
  assert.ok(tgItems.every(i => i.kind === 'product'));

  const mbItems = getScopeExclusionItems(tree, { level: 'section', gameId: 'g_mbll', sectionId: 'sec_mbll_prices' });
  assert.ok(mbItems.some(i => i.kind === 'group' && i.id === 'grp_weekly'));
  assert.ok(mbItems.some(i => i.kind === 'product' && i.id === 'mb_direct'));

  const impact = previewBulkCatalogImpact(tree, { level: 'catalog' }, {
    excludedIds: ['g_telegram'],
    applyWallets: false,
    applyBenefits: false,
    applyPricing: true,
    skipManualPricingProducts: true,
  });
  assert.equal(impact.targetedGamesCount, 1);
  assert.equal(impact.targetedProductsCount, 4);
  assert.equal(impact.skippedManualPricingCount, 1);
  assert.equal(impact.affectedProductsCount, 3);

  // Excluding all items in a group/section reports 0 targeted games & 0 affected products
  const emptyGroupImpact = previewBulkCatalogImpact(
    tree,
    { level: 'group', gameId: 'g_mbll', sectionId: 'sec_mbll_prices', groupId: 'grp_weekly' },
    {
      excludedIds: ['mb_wp1'],
      applyWallets: false,
      applyBenefits: false,
      applyPricing: true,
      skipManualPricingProducts: true,
    }
  );
  assert.equal(emptyGroupImpact.targetedGamesCount, 0);
  assert.equal(emptyGroupImpact.affectedProductsCount, 0);

  // Disabling skipManualPricingProducts converts manual products to auto-pricing cleanly
  const includeManual = applyBulkCatalogPatch(
    tree,
    { level: 'section', gameId: 'g_mbll', sectionId: 'sec_mbll_other' },
    emptyPatch({
      applyPricing: true,
      profitMarginPercent: 12,
      skipManualPricingProducts: false,
    }),
    baseConfig
  );
  const convertedManual = includeManual.nextTree.find(g => g.id === 'g_mbll')!.products.find(p => p.id === 'mb_manual')!;
  assert.equal(convertedManual.autoPricingEnabled, true);
  assert.equal(convertedManual.useCustomPricing, false);
  assert.equal(convertedManual.customSellingPriceEGP, undefined);
  assert.equal(convertedManual.profitMarginPercent, 12);
  assert.equal(convertedManual.companyNetMarginPercent, 12);
  assert.equal(convertedManual.costUSD, 5.0);
  assert.equal(convertedManual.pointsCostPerUnit, 5.0);
  assert.notEqual(convertedManual.calculatedPriceEGP, 499);

  // Reject >= 80% total deductions atomically
  assert.throws(
    () =>
      applyBulkCatalogPatch(
        tree,
        { level: 'catalog' },
        emptyPatch({
          applyPricing: true,
          cashbackPercent: 40,
          partnerCommissionPercent: 30,
          reservePercent: 10,
        }),
        baseConfig
      ),
    /80%/
  );

  // Server erp-catalog sync initializes and updates pointsCostPerUnit automatically unless overridden
  const firstSync = buildErpCatalog(
    [],
    [
      {
        id: 'grp_1',
        name: '3 months premium',
        game: 'Telegram',
        placement: { gameId: 'supplier_tg', gameName: 'Telegram', sectionId: 'supplier_sec_tg', sectionName: 'Premium' },
        best: { sourceId: 's1', externalId: 'ext1', sourceName: 'Supplier', usdPrice: 12.23, fetchedAt: '2026-12-16T00:00:00Z' },
        offers: [],
      },
      {
        id: 'grp_2',
        name: 'Custom Points Pack',
        game: 'Telegram',
        placement: { gameId: 'supplier_tg', gameName: 'Telegram', sectionId: 'supplier_sec_tg', sectionName: 'Premium' },
        best: { sourceId: 's1', externalId: 'ext2', sourceName: 'Supplier', usdPrice: 5.0, fetchedAt: '2026-12-16T00:00:00Z' },
        offers: [],
      },
    ],
    baseConfig,
    []
  );
  const builtGame = firstSync.find((g: any) => g.id === 'supplier_tg');
  assert.equal(builtGame.products[0].costUSD, 12.23);
  assert.equal(builtGame.products[0].pointsCostPerUnit, 12.23);

  // Lock manual override on grp_2 and simulate supplier price change
  builtGame.products[1].pointsCostManualOverride = true;
  builtGame.products[1].pointsCostPerUnit = 99;
  const secondSync = buildErpCatalog(
    firstSync,
    [
      {
        id: 'grp_1',
        name: '3 months premium',
        game: 'Telegram',
        best: { sourceId: 's1', externalId: 'ext1', sourceName: 'Supplier', usdPrice: 14.5, fetchedAt: '2026-12-16T01:00:00Z' },
        offers: [],
      },
      {
        id: 'grp_2',
        name: 'Custom Points Pack',
        game: 'Telegram',
        best: { sourceId: 's1', externalId: 'ext2', sourceName: 'Supplier', usdPrice: 6.25, fetchedAt: '2026-12-16T01:00:00Z' },
        offers: [],
      },
    ],
    baseConfig,
    []
  );
  const builtAfter = secondSync.find((g: any) => g.id === 'supplier_tg');
  assert.equal(builtAfter.products[0].costUSD, 14.5);
  assert.equal(builtAfter.products[0].pointsCostPerUnit, 14.5);
  assert.equal(builtAfter.products[1].costUSD, 6.25);
  assert.equal(builtAfter.products[1].pointsCostPerUnit, 99);
});

test('erp-catalog avoids phantom JSONB key-order / fetchedAt writes and CAS retry preserves concurrent admin edits', async () => {
  // 1. Key-order-insensitive canonicalJson & no churn when only fetchedAt changes
  assert.equal(
    canonicalJson({ url: '/a.webp', sourceId: 's1' }),
    canonicalJson({ sourceId: 's1', url: '/a.webp' }),
  );

  const initialTree = buildErpCatalog(
    [],
    [
      {
        id: 'grp_no_churn',
        name: 'Pack 100',
        game: 'Marvel Rivals',
        placement: { gameId: 'supplier_mr', gameName: 'Marvel Rivals', sectionId: 'supplier_sec_mr', sectionName: 'شحن الألعاب' },
        best: { sourceId: 's1', externalId: 'e1', sourceName: 'g2bulk', usdPrice: 1.0, fetchedAt: '2026-12-16T01:00:00Z' },
        offers: [{ sourceId: 's1', game: 'Marvel Rivals', cachedGameImage: '/supplier-media/' + 'a'.repeat(64) + '.webp' }],
      },
    ],
    baseConfig,
    [],
    '2026-12-16T01:00:00Z',
  );
  // Simulate Postgres JSONB reordering supplierImage keys (url before sourceId)
  const dbShapedTree = structuredClone(initialTree);
  dbShapedTree[0].supplierImage = {
    url: initialTree[0].supplierImage.url,
    sourceId: initialTree[0].supplierImage.sourceId,
  };
  const nextSamePrice = buildErpCatalog(
    dbShapedTree,
    [
      {
        id: 'grp_no_churn',
        name: 'Pack 100',
        game: 'Marvel Rivals',
        placement: { gameId: 'supplier_mr', gameName: 'Marvel Rivals', sectionId: 'supplier_sec_mr', sectionName: 'شحن الألعاب' },
        best: { sourceId: 's1', externalId: 'e1', sourceName: 'g2bulk', usdPrice: 1.0, fetchedAt: '2026-12-16T01:05:00Z' },
        offers: [{ sourceId: 's1', game: 'Marvel Rivals', cachedGameImage: '/supplier-media/' + 'a'.repeat(64) + '.webp' }],
      },
    ],
    baseConfig,
    [],
    '2026-12-16T01:05:00Z',
  );
  assert.equal(canonicalJson(nextSamePrice), canonicalJson(dbShapedTree));

  // 2. CAS fallback detects concurrent admin bulk edit and retries instead of overwriting it
  let storedTree = structuredClone(dbShapedTree);
  let storedUpdatedAt = '2026-12-16T01:00:00.000+00:00';
  let readCount = 0;
  let patchAttempts = 0;

  const writer = createErpCatalogWriter({
    url: 'https://erp.example',
    key: 'service-key',
    catalog: {
      catalog: () => [
        {
          id: 'grp_no_churn',
          name: 'Pack 100',
          game: 'Marvel Rivals',
          placement: { gameId: 'supplier_mr', gameName: 'Marvel Rivals', sectionId: 'supplier_sec_mr', sectionName: 'شحن الألعاب' },
          best: { sourceId: 's1', externalId: 'e1', sourceName: 'g2bulk', usdPrice: 2.0, fetchedAt: '2026-12-16T01:10:00Z' },
          offers: [],
        },
      ],
    },
    fetcher: async (urlStr: string, opts?: any) => {
      if (urlStr.includes('system_kv?select=')) {
        readCount++;
        return Response.json([
          { key: 'games_tree', value: structuredClone(storedTree), updated_at: storedUpdatedAt },
          { key: 'nzm_jkr_games_tree', value: structuredClone(storedTree), updated_at: storedUpdatedAt },
          { key: 'nzm_jkr_exchange_rate', value: { rateUSD_EGP: 50, fixedCostPerOrderEGP: 5 } },
          { key: 'nzm_jkr_central_pricing_config_v3', value: baseConfig },
        ]);
      }
      if (urlStr.includes('rpc/erp_supplier_catalog_commit')) {
        return new Response(JSON.stringify({ message: 'invalid_supplier_catalog_group' }), { status: 400 });
      }
      if (opts?.method === 'PATCH' && urlStr.includes('key=eq.nzm_jkr_games_tree')) {
        patchAttempts++;
        if (patchAttempts === 1) {
          // Simulate admin saving a bulk margin (25%) while server sync was in flight!
          storedTree[0].products[0].profitMarginPercent = 25;
          storedTree[0].products[0].companyNetMarginPercent = 25;
          storedUpdatedAt = '2026-12-16T01:10:01.000+00:00';
          return Response.json([]); // 0 rows matched old updated_at -> conflict!
        }
        assert.ok(urlStr.includes(encodeURIComponent(storedUpdatedAt)));
        const body = JSON.parse(opts.body);
        storedTree = body.value;
        storedUpdatedAt = body.updated_at;
        return Response.json([{ key: 'nzm_jkr_games_tree', updated_at: storedUpdatedAt }]);
      }
      return Response.json({ ok: true });
    },
  });

  await writer.sync();
  assert.equal(readCount, 2);
  assert.equal(patchAttempts, 2);
  // Admin's 25% margin MUST be preserved AND supplier's new $2.00 cost merged on top!
  assert.equal(storedTree[0].products[0].profitMarginPercent, 25);
  assert.equal(storedTree[0].products[0].costUSD, 2.0);
  assert.equal(storedTree[0].products[0].pointsCostPerUnit, 2.0);
});
