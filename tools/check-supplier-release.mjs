import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { readSource, validateSource } from "../server/connectors.mjs";

const baselineDir = process.argv[2];
const rowCount = Number(process.argv[3] ?? 180_000);
if (!baselineDir || !Number.isInteger(rowCount) || rowCount < 1) {
  console.error("Usage: node --expose-gc tools/check-supplier-release.mjs <baseline-checkout> [row-count]");
  process.exit(2);
}
const baseline = await import(pathToFileURL(resolve(baselineDir, "server/connectors.mjs")));

function sampleForComparison() {
  return {
    success: true,
    games: [
      { id: "g1", name: "Example Game", image: "/cover.png", price: 1000,
        packages: [{ id: "p1", title: "60 units", price: 100 }, { id: "p2", title: "600 units", price: 900 }] },
      { id: "g2", name: "Second Game", price: 500, packages: [{ id: "p3", title: "200 units", price: 500 }] },
    ],
  };
}

const endpoint = "https://fixture.example/catalog";
const config = validateSource({ endpoint, authType: "none" });
async function summarize(reader) {
  const result = await reader(config, "", undefined, { jsonReader: async () => sampleForComparison() });
  const games = new Map();
  for (const product of result.products) {
    const key = product.game || product.name;
    const existing = games.get(key) || false;
    games.set(key, existing || Boolean(product.gameImage));
  }
  return {
    games: games.size,
    missingGameCovers: [...games.values()].filter(value => !value).length,
    offers: result.products.map(product => ({
      game: product.game || product.name, name: product.name, cost: product.price,
    })),
  };
}
const oldSummary = await summarize(baseline.readSource);
const newSummary = await summarize(readSource);
assert.equal(newSummary.games, 2);
assert.equal(newSummary.missingGameCovers, 1);
assert.deepEqual(newSummary.offers.map(offer => offer.cost), [100, 900, 500]);
const offerKey = offer => JSON.stringify([offer.game, offer.name]);
const previousOffers = new Map(oldSummary.offers.map(offer => [offerKey(offer), offer.cost]));
const priceDeltas = newSummary.offers.filter(offer => previousOffers.has(offerKey(offer)))
  .map(offer => offer.cost - previousOffers.get(offerKey(offer)));

const pageSize = 500;
const bulkConfig = validateSource({
  endpoint, authType: "none",
  pagination: { mode: "offset", pageSize, delayMs: 0 },
});
let requests = 0;
global.gc?.();
const initialRss = process.memoryUsage.rss();
let sampledPeak = initialRss;
let maximumPayload = 0;
const started = performance.now();
const result = await readSource(bulkConfig, "", undefined, {
  wait: async () => {},
  jsonReader: async page => {
    requests++;
    sampledPeak = Math.max(sampledPeak, process.memoryUsage.rss());
    const offset = Number(new URL(page.endpoint).searchParams.get("offset"));
    const items = Array.from({ length: Math.min(pageSize, Math.max(0, rowCount - offset)) }, (_, index) => {
      const id = offset + index;
      return { id, name: `Package ${id}`, price: 1 + id % 100, game: `Game ${id % 1000}` };
    });
    const json = JSON.stringify({ items, total: rowCount });
    maximumPayload = Math.max(maximumPayload, Buffer.byteLength(json));
    return JSON.parse(json);
  },
});
sampledPeak = Math.max(sampledPeak, process.memoryUsage.rss());
assert.equal(result.products.length, rowCount);
assert.equal(result.skippedCount, 0);
assert.equal(requests, Math.ceil(rowCount / pageSize));
assert.equal(result.products.at(-1).externalId, String(rowCount - 1));
console.log(JSON.stringify({
  comparison: { baseline: oldSummary, candidate: newSummary, matchedOffers: priceDeltas.length, priceDeltas },
  syntheticCatalog: {
    rows: rowCount, pageSize, requests, maximumPayload,
    elapsedMs: Math.round(performance.now() - started),
    initialRssMiB: Math.round(initialRss / (1024 ** 2)),
    sampledPeakRssMiB: Math.round(sampledPeak / (1024 ** 2)),
  },
}, null, 2));
