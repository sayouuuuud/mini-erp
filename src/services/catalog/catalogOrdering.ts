import type { GameGroup, GameProduct, GameTreeItem } from '../../types/topup.types';
import { collectDescendantSectionIds } from './bulkCatalogPricing';

export type SortProductsScope =
  | { level: 'game'; gameId: string }
  | { level: 'section'; gameId: string; sectionId: string }
  | { level: 'group'; gameId: string; sectionId: string; groupId: string };

export interface CatalogGameDiff {
  mode: 'diff' | 'full';
  gameOrder: string[];
  upsertedGames: GameTreeItem[];
  deletedGameIds: string[];
  unchanged: boolean;
  fullTree?: GameTreeItem[];
}

export function getProductSortPrice(prod: GameProduct): number {
  const isManual = prod.autoPricingEnabled === false || Boolean(prod.useCustomPricing);
  const primary = isManual
    ? (prod.customSellingPriceEGP || prod.calculatedPriceEGP || 0)
    : (prod.calculatedPriceEGP || prod.customSellingPriceEGP || 0);
  if (primary > 0) return primary;
  return prod.costUSD && prod.costUSD > 0 ? prod.costUSD : 0;
}

function isProductInSortScope(
  prod: GameProduct,
  scope: SortProductsScope,
  sectionIds: Set<string> | null
): boolean {
  if (scope.level === 'game') return true;
  if (scope.level === 'section') {
    return sectionIds ? sectionIds.has(prod.sectionId) : prod.sectionId === scope.sectionId;
  }
  return prod.sectionId === scope.sectionId && prod.groupId === scope.groupId;
}

export function sortCatalogProductsByPrice(
  tree: GameTreeItem[],
  scope: SortProductsScope,
  direction: 'asc' | 'desc'
): GameTreeItem[] {
  const nextTree = structuredClone(tree);
  const game = nextTree.find(g => g.id === scope.gameId);
  if (!game || !Array.isArray(game.products) || game.products.length === 0) {
    return nextTree;
  }

  const sectionIds =
    scope.level === 'section'
      ? collectDescendantSectionIds(game.sections || [], scope.sectionId)
      : null;

  // Group targeted products by (sectionId, groupId || '') so products never leave their container.
  const buckets = new Map<string, GameProduct[]>();
  for (const prod of game.products) {
    if (!isProductInSortScope(prod, scope, sectionIds)) continue;
    const key = `${prod.sectionId}::${prod.groupId || ''}`;
    const list = buckets.get(key) || [];
    list.push(prod);
    buckets.set(key, list);
  }

  for (const [key, list] of buckets) {
    list.sort((a, b) => {
      const pa = getProductSortPrice(a);
      const pb = getProductSortPrice(b);
      if (pa !== pb) return direction === 'asc' ? pa - pb : pb - pa;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ar');
    });
    buckets.set(key, list);
  }

  const bucketCursors = new Map<string, number>();
  game.products = game.products.map(prod => {
    if (!isProductInSortScope(prod, scope, sectionIds)) return prod;
    const key = `${prod.sectionId}::${prod.groupId || ''}`;
    const idx = bucketCursors.get(key) || 0;
    bucketCursors.set(key, idx + 1);
    return buckets.get(key)![idx];
  });

  game.products.forEach((prod, idx) => {
    prod.orderIndex = idx;
  });

  return nextTree;
}

export function reorderGamesInTree(
  tree: GameTreeItem[],
  draggedGameId: string,
  targetGameId: string,
  position: 'before' | 'after' = 'before'
): GameTreeItem[] {
  const nextTree = structuredClone(tree);
  if (!draggedGameId || !targetGameId || draggedGameId === targetGameId) return nextTree;
  const fromIdx = nextTree.findIndex(g => g.id === draggedGameId);
  const targetOrigIdx = nextTree.findIndex(g => g.id === targetGameId);
  if (fromIdx === -1 || targetOrigIdx === -1) return nextTree;

  const [moved] = nextTree.splice(fromIdx, 1);
  const newTargetIdx = nextTree.findIndex(g => g.id === targetGameId);
  const insertAt = position === 'after' ? newTargetIdx + 1 : newTargetIdx;
  nextTree.splice(insertAt, 0, moved);

  nextTree.forEach((g, idx) => {
    g.orderIndex = idx;
  });
  return nextTree;
}

export function reorderSectionsInGame(
  tree: GameTreeItem[],
  gameId: string,
  draggedSectionId: string,
  targetSectionId: string,
  position: 'before' | 'after' = 'before'
): GameTreeItem[] {
  const nextTree = structuredClone(tree);
  if (!draggedSectionId || !targetSectionId || draggedSectionId === targetSectionId) return nextTree;
  const game = nextTree.find(g => g.id === gameId);
  if (!game || !Array.isArray(game.sections)) return nextTree;

  const fromIdx = game.sections.findIndex(s => s.id === draggedSectionId);
  const targetOrigIdx = game.sections.findIndex(s => s.id === targetSectionId);
  if (fromIdx === -1 || targetOrigIdx === -1) return nextTree;

  const [moved] = game.sections.splice(fromIdx, 1);
  const newTargetIdx = game.sections.findIndex(s => s.id === targetSectionId);
  const insertAt = position === 'after' ? newTargetIdx + 1 : newTargetIdx;
  game.sections.splice(insertAt, 0, moved);

  game.sections.forEach((s, idx) => {
    s.order = idx;
  });
  return nextTree;
}

export function reorderGroupsInSection(
  tree: GameTreeItem[],
  gameId: string,
  sectionId: string,
  draggedGroupId: string,
  targetGroupId: string,
  position: 'before' | 'after' = 'before'
): GameTreeItem[] {
  const nextTree = structuredClone(tree);
  if (!draggedGroupId || !targetGroupId || draggedGroupId === targetGroupId) return nextTree;
  const game = nextTree.find(g => g.id === gameId);
  if (!game || !Array.isArray(game.groups)) return nextTree;

  const sectionGroups = game.groups.filter(gr => gr.sectionId === sectionId);
  const fromSecIdx = sectionGroups.findIndex(gr => gr.id === draggedGroupId);
  const targetOrigSecIdx = sectionGroups.findIndex(gr => gr.id === targetGroupId);
  if (fromSecIdx === -1 || targetOrigSecIdx === -1) return nextTree;

  const [movedGroup] = sectionGroups.splice(fromSecIdx, 1);
  const newTargetSecIdx = sectionGroups.findIndex(gr => gr.id === targetGroupId);
  const insertAt = position === 'after' ? newTargetSecIdx + 1 : newTargetSecIdx;
  sectionGroups.splice(insertAt, 0, movedGroup);

  let secCursor = 0;
  game.groups = game.groups.map((grp: GameGroup) => {
    if (grp.sectionId !== sectionId) return grp;
    return sectionGroups[secCursor++];
  });

  game.groups.forEach((grp, idx) => {
    grp.order = idx;
    grp.orderIndex = idx;
  });
  return nextTree;
}

export interface ReorderOrMoveProductParams {
  sourceGameId: string;
  productId: string;
  targetGameId: string;
  targetSectionId: string;
  targetGroupId?: string;
  targetProductId?: string;
  position?: 'before' | 'after';
}

export function reorderOrMoveProductInTree(
  tree: GameTreeItem[],
  params: ReorderOrMoveProductParams
): { nextTree: GameTreeItem[]; moved: boolean; sameContainer: boolean; product?: GameProduct } {
  const nextTree = structuredClone(tree);
  const sourceGame = nextTree.find(g => g.id === params.sourceGameId);
  const targetGame = nextTree.find(g => g.id === params.targetGameId);
  if (!sourceGame || !targetGame || !Array.isArray(sourceGame.products)) {
    return { nextTree, moved: false, sameContainer: false };
  }

  const prodIdx = sourceGame.products.findIndex(p => p.id === params.productId);
  if (prodIdx === -1) {
    return { nextTree, moved: false, sameContainer: false };
  }

  const targetSection = (targetGame.sections || []).find(s => s.id === params.targetSectionId);
  if (!targetSection) {
    return { nextTree, moved: false, sameContainer: false };
  }

  const targetGroup = params.targetGroupId
    ? (targetGame.groups || []).find(gr => gr.id === params.targetGroupId)
    : undefined;
  if (params.targetGroupId && !targetGroup) {
    return { nextTree, moved: false, sameContainer: false };
  }

  const origProd = sourceGame.products[prodIdx];
  const sameContainer =
    origProd.gameId === params.targetGameId &&
    origProd.sectionId === params.targetSectionId &&
    (origProd.groupId || '') === (params.targetGroupId || '');

  if (sameContainer && params.targetProductId === params.productId) {
    return { nextTree, moved: false, sameContainer: true };
  }
  if (sameContainer && !params.targetProductId) {
    return { nextTree, moved: false, sameContainer: true };
  }

  const [removed] = sourceGame.products.splice(prodIdx, 1);
  const updatedProd: GameProduct = {
    ...removed,
    gameId: targetGame.id,
    gameName: targetGame.name,
    sectionId: targetSection.id,
    sectionName: targetSection.name,
    sectionPath: targetSection.parentId
      ? `${(targetGame.sections || []).find(s => s.id === targetSection.parentId)?.name || ''} > ${targetSection.name}`
      : targetSection.name,
    groupId: params.targetGroupId || undefined,
    groupName: targetGroup?.name || undefined,
    ...(sameContainer ? {} : { updatedAt: new Date().toISOString() }),
  };

  if (!Array.isArray(targetGame.products)) targetGame.products = [];

  if (params.targetProductId) {
    const targetIdx = targetGame.products.findIndex(p => p.id === params.targetProductId);
    if (targetIdx !== -1) {
      const insertAt = params.position === 'after' ? targetIdx + 1 : targetIdx;
      targetGame.products.splice(insertAt, 0, updatedProd);
    } else {
      targetGame.products.push(updatedProd);
    }
  } else {
    targetGame.products.push(updatedProd);
  }

  sourceGame.products.forEach((p, idx) => {
    p.orderIndex = idx;
  });
  if (targetGame !== sourceGame) {
    targetGame.products.forEach((p, idx) => {
      p.orderIndex = idx;
    });
  }

  return {
    nextTree,
    moved: true,
    sameContainer,
    product: updatedProd,
  };
}

function stripGameOrderIndex(game: GameTreeItem): string {
  const { orderIndex: _ignored, ...rest } = game;
  return JSON.stringify(rest);
}

export function computeCatalogGameDiff(
  previousTree: GameTreeItem[] | null | undefined,
  nextTree: GameTreeItem[]
): CatalogGameDiff {
  const gameOrder = nextTree.map(g => g.id);
  if (!Array.isArray(previousTree)) {
    return {
      mode: 'full',
      gameOrder,
      upsertedGames: [],
      deletedGameIds: [],
      unchanged: false,
      fullTree: nextTree,
    };
  }

  const prevById = new Map<string, GameTreeItem>();
  for (const g of previousTree) {
    if (g?.id) prevById.set(g.id, g);
  }

  const nextIds = new Set<string>();
  const upsertedGames: GameTreeItem[] = [];
  for (const g of nextTree) {
    if (!g?.id) continue;
    nextIds.add(g.id);
    const prev = prevById.get(g.id);
    if (!prev || stripGameOrderIndex(prev) !== stripGameOrderIndex(g)) {
      upsertedGames.push(g);
    }
  }

  const deletedGameIds: string[] = [];
  for (const g of previousTree) {
    if (g?.id && !nextIds.has(g.id)) {
      deletedGameIds.push(g.id);
    }
  }

  const prevOrder = previousTree.map(g => g.id);
  const sameOrder =
    prevOrder.length === gameOrder.length &&
    prevOrder.every((id, idx) => id === gameOrder[idx]);

  const unchanged =
    upsertedGames.length === 0 && deletedGameIds.length === 0 && sameOrder;

  return {
    mode: 'diff',
    gameOrder,
    upsertedGames,
    deletedGameIds,
    unchanged,
  };
}
