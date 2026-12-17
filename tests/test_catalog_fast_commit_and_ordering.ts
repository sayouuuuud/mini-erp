import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import {
  computeCatalogGameDiff,
  reorderGamesInTree,
  reorderGroupsInSection,
  reorderOrMoveProductInTree,
  reorderSectionsInGame,
  sortCatalogProductsByPrice,
} from '../src/services/catalog/catalogOrdering';
import type { GameProduct, GameTreeItem } from '../src/types/topup.types';
import { applyCatalogGameDiff, createErpCatalogWriter } from '../server/erp-catalog.mjs';
import { createSourceStore } from '../server/source-store.mjs';
import { createCatalogStore } from '../server/catalog-store.mjs';
import { createSupplierWorker } from '../server/supplier-worker.mjs';
import { createApp } from '../server/http.mjs';

function makeProduct(overrides: Partial<GameProduct>): GameProduct {
  return {
    id: 'p1',
    gameId: 'g1',
    gameName: 'Game 1',
    sectionId: 's1',
    sectionName: 'Section 1',
    name: 'Pack 1',
    sku: 'SKU-1',
    costUSD: 1,
    pointsCostPerUnit: 1,
    fixedCostPerOrder: 5,
    profitMarginPercent: 7,
    partnerCommissionPercent: 2,
    cashbackPercent: 1,
    calculatedPriceEGP: 100,
    firstOrderCostPriceEGP: 90,
    walletTypeId: 'default',
    autoPricingEnabled: true,
    isActive: true,
    createdAt: '2026-12-17T00:00:00.000Z',
    ...overrides,
  };
}

function makeSampleTree(): GameTreeItem[] {
  return [
    {
      id: 'g_1',
      name: 'PUBG',
      code: 'PUBG',
      icon: '🔫',
      publisher: 'Krafton',
      isActive: true,
      orderIndex: 0,
      sections: [
        { id: 's_main', gameId: 'g_1', name: 'الشدات', productsCount: 4, order: 0 },
        { id: 's_sub', gameId: 'g_1', parentId: 's_main', name: 'عروض خاصة', productsCount: 2, order: 1 },
        { id: 's_other', gameId: 'g_1', name: 'قسم مستقل', productsCount: 2, order: 2 },
      ],
      groups: [
        { id: 'grp_a', gameId: 'g_1', sectionId: 's_main', name: 'مجموعة أ', order: 0, orderIndex: 0 },
        { id: 'grp_b', gameId: 'g_1', sectionId: 's_main', name: 'مجموعة ب', order: 1, orderIndex: 1 },
      ],
      products: [
        makeProduct({ id: 'p_a1', gameId: 'g_1', sectionId: 's_main', groupId: 'grp_a', name: '660 UC', calculatedPriceEGP: 500 }),
        makeProduct({ id: 'p_a2', gameId: 'g_1', sectionId: 's_main', groupId: 'grp_a', name: '60 UC', calculatedPriceEGP: 55 }),
        makeProduct({ id: 'p_a3', gameId: 'g_1', sectionId: 's_main', groupId: 'grp_a', name: 'Manual 325 UC', autoPricingEnabled: false, useCustomPricing: true, customSellingPriceEGP: 240, calculatedPriceEGP: 999 }),
        makeProduct({ id: 'p_dir1', gameId: 'g_1', sectionId: 's_main', name: 'Direct 1800', calculatedPriceEGP: 1200 }),
        makeProduct({ id: 'p_sub1', gameId: 'g_1', sectionId: 's_sub', name: 'Sub Expensive', calculatedPriceEGP: 800 }),
        makeProduct({ id: 'p_sub2', gameId: 'g_1', sectionId: 's_sub', name: 'Sub Cheap', calculatedPriceEGP: 120 }),
        makeProduct({ id: 'p_other1', gameId: 'g_1', sectionId: 's_other', name: 'Other Expensive', calculatedPriceEGP: 400 }),
        makeProduct({ id: 'p_other2', gameId: 'g_1', sectionId: 's_other', name: 'Other Cheap', calculatedPriceEGP: 150 }),
      ],
    },
    {
      id: 'g_2',
      name: 'Free Fire',
      code: 'FF',
      icon: '🔥',
      publisher: 'Garena',
      isActive: true,
      orderIndex: 1,
      sections: [{ id: 's_ff', gameId: 'g_2', name: 'جواهر', productsCount: 2, order: 0 }],
      groups: [],
      products: [
        makeProduct({ id: 'ff_1', gameId: 'g_2', sectionId: 's_ff', name: '2000D', calculatedPriceEGP: 900 }),
        makeProduct({ id: 'ff_2', gameId: 'g_2', sectionId: 's_ff', name: '100D', calculatedPriceEGP: 50 }),
      ],
    },
    {
      id: 'g_3',
      name: 'Valorant',
      code: 'VAL',
      icon: '🎯',
      publisher: 'Riot',
      isActive: true,
      orderIndex: 2,
      sections: [{ id: 's_val', gameId: 'g_3', name: 'VP', productsCount: 0, order: 0 }],
      groups: [],
      products: [],
    },
  ];
}

test('sortCatalogProductsByPrice sorts within Game / Section (including nested sub-sections) / Group buckets accurately', () => {
  const tree0 = makeSampleTree();

  // 1. Group level asc: Manual product uses customSellingPriceEGP (240), not calculatedPriceEGP (999)
  const grpAsc = sortCatalogProductsByPrice(
    tree0,
    { level: 'group', gameId: 'g_1', sectionId: 's_main', groupId: 'grp_a' },
    'asc'
  );
  const g1GrpAsc = grpAsc[0].products.filter(p => p.groupId === 'grp_a').map(p => p.id);
  assert.deepEqual(g1GrpAsc, ['p_a2', 'p_a3', 'p_a1']); // 55 -> 240 -> 500
  // Sub and other sections remain untouched
  assert.deepEqual(
    grpAsc[0].products.filter(p => p.sectionId === 's_sub').map(p => p.id),
    ['p_sub1', 'p_sub2']
  );

  // 2. Section level desc (includes nested s_sub, does NOT touch s_other or move products across buckets)
  const secDesc = sortCatalogProductsByPrice(
    grpAsc,
    { level: 'section', gameId: 'g_1', sectionId: 's_main' },
    'desc'
  );
  assert.deepEqual(
    secDesc[0].products.filter(p => p.groupId === 'grp_a').map(p => p.id),
    ['p_a1', 'p_a3', 'p_a2']
  );
  assert.deepEqual(
    secDesc[0].products.filter(p => p.sectionId === 's_sub').map(p => p.id),
    ['p_sub1', 'p_sub2'] // 800 -> 120
  );
  assert.deepEqual(
    secDesc[0].products.filter(p => p.sectionId === 's_other').map(p => p.id),
    ['p_other1', 'p_other2'] // untouched because s_other wasn't targeted
  );

  // 3. Game level asc sorts every bucket inside g_1 (including s_other), while leaving g_2 untouched
  const gameAsc = sortCatalogProductsByPrice(secDesc, { level: 'game', gameId: 'g_1' }, 'asc');
  assert.deepEqual(
    gameAsc[0].products.filter(p => p.groupId === 'grp_a').map(p => p.id),
    ['p_a2', 'p_a3', 'p_a1']
  );
  assert.deepEqual(
    gameAsc[0].products.filter(p => p.sectionId === 's_sub').map(p => p.id),
    ['p_sub2', 'p_sub1']
  );
  assert.deepEqual(
    gameAsc[0].products.filter(p => p.sectionId === 's_other').map(p => p.id),
    ['p_other2', 'p_other1']
  );
  assert.deepEqual(gameAsc[1].products.map(p => p.id), ['ff_1', 'ff_2']);

  // 4. Manual drag-and-drop after price sort overrides freely
  const customAfterSort = reorderOrMoveProductInTree(gameAsc, {
    sourceGameId: 'g_1',
    productId: 'p_a1',
    targetGameId: 'g_1',
    targetSectionId: 's_main',
    targetGroupId: 'grp_a',
    targetProductId: 'p_a2',
    position: 'before',
  });
  assert.equal(customAfterSort.moved, true);
  assert.equal(customAfterSort.sameContainer, true);
  assert.deepEqual(
    customAfterSort.nextTree[0].products.filter(p => p.groupId === 'grp_a').map(p => p.id),
    ['p_a1', 'p_a2', 'p_a3']
  );
});

test('Drag-and-drop helpers reorder Games, Sections, Groups, and move Products across containers/games', () => {
  const tree0 = makeSampleTree();

  // Reorder games: move g_3 before g_1
  const gamesReordered = reorderGamesInTree(tree0, 'g_3', 'g_1', 'before');
  assert.deepEqual(gamesReordered.map(g => g.id), ['g_3', 'g_1', 'g_2']);
  assert.deepEqual(gamesReordered.map(g => g.orderIndex), [0, 1, 2]);

  // Reorder sections inside g_1: move s_other before s_main
  const secsReordered = reorderSectionsInGame(gamesReordered, 'g_1', 's_other', 's_main', 'before');
  const g1Sec = secsReordered.find(g => g.id === 'g_1')!;
  assert.deepEqual(g1Sec.sections.map(s => s.id), ['s_other', 's_main', 's_sub']);
  assert.deepEqual(g1Sec.sections.map(s => s.order), [0, 1, 2]);

  // Reorder groups inside s_main: move grp_b before grp_a
  const grpsReordered = reorderGroupsInSection(secsReordered, 'g_1', 's_main', 'grp_b', 'grp_a', 'before');
  const g1Grp = grpsReordered.find(g => g.id === 'g_1')!;
  assert.deepEqual(g1Grp.groups!.map(gr => gr.id), ['grp_b', 'grp_a']);

  // Move product across groups (p_a1 into grp_b)
  const crossGroup = reorderOrMoveProductInTree(grpsReordered, {
    sourceGameId: 'g_1',
    productId: 'p_a1',
    targetGameId: 'g_1',
    targetSectionId: 's_main',
    targetGroupId: 'grp_b',
  });
  assert.equal(crossGroup.moved, true);
  assert.equal(crossGroup.sameContainer, false);
  const movedProd = crossGroup.nextTree.find(g => g.id === 'g_1')!.products.find(p => p.id === 'p_a1')!;
  assert.equal(movedProd.groupId, 'grp_b');
  assert.equal(movedProd.groupName, 'مجموعة ب');

  // Move product across games (p_a1 from g_1 -> g_2 direct in s_ff before ff_2)
  const crossGame = reorderOrMoveProductInTree(crossGroup.nextTree, {
    sourceGameId: 'g_1',
    productId: 'p_a1',
    targetGameId: 'g_2',
    targetSectionId: 's_ff',
    targetProductId: 'ff_2',
    position: 'before',
  });
  assert.equal(crossGame.moved, true);
  assert.equal(crossGame.sameContainer, false);
  assert.equal(crossGame.nextTree.find(g => g.id === 'g_1')!.products.some(p => p.id === 'p_a1'), false);
  assert.deepEqual(
    crossGame.nextTree.find(g => g.id === 'g_2')!.products.map(p => p.id),
    ['ff_1', 'p_a1', 'ff_2']
  );
});

test('computeCatalogGameDiff & applyCatalogGameDiff minimize payloads and preserve concurrent supplier games', () => {
  const tree0 = makeSampleTree();

  // 1. Reorder games -> upsertedGames is EMPTY, only gameOrder sent!
  const reordered = reorderGamesInTree(tree0, 'g_3', 'g_1', 'before');
  const reorderDiff = computeCatalogGameDiff(tree0, reordered);
  assert.equal(reorderDiff.mode, 'diff');
  assert.equal(reorderDiff.unchanged, false);
  assert.deepEqual(reorderDiff.upsertedGames, []);
  assert.deepEqual(reorderDiff.deletedGameIds, []);
  assert.deepEqual(reorderDiff.gameOrder, ['g_3', 'g_1', 'g_2']);

  // Simulate concurrent supplier game added on server while client reordered g_1..g_3
  const serverWithConcurrent = [
    ...tree0,
    { id: 'supplier_concurrent', name: 'New Supplier Game', code: 'SUP', icon: '🎮', publisher: 'S', isActive: true, sections: [], groups: [], products: [] },
  ];
  const mergedReorder = applyCatalogGameDiff(serverWithConcurrent, reorderDiff);
  assert.deepEqual(
    mergedReorder.map((g: any) => g.id),
    ['g_3', 'g_1', 'g_2', 'supplier_concurrent']
  );

  // 2. Editing 1 game sends ONLY that 1 game, deleting a game marks deletedGameIds
  const editedOne = structuredClone(tree0);
  editedOne[1].products[0].name = '2000 Diamonds Edited';
  const filtered = editedOne.filter(g => g.id !== 'g_3');
  const editDiff = computeCatalogGameDiff(tree0, filtered);
  assert.equal(editDiff.upsertedGames.length, 1);
  assert.equal(editDiff.upsertedGames[0].id, 'g_2');
  assert.deepEqual(editDiff.deletedGameIds, ['g_3']);

  const mergedEdit = applyCatalogGameDiff(tree0, editDiff);
  assert.deepEqual(mergedEdit.map((g: any) => g.id), ['g_1', 'g_2']);
  assert.equal(mergedEdit[1].products[0].name, '2000 Diamonds Edited');
});

test('POST /api/catalog/commit enforces admin auth, uses treeCache, handles CAS conflict retry cleanly, and serializes with erp.sync()', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'erp-fast-catalog-'));
  const store = createSourceStore(join(dir, 'sources.sqlite'), 'cd'.repeat(32));
  const catalog = createCatalogStore(store);
  const worker = createSupplierWorker(store, catalog, { reader: async () => ({ products: [] }) });

  const tree0 = makeSampleTree();
  let storedPrimary = structuredClone(tree0);
  let storedMirror = structuredClone(tree0);
  let updatedAt = '2026-12-17T00:00:00.000+00:00';
  let valueReadCalls = 0;
  let patchCalls = 0;
  let simulateExternalConflictOnce = true;

  const erp = createErpCatalogWriter({
    url: 'https://erp.example',
    key: 'service-key',
    catalog,
    fetcher: async (urlStr: string, opts?: any) => {
      if (urlStr.includes('system_kv?select=key,updated_at&')) {
        return Response.json([
          { key: 'nzm_jkr_games_tree', updated_at: updatedAt },
          { key: 'games_tree', updated_at: updatedAt },
        ]);
      }
      if (urlStr.includes('system_kv?select=key,value,updated_at&')) {
        valueReadCalls++;
        return Response.json([
          { key: 'nzm_jkr_games_tree', value: structuredClone(storedPrimary), updated_at: updatedAt },
          { key: 'games_tree', value: structuredClone(storedMirror), updated_at: updatedAt },
        ]);
      }
      if (opts?.method === 'PATCH' && urlStr.includes('key=eq.nzm_jkr_games_tree')) {
        patchCalls++;
        if (simulateExternalConflictOnce) {
          simulateExternalConflictOnce = false;
          // Simulate external background write modifying an untouched game (g_3) while our commit was in flight!
          storedPrimary[2].name = 'Valorant Concurrent';
          storedMirror[2].name = 'Valorant Concurrent';
          updatedAt = '2026-12-17T00:00:05.000+00:00';
          return Response.json([]); // 0 rows updated -> CAS conflict!
        }
        assert.ok(urlStr.includes(encodeURIComponent(updatedAt)));
        const body = JSON.parse(opts.body);
        storedPrimary = body.value;
        updatedAt = body.updated_at;
        return Response.json([{ key: 'nzm_jkr_games_tree', updated_at: updatedAt }]);
      }
      if (opts?.method === 'POST' && urlStr.includes('system_kv?on_conflict=key')) {
        const rows = JSON.parse(opts.body);
        for (const r of rows) {
          if (r.key === 'games_tree') storedMirror = r.value;
        }
        return Response.json(rows);
      }
      return Response.json({ ok: true });
    },
  });

  let actorRole = 'admin';
  const app = createApp({
    store,
    catalog,
    worker,
    erp,
    supabaseUrl: 'https://erp.example',
    supabaseKey: 'public-key',
    fetcher: async () => Response.json({ id: 'u1', role: actorRole, isActive: true }),
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as any).port}`;

  try {
    // 1. Unauthenticated -> 401
    const unauth = await fetch(`${base}/api/catalog/commit`, { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);

    // 2. Non-admin -> 403
    actorRole = 'employee';
    const nonAdmin = await fetch(`${base}/api/catalog/commit`, {
      method: 'POST',
      headers: { Authorization: 'Bearer emp-jwt', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(nonAdmin.status, 403);
    actorRole = 'admin';

    // 3. First commit hits external CAS conflict once, retries with fresh read, preserves concurrent g_3 edit!
    const sorted = sortCatalogProductsByPrice(tree0, { level: 'group', gameId: 'g_1', sectionId: 's_main', groupId: 'grp_a' }, 'asc');
    const diff1 = computeCatalogGameDiff(tree0, sorted);
    const res1 = await fetch(`${base}/api/catalog/commit`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ treeKey: 'nzm_jkr_games_tree', ...diff1 }),
    });
    assert.equal(res1.status, 200);
    const body1 = await res1.json();
    assert.equal(body1.ok, true);
    assert.equal(body1.unchanged, false);
    assert.equal(patchCalls, 2); // 1 conflicted + 1 succeeded
    assert.equal(valueReadCalls, 2); // read before conflict + fresh re-read after conflict
    assert.equal(storedPrimary.find((g: any) => g.id === 'g_3')!.name, 'Valorant Concurrent');
    assert.deepEqual(storedPrimary[0].products.filter((p: any) => p.groupId === 'grp_a').map((p: any) => p.id), ['p_a2', 'p_a3', 'p_a1']);

    // 4. Second commit hits warm server treeCache (NO additional full `value` read!)
    const reordered = reorderGamesInTree(storedPrimary, 'g_2', 'g_1', 'before');
    const diff2 = computeCatalogGameDiff(storedPrimary, reordered);
    const res2 = await fetch(`${base}/api/catalog/commit`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-jwt', 'Content-Type': 'application/json' },
      body: JSON.stringify({ treeKey: 'nzm_jkr_games_tree', ...diff2 }),
    });
    assert.equal(res2.status, 200);
    assert.equal(valueReadCalls, 2, 'second commit MUST reuse server treeCache without re-downloading full tree');
    assert.deepEqual(storedPrimary.map((g: any) => g.id), ['g_2', 'g_1', 'g_3']);
    assert.deepEqual(storedMirror.map((g: any) => g.id), ['g_2', 'g_1', 'g_3']);
  } finally {
    await new Promise<void>(resolve => app.close(() => resolve()));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
