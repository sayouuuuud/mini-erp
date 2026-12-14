import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { get } from "node:https";
import sharp from "sharp";
import { publicAddress } from "./connectors.mjs";
import { supplierImageUrl } from "./catalog-media.mjs";

const COVER_PATH = "/supplier-media/";
const MAX_BYTES = 2 * 1024 * 1024;
const VALID_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);
const VALID_FORMATS = new Set(["png", "jpeg", "webp", "gif", "heif"]);
const FRESH_FOR = 24 * 60 * 60 * 1000;
const RETRY_AFTER = 60 * 60 * 1000;
const digest = data => createHash("sha256").update(data).digest("hex");

async function fetchRaster(uri, signal) {
  const url = new URL(uri);
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(item => !publicAddress(item.address)))
    throw new Error("Unavailable image host");
  const target = addresses[0];
  return new Promise((resolve, reject) => {
    const req = get(url, {
      signal,
      family: target.family,
      autoSelectFamily: false,
      lookup: (_host, _options, done) => done(null, target.address, target.family),
      headers: { Accept: "image/webp,image/png,image/jpeg,image/gif,image/avif" },
    }, response => {
      const type = response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
      if (response.statusCode !== 200 || !VALID_TYPES.has(type) ||
          Number(response.headers["content-length"]) > MAX_BYTES) {
        response.destroy();
        reject(new Error("Unsupported image response"));
        return;
      }
      const chunks = [];
      let length = 0;
      response.on("data", chunk => {
        length += chunk.length;
        if (length <= MAX_BYTES) chunks.push(chunk);
        else {
          response.destroy();
          reject(new Error("Image too large"));
        }
      });
      response.on("end", () => resolve(Buffer.concat(chunks)));
      response.on("error", reject);
    });
    req.on("error", reject);
  });
}

async function thumbnail(input) {
  if (!Buffer.isBuffer(input) || input.length > MAX_BYTES) throw new Error("Image too large");
  const raster = sharp(input, { limitInputPixels: 16_000_000, failOn: "warning" });
  const { format, width, height } = await raster.metadata();
  if (!VALID_FORMATS.has(format) || !width || !height || width > 6000 || height > 6000)
    throw new Error("Unsupported image format or dimensions");
  return raster.rotate().resize(384, 384, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 }).toBuffer();
}

export function createSupplierCovers(database, { fetchImage = fetchRaster, now = Date.now } = {}) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS supplier_cover_images (
      digest TEXT PRIMARY KEY, data BLOB NOT NULL, last_referenced_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS supplier_cover_urls (
      url_digest TEXT PRIMARY KEY, image_digest TEXT, attempted_at INTEGER NOT NULL, valid INTEGER NOT NULL
    );
  `);
  if (!database.prepare("PRAGMA table_info(supplier_cover_images)").all().some(col => col.name === "last_referenced_at")) {
    database.exec("ALTER TABLE supplier_cover_images ADD COLUMN last_referenced_at INTEGER");
  }
  const byUrl = database.prepare("SELECT * FROM supplier_cover_urls WHERE url_digest=?");
  const saveUrl = database.prepare("INSERT OR REPLACE INTO supplier_cover_urls VALUES (?,?,?,?)");
  const saveImage = database.prepare("INSERT INTO supplier_cover_images (digest, data, last_referenced_at) VALUES (?,?,?) ON CONFLICT(digest) DO UPDATE SET last_referenced_at=excluded.last_referenced_at");
  const touchImage = database.prepare("UPDATE supplier_cover_images SET last_referenced_at=? WHERE digest=?");
  const findImage = database.prepare("SELECT data FROM supplier_cover_images WHERE digest=?");
  const active = new Map();

  async function resolve(url, signal) {
    const safe = supplierImageUrl(url);
    if (!safe) return undefined;
    const urlDigest = digest(safe);
    const existing = byUrl.get(urlDigest);
    const currentTime = now();
    const existingPath = existing?.image_digest && COVER_PATH + existing.image_digest + ".webp";
    if (existing && currentTime - existing.attempted_at < (existing.valid ? FRESH_FOR : RETRY_AFTER)) {
      if (existing.image_digest) touchImage.run(currentTime, existing.image_digest);
      return existingPath || undefined;
    }
    if (!active.has(urlDigest)) {
      active.set(urlDigest, (async () => {
        try {
          const imageSignal = AbortSignal.any([signal, AbortSignal.timeout(4500)]);
          const bytes = await thumbnail(await fetchImage(safe, imageSignal));
          imageSignal.throwIfAborted();
          const hash = digest(bytes);
          const stamp = now();
          saveImage.run(hash, bytes, stamp);
          saveUrl.run(urlDigest, hash, stamp, 1);
          return COVER_PATH + hash + ".webp";
        } catch {
          if (!signal.aborted) {
            const stamp = now();
            saveUrl.run(urlDigest, existing?.image_digest ?? null, stamp, 0);
            if (existing?.image_digest) touchImage.run(stamp, existing.image_digest);
          }
          return existingPath || undefined;
        } finally {
          active.delete(urlDigest);
        }
      })());
    }
    return active.get(urlDigest);
  }

  return {
    get(hash) {
      return /^[a-f0-9]{64}$/.test(hash) ? findImage.get(hash)?.data : undefined;
    },
    pruneUnused(referencedHashes, gracePeriodMs = 7 * 24 * 60 * 60 * 1000) {
      const keep = new Set([...(referencedHashes || [])].filter(h => /^[a-f0-9]{64}$/.test(h)));
      const currentTime = now();
      const rows = database.prepare("SELECT digest, last_referenced_at FROM supplier_cover_images").all();
      let deleted = 0;
      for (const row of rows) {
        if (keep.has(row.digest)) {
          touchImage.run(currentTime, row.digest);
          continue;
        }
        if (row.last_referenced_at == null) {
          touchImage.run(currentTime, row.digest);
          continue;
        }
        if (currentTime - row.last_referenced_at >= gracePeriodMs) {
          database.prepare("DELETE FROM supplier_cover_images WHERE digest=?").run(row.digest);
          database.prepare("DELETE FROM supplier_cover_urls WHERE image_digest=?").run(row.digest);
          deleted++;
        }
      }
      return deleted;
    },
    async prepare(products, signal) {
      const budget = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
      const urls = [...new Set(products.flatMap(product => [product.gameImage, product.sectionImage]).filter(Boolean))];
      const saved = new Map();
      let index = 0;
      await Promise.all(Array.from({ length: Math.min(urls.length, 8) }, async () => {
        while (!budget.aborted && index < urls.length) {
          const url = urls[index++];
          const local = await resolve(url, budget);
          if (local) saved.set(url, local);
        }
      }));
      return products.map(({ gameImage, sectionImage, ...product }) => ({
        ...product,
        ...(saved.has(gameImage)
          ? { cachedGameImage: saved.get(gameImage) }
          : { gameImage: supplierImageUrl(gameImage) }),
        ...(saved.has(sectionImage)
          ? { cachedSectionImage: saved.get(sectionImage),
              ...(product.image === sectionImage && { image: saved.get(sectionImage) }) }
          : { sectionImage: supplierImageUrl(sectionImage) }),
      }));
    },
  };
}
