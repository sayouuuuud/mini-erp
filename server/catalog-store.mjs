import { createHash } from "node:crypto";

function text(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase("en")
    .replace(/\s+/g, " ");
}
export function productIdentity(sourceId, product, manualKey) {
  if (manualKey) return `manual:${manualKey.normalize("NFKC").trim()}`;
  // Full structured identity is required before automatically combining suppliers.
  const dimensions = ["game", "variant", "region", "serviceType"].map((key) =>
    text(product[key]),
  );
  if (dimensions.every(Boolean))
    return (
      "auto:" +
      createHash("sha256").update(JSON.stringify(dimensions)).digest("hex")
    );
  return "offer:" + JSON.stringify([sourceId, product.externalId]);
}

export function createCatalogStore(store) {
  const db = store.database;
  db.exec(`CREATE TABLE IF NOT EXISTS supplier_offers (source_id TEXT NOT NULL, external_id TEXT NOT NULL, data TEXT NOT NULL, fetched_at INTEGER NOT NULL, PRIMARY KEY(source_id,external_id));
    CREATE TABLE IF NOT EXISTS supplier_sync (source_id TEXT PRIMARY KEY, attempted_at INTEGER, succeeded_at INTEGER, error TEXT, retry_at INTEGER);
    CREATE TABLE IF NOT EXISTS supplier_links (source_id TEXT NOT NULL, external_id TEXT NOT NULL, match_key TEXT NOT NULL, PRIMARY KEY(source_id,external_id));
    CREATE TABLE IF NOT EXISTS supplier_placements (source_id TEXT NOT NULL, external_id TEXT NOT NULL, game_id TEXT NOT NULL, game_name TEXT NOT NULL, section_id TEXT NOT NULL, section_name TEXT NOT NULL, PRIMARY KEY(source_id,external_id));`);
  if (
    !db
      .prepare("PRAGMA table_info(supplier_sync)")
      .all()
      .some((column) => column.name === "revision")
  )
    db.exec("ALTER TABLE supplier_sync ADD COLUMN revision TEXT");
  return {
    status() {
      return db.prepare("SELECT * FROM supplier_sync").all();
    },
    offerCounts() {
      return new Map(
        db
          .prepare(
            "SELECT source_id, COUNT(*) AS count FROM supplier_offers GROUP BY source_id",
          )
          .all()
          .map((row) => [row.source_id, Number(row.count || 0)]),
      );
    },
    removeSource(sourceId) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM supplier_offers WHERE source_id=?").run(
          sourceId,
        );
        db.prepare("DELETE FROM supplier_sync WHERE source_id=?").run(sourceId);
        db.prepare("DELETE FROM supplier_links WHERE source_id=?").run(
          sourceId,
        );
        db.prepare("DELETE FROM supplier_placements WHERE source_id=?").run(
          sourceId,
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    importOffers(source, offers, placement, now = Date.now()) {
      const current = store.get(source.id);
      if (!current || current.revision !== source.revision) return false;
      db.exec("BEGIN IMMEDIATE");
      try {
        // Align existing offers on the exact same endpoint with the new revision
        // produced by expanding selectedIds during interactive import.
        const existingRows = db
          .prepare(
            "SELECT external_id, data FROM supplier_offers WHERE source_id=?",
          )
          .all(source.id);
        const updateExisting = db.prepare(
          "UPDATE supplier_offers SET data=? WHERE source_id=? AND external_id=?",
        );
        for (const row of existingRows) {
          const parsed = JSON.parse(row.data);
          if (!parsed._endpoint || parsed._endpoint === source.endpoint) {
            parsed._revision = source.revision;
            updateExisting.run(
              JSON.stringify(parsed),
              source.id,
              row.external_id,
            );
          }
        }
        const upsertOffer = db.prepare(
          "INSERT INTO supplier_offers VALUES (?,?,?,?) ON CONFLICT(source_id,external_id) DO UPDATE SET data=excluded.data, fetched_at=excluded.fetched_at",
        );
        const upsertPlacement = db.prepare(
          "INSERT INTO supplier_placements VALUES (?,?,?,?,?,?) ON CONFLICT(source_id,external_id) DO UPDATE SET game_id=excluded.game_id, game_name=excluded.game_name, section_id=excluded.section_id, section_name=excluded.section_name",
        );
        for (const product of offers) {
          upsertOffer.run(
            source.id,
            product.externalId,
            JSON.stringify({
              ...product,
              _endpoint: source.endpoint,
              _revision: source.revision,
            }),
            Number.isFinite(Date.parse(product.fetchedAt))
              ? Math.min(now, Date.parse(product.fetchedAt))
              : now,
          );
          if (placement?.gameId && placement?.sectionId) {
            upsertPlacement.run(
              source.id,
              product.externalId,
              placement.gameId,
              placement.gameName || "منتجات المنصات",
              placement.sectionId,
              placement.sectionName || "منتجات الموردين",
            );
          }
        }
        db.prepare(
          "INSERT INTO supplier_sync VALUES (?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET attempted_at=excluded.attempted_at,succeeded_at=excluded.succeeded_at,error=NULL,retry_at=NULL,revision=excluded.revision",
        ).run(source.id, now, now, null, null, source.revision);
        db.exec("COMMIT");
        return true;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    success(source, products, now = Date.now()) {
      const current = store.get(source.id);
      if (!current || current.revision !== source.revision) return false;
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM supplier_offers WHERE source_id=?").run(
          source.id,
        );
        const insert = db.prepare(
          "INSERT INTO supplier_offers VALUES (?,?,?,?)",
        );
        for (const product of products)
          insert.run(
            source.id,
            product.externalId,
            JSON.stringify({
              ...product,
              _endpoint: source.endpoint,
              _revision: source.revision,
            }),
            Number.isFinite(Date.parse(product.fetchedAt))
              ? Math.min(now, Date.parse(product.fetchedAt))
              : now,
          );
        db.prepare(
          "INSERT INTO supplier_sync VALUES (?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET attempted_at=excluded.attempted_at,succeeded_at=excluded.succeeded_at,error=NULL,retry_at=NULL,revision=excluded.revision",
        ).run(source.id, now, now, null, null, source.revision);
        db.exec("COMMIT");
        return true;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    failure(source, error, now = Date.now(), retryAfterSeconds = 0) {
      if (store.get(source.id)?.revision !== source.revision) return;
      db.prepare(
        "INSERT INTO supplier_sync VALUES (?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET attempted_at=excluded.attempted_at,error=excluded.error,retry_at=excluded.retry_at,revision=excluded.revision",
      ).run(
        source.id,
        now,
        null,
        error,
        now + Math.max(source.intervalSeconds, retryAfterSeconds) * 1000,
        source.revision,
      );
    },
    link(sourceId, externalId, matchKey) {
      if (typeof matchKey !== "string" || matchKey.length > 150)
        throw new Error("الرمز الموحد بحد أقصى 150 حرفًا.");
      if (
        !db
          .prepare(
            "SELECT 1 FROM supplier_offers WHERE source_id=? AND external_id=?",
          )
          .get(sourceId, externalId)
      )
        throw new Error("عرض المورد غير موجود.");
      if (matchKey.trim())
        db.prepare(
          "INSERT INTO supplier_links VALUES (?,?,?) ON CONFLICT(source_id,external_id) DO UPDATE SET match_key=excluded.match_key",
        ).run(sourceId, externalId, matchKey.trim());
      else
        db.prepare(
          "DELETE FROM supplier_links WHERE source_id=? AND external_id=?",
        ).run(sourceId, externalId);
    },
    catalog(rateUSD_EGP, now = Date.now()) {
      const sources = new Map(
        store.list().map((source) => [source.id, source]),
      );
      const statuses = new Map(
        this.status().map((state) => [state.source_id, state]),
      );
      const groups = new Map();
      const rows = db
        .prepare(
          "SELECT o.*,l.match_key,p.game_id AS placement_game_id,p.game_name AS placement_game_name,p.section_id AS placement_section_id,p.section_name AS placement_section_name FROM supplier_offers o LEFT JOIN supplier_links l ON l.source_id=o.source_id AND l.external_id=o.external_id LEFT JOIN supplier_placements p ON p.source_id=o.source_id AND p.external_id=o.external_id ORDER BY o.source_id,o.external_id",
        )
        .all();
      for (const row of rows) {
        const source = sources.get(row.source_id);
        if (!source) continue;
        const product = JSON.parse(row.data);
        if (
          source.selectedIds !== null &&
          source.selectedIds !== undefined &&
          !source.selectedIds.includes(product.externalId) &&
          !source.selectedIds.includes(product.parentExternalId)
        )
          continue;
        const key = productIdentity(source.id, product, row.match_key);
        const state = statuses.get(source.id);
        const fresh =
          now - row.fetched_at <=
          Math.max(120, source.intervalSeconds * 2) * 1000;
        const usdPrice =
          product.currency === "USD"
            ? product.price
            : product.currency === "EGP" && rateUSD_EGP > 0
              ? product.price / rateUSD_EGP
              : null;
        const endpointMatches =
          !product._endpoint || product._endpoint === source.endpoint;
        const revisionMatches =
          !product._revision || product._revision === source.revision;
        const sameEndpoint = endpointMatches && revisionMatches;
        const eligible =
          sameEndpoint &&
          source.syncEnabled &&
          !state?.error &&
          fresh &&
          product.available !== false &&
          (product.stock === undefined || product.stock > 0) &&
          usdPrice !== null;
        const { _endpoint, _revision, ...publicProduct } = product;
        const offer = {
          ...publicProduct,
          sourceId: source.id,
          sourceName: source.name,
          matchKey: row.match_key || "",
          fetchedAt: new Date(row.fetched_at).toISOString(),
          eligible,
          usdPrice,
          reason: eligible
            ? ""
            : !endpointMatches
              ? "بانتظار تحديث رابط المصدر"
              : !revisionMatches
                ? "بانتظار إعادة تحديث المصدر بعد تعديل الإعدادات"
                : !source.syncEnabled
                ? "المصدر متوقف"
                : state?.error
                  ? "فشل تحديث المصدر"
                  : !fresh
                    ? "سعر قديم"
                    : usdPrice === null
                      ? "عملة تحتاج سعر صرف"
                      : "غير متاح",
        };
        if (!groups.has(key))
          groups.set(key, {
            id: createHash("sha256").update(key).digest("hex"),
            name: product.name,
            game: product.game,
            variant: product.variant,
            region: product.region,
            serviceType: product.serviceType,
            needsReview: key.startsWith("offer:"),
            offers: [],
            best: null,
          });
        const group = groups.get(key);
        if (row.placement_game_id && row.placement_section_id && !group.placement) {
          group.placement = {
            gameId: row.placement_game_id,
            gameName: row.placement_game_name,
            sectionId: row.placement_section_id,
            sectionName: row.placement_section_name,
          };
        }
        group.offers.push(offer);
        if (eligible && (!group.best || offer.usdPrice < group.best.usdPrice)) {
          group.best = offer;
          if (row.placement_game_id && row.placement_section_id) {
            group.placement = {
              gameId: row.placement_game_id,
              gameName: row.placement_game_name,
              sectionId: row.placement_section_id,
              sectionName: row.placement_section_name,
            };
          }
        }
      }
      return [...groups.values()];
    },
  };
}
