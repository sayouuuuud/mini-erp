import { matchDimensions, normalizedText } from "./product-matching.mjs";
import { createHash } from "node:crypto";

function text(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase("en")
    .replace(/\s+/g, " ");
}
function legacyIdentity(sourceId, product, manualKey) {
  if (manualKey) return `manual:${manualKey.normalize("NFKC").trim()}`;
  // Full structured identity is required before automatically combining suppliers.
  const dimensions = ["game", "variant", "region", "serviceType"].map((key) =>
    text(product[key]),
  );
  const extra = ["platform", "deliveryType", "duration", "plan"].map(key => text(product[key]));
  if (extra.some(Boolean)) {
    if (!extra.every(Boolean)) return "offer:" + JSON.stringify([sourceId, product.identityExternalId || product.externalId]);
    dimensions.push(...extra);
  }
  if (dimensions.every(Boolean))
    return (
      "auto:" +
      createHash("sha256").update(JSON.stringify(dimensions)).digest("hex")
    );
  return "offer:" + JSON.stringify([sourceId, product.identityExternalId || product.externalId]);
}

export function productIdentity(sourceId, product, manualKey) {
  if (manualKey) return legacyIdentity(sourceId, product, manualKey);
  const dimensions = matchDimensions(product);
  const extra = ["platform", "deliveryType", "duration", "plan"].map(key => text(product[key]));
  if (extra.some(Boolean)) {
    if (!extra.every(Boolean)) return "offer:" + JSON.stringify([sourceId, product.identityExternalId || product.externalId]);
    dimensions.push(...extra);
  }
  if (!dimensions.every(Boolean)) return "offer:" + JSON.stringify([sourceId, product.identityExternalId || product.externalId]);
  return "auto:" + createHash("sha256").update(JSON.stringify(dimensions)).digest("hex");
}

export function matchesSelectedId(selectedIds, product) {
  if (selectedIds === null || selectedIds === undefined) return true;
  return (
    selectedIds.includes(product.externalId) ||
    (!!product.legacyExternalId && selectedIds.includes(product.legacyExternalId)) ||
    (!!product.parentExternalId &&
      selectedIds.includes(product.parentExternalId)) ||
    (typeof product.parentExternalId === "string" && product.parentExternalId.startsWith("catalog:game:") &&
      selectedIds.includes(product.legacyParentExternalId)) ||
    (!!product.game && selectedIds.includes(`game:${normalizedText(product.game)}`)) ||
    (!!product.serviceType && selectedIds.includes(`${product.serviceType}:*`))
  );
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
  db.exec("CREATE TABLE IF NOT EXISTS supplier_winners (group_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, external_id TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS supplier_group_ids (identity TEXT PRIMARY KEY, stable_id TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS supplier_game_aliases (alias TEXT PRIMARY KEY, canonical TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS supplier_sync_runs (source_id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS supplier_discovery_logs (id INTEGER PRIMARY KEY, source_id TEXT NOT NULL, data TEXT NOT NULL)");
  db.exec("CREATE INDEX IF NOT EXISTS supplier_discovery_logs_source ON supplier_discovery_logs(source_id, id)");
  return {
    addDiscoveryLog(sourceId, entry) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO supplier_discovery_logs (source_id,data) VALUES (?,?)")
          .run(sourceId, JSON.stringify(entry));
        db.prepare("DELETE FROM supplier_discovery_logs WHERE source_id=? AND id NOT IN " +
          "(SELECT id FROM supplier_discovery_logs WHERE source_id=? ORDER BY id DESC LIMIT 50)").run(sourceId, sourceId);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    discoveryLogs(sourceId) {
      return db.prepare("SELECT data FROM supplier_discovery_logs WHERE source_id=? ORDER BY id DESC LIMIT 50")
        .all(sourceId).map(row => JSON.parse(row.data));
    },
    recordRun(source, metrics) {
      if (store.get(source.id)?.revision !== source.revision) return;
      db.prepare("INSERT OR REPLACE INTO supplier_sync_runs VALUES (?, ?)").run(source.id, JSON.stringify(metrics));
    },
    syncRuns() {
      return new Map(db.prepare("SELECT * FROM supplier_sync_runs").all()
        .map(row => [row.source_id, JSON.parse(row.data)]));
    },
    aliases() { return db.prepare("SELECT alias,canonical FROM supplier_game_aliases ORDER BY alias").all(); },
    saveAlias(alias, canonical) {
      if (typeof alias !== "string" || typeof canonical !== "string" || alias.length > 120 || canonical.length > 120 ||
          !alias.trim() || !canonical.trim()) throw new Error("أدخل اسم اللعبة والاسم الموحد، بحد أقصى 120 حرفًا.");
      alias = normalizedText(alias);
      canonical = normalizedText(canonical);
      const rows = this.aliases();
      if (alias === canonical || rows.some(item => item.alias === canonical || item.canonical === alias))
        throw new Error("المرادف يكوّن علاقة دائرية أو متسلسلة. استخدم الاسم الأساسي مباشرة.");
      db.prepare("INSERT OR REPLACE INTO supplier_game_aliases VALUES (?,?)").run(alias, canonical);
    },
    removeAlias(alias) {
      if (typeof alias !== "string") throw new Error("اسم المرادف غير صالح.");
      db.prepare("DELETE FROM supplier_game_aliases WHERE alias=?").run(normalizedText(alias));
    },
    status() {
      return db.prepare("SELECT * FROM supplier_sync").all();
    },
    getOffer(sourceId, externalId) {
      const row = db.prepare("SELECT data FROM supplier_offers WHERE source_id=? AND external_id=?")
        .get(sourceId, externalId);
      return row ? JSON.parse(row.data) : undefined;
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
    referencedCoverHashes() {
      const hashes = new Set();
      for (const row of db.prepare("SELECT data FROM supplier_offers").all()) {
        try {
          const parsed = JSON.parse(row.data);
          for (const field of [parsed.cachedGameImage, parsed.cachedSectionImage, parsed.gameImage, parsed.image]) {
            const match = /^\/supplier-media\/([a-f0-9]{64})\.webp$/.exec(field || "");
            if (match) hashes.add(match[1]);
          }
        } catch { /* ignore malformed row */ }
      }
      return hashes;
    },
    touch(source, now = Date.now()) {
      const current = store.get(source.id);
      if (!current || current.revision !== source.revision) return false;
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("UPDATE supplier_offers SET fetched_at=? WHERE source_id=?").run(now, source.id);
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
    removeSource(sourceId) {
      db.prepare("DELETE FROM supplier_discovery_logs WHERE source_id=?").run(sourceId);
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM supplier_offers WHERE source_id=?").run(
          sourceId,
        );
        db.prepare("DELETE FROM supplier_sync WHERE source_id=?").run(sourceId);
        db.prepare("DELETE FROM supplier_sync_runs WHERE source_id=?").run(sourceId);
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
    savePlacements(sourceId, keys, placement) {
      if (!placement?.gameId || !placement?.sectionId || !keys?.length) return;
      const upsert = db.prepare(
        "INSERT INTO supplier_placements VALUES (?,?,?,?,?,?) ON CONFLICT(source_id,external_id) DO UPDATE SET game_id=excluded.game_id, game_name=excluded.game_name, section_id=excluded.section_id, section_name=excluded.section_name",
      );
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const key of keys) {
          upsert.run(
            sourceId,
            key,
            placement.gameId,
            placement.gameName || "منتجات المنصات",
            placement.sectionId,
            placement.sectionName || "منتجات الموردين",
          );
        }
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
    resolveLegacySelections(source, products) {
      const counts = new Map();
      for (const product of products) {
        if (product.legacyExternalId) counts.set(product.legacyExternalId, (counts.get(product.legacyExternalId) || 0) + 1);
      }
      for (const [id, count] of counts) {
        if (count > 1 && source.selectedIds?.includes(id))
          throw new Error("معرّف باقة قديم يطابق أكثر من لعبة. أعد اختيار الباقة من المعاينة.");
      }
      return products.map(product => counts.get(product.legacyExternalId) > 1
        ? { ...product, legacyExternalId: undefined } : product);
    },
    success(source, products, now = Date.now(), { failedParents = [], provenance = {} } = {}) {
      const current = store.get(source.id);
      if (!current || current.revision !== source.revision) return false;
      db.exec("BEGIN IMMEDIATE");
      try {
        const oldRows = db.prepare("SELECT external_id,data,fetched_at FROM supplier_offers WHERE source_id=?").all(source.id);
        const oldOffers = new Map(oldRows.map(row => [row.external_id, JSON.parse(row.data)]));
        const incomplete = new Set(failedParents.map(parent => parent.id));
        const legacyCounts = new Map();
        for (const product of products) {
          if (product.legacyExternalId) legacyCounts.set(product.legacyExternalId, (legacyCounts.get(product.legacyExternalId) || 0) + 1);
        }
        const replacements = new Map();
        products = products.map(product => {
          const same = oldOffers.get(product.externalId);
          if (same?.identityExternalId) return { ...product, identityExternalId: same.identityExternalId };
          const old = product.legacyExternalId && oldOffers.get(product.legacyExternalId);
          if (old && legacyCounts.get(product.legacyExternalId) !== 1)
            throw new Error("معرّف باقة قديم يطابق أكثر من لعبة. راجع الربط قبل التحديث.");
          if (!old) return product;
          if (text(old.game) !== text(product.game) || text(old.name) !== text(product.name))
            throw new Error("بيانات الباقة اختلفت أثناء ترحيل معرّفها. راجع اختيار المنتج قبل التحديث.");
          for (const table of ["supplier_links", "supplier_placements"]) {
            if (db.prepare(`SELECT 1 FROM ${table} WHERE source_id=? AND external_id=?`).get(source.id, product.externalId) &&
                db.prepare(`SELECT 1 FROM ${table} WHERE source_id=? AND external_id=?`).get(source.id, product.legacyExternalId))
              throw new Error("تعارض في ربط معرّفات الباقات القديمة. راجع الربط اليدوي.");
            db.prepare(`UPDATE ${table} SET external_id=? WHERE source_id=? AND external_id=?`)
              .run(product.externalId, source.id, product.legacyExternalId);
          }
          replacements.set(product.legacyExternalId, product.externalId);
          return { ...product, identityExternalId: old.identityExternalId || product.legacyExternalId };
        });
        if (current.selectedIds && replacements.size) {
          const row = db.prepare("SELECT config FROM sources WHERE id=?").get(source.id);
          const config = JSON.parse(row.config);
          config.selectedIds = [...new Set(config.selectedIds.map(id => replacements.get(id) || id))];
          db.prepare("UPDATE sources SET config=? WHERE id=?").run(JSON.stringify(config), source.id);
        }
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
              ...(provenance?.[product.externalId] && { _provenance: provenance[product.externalId] }),
              _endpoint: source.endpoint,
              _revision: source.revision,
            }),
            Number.isFinite(Date.parse(product.fetchedAt))
              ? Math.min(now, Date.parse(product.fetchedAt))
              : now,
          );
        for (const row of oldRows) {
          const product = oldOffers.get(row.external_id);
          if (incomplete.has(product.parentExternalId) && matchesSelectedId(source.selectedIds, product)) {
            insert.run(source.id, row.external_id, JSON.stringify({ ...product, _partialError: true }), row.fetched_at);
          }
        }
        const succeededAt = incomplete.size
          ? db.prepare("SELECT succeeded_at FROM supplier_sync WHERE source_id=?").get(source.id)?.succeeded_at ?? null
          : now;
        db.prepare(
          "INSERT INTO supplier_sync VALUES (?,?,?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET attempted_at=excluded.attempted_at,succeeded_at=excluded.succeeded_at,error=NULL,retry_at=NULL,revision=excluded.revision",
        ).run(source.id, now, succeededAt, null, null, source.revision);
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
      const aliases = new Map(this.aliases().map(item => [item.alias, item.canonical]));
      const findGroupId = db.prepare("SELECT stable_id FROM supplier_group_ids WHERE identity=?");
      const saveGroupId = db.prepare("INSERT OR IGNORE INTO supplier_group_ids VALUES (?,?)");
      const winners = new Map(db.prepare("SELECT * FROM supplier_winners").all().map(row => [row.group_id, row]));
      const saveWinner = db.prepare("INSERT OR REPLACE INTO supplier_winners VALUES (?,?,?)");
      const placements = new Map(
        db
          .prepare("SELECT * FROM supplier_placements")
          .all()
          .map((row) => [
            `${row.source_id}\0${row.external_id}`,
            {
              gameId: row.game_id,
              gameName: row.game_name,
              sectionId: row.section_id,
              sectionName: row.section_name,
            },
          ]),
      );
      const rows = db
        .prepare(
          "SELECT o.*,l.match_key FROM supplier_offers o LEFT JOIN supplier_links l ON l.source_id=o.source_id AND l.external_id=o.external_id ORDER BY o.source_id,o.external_id",
        )
        .all();
      for (const row of rows) {
        const source = sources.get(row.source_id);
        if (!source) continue;
        const product = JSON.parse(row.data);
        if (!matchesSelectedId(source.selectedIds, product)) continue;
        const resolvedPlacement =
          placements.get(`${row.source_id}\0${product.externalId}`) ||
          (product.parentExternalId
            ? placements.get(`${row.source_id}\0${product.parentExternalId}`)
            : undefined) ||
          (product.game ? placements.get(`${row.source_id}\0game:${normalizedText(product.game)}`) : undefined) ||
          (product.serviceType
            ? placements.get(`${row.source_id}\0${product.serviceType}:*`)
            : undefined) ||
          placements.get(`${row.source_id}\0*`);
        const matchingProduct = aliases.has(normalizedText(product.game))
          ? { ...product, game: aliases.get(normalizedText(product.game)) } : product;
        const key = productIdentity(source.id, matchingProduct, row.match_key);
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
          !product._partialError &&
          fresh &&
          product.available !== false &&
          (product.stock === undefined || product.stock > 0) &&
          usdPrice !== null;
        const { _endpoint, _revision, _partialError, _provenance, ...publicProduct } = product;
        const offer = {
          ...publicProduct,
          ...(_provenance && { provenance: _provenance }),
          sourceId: source.id,
          sourceName: source.name,
          matchKey: row.match_key || "",
          fetchedAt: new Date(row.fetched_at).toISOString(),
          eligible,
          mediaCurrent: sameEndpoint,
          canRecheck: ["bulkepin", "reloadly"].includes(source.provider) && sameEndpoint && !!product.parentExternalId,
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
                  : _partialError
                    ? "فشل تحديث اللعبة؛ السعر المعروض من آخر قراءة سليمة"
                  : !fresh
                    ? "سعر قديم"
                    : usdPrice === null
                      ? "عملة تحتاج سعر صرف"
                      : "غير متاح",
        };
        if (!groups.has(key)) {
          const oldIdentity = legacyIdentity(source.id, product, row.match_key);
          const oldId = createHash("sha256").update(oldIdentity).digest("hex");
          saveGroupId.run(key, oldId);
          groups.set(key, {
            id: findGroupId.get(key).stable_id,
            name: product.name,
            game: matchingProduct.game,
            categoryName: product.categoryName,
            variant: product.variant,
            region: product.region,
            serviceType: product.serviceType,
            needsReview: key.startsWith("offer:"),
            offers: [],
            best: null,
          });
        }
        const group = groups.get(key);
        if (resolvedPlacement && !group.placement) {
          group.placement = resolvedPlacement;
        }
        group.categoryName ??= offer.categoryName;
        group.offers.push(offer);
        const previousWinner = winners.get(group.id);
        const preferredTie = group.best && offer.usdPrice === group.best.usdPrice &&
          offer.sourceId === previousWinner?.source_id && offer.externalId === previousWinner?.external_id;
        if (eligible && (!group.best || offer.usdPrice < group.best.usdPrice || preferredTie)) {
          group.best = offer;

          if (resolvedPlacement) {
            group.placement = resolvedPlacement;
          }
        }
      }
      for (const group of groups.values()) {
        if (group.best) saveWinner.run(group.id, group.best.sourceId, group.best.externalId);
      }
      return [...groups.values()];
    },
  };
}
