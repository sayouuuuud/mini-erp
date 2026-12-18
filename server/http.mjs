import { discoverSupplierDocs } from "./docs-discovery.mjs";
import { isReloadlyEndpoint } from "./reloadly.mjs";
import { isBulkepinEndpoint, readBulkepinOffer } from "./bulkepin.mjs";
import { supplierImageUrl } from "./catalog-media.mjs";
import { isValidPurchaseCost } from "./catalog-model.mjs";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { gzip } from "node:zlib";
import { promisify } from "node:util";

const gzipAsync = promisify(gzip);
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { readSource, requestSourceJson } from "./connectors.mjs";

export function createApp({
  store,
  catalog,
  worker,
  erp,
  supabaseUrl,
  supabaseKey,
  staticDir = "dist",
  fetcher = fetch,
  sourceReader = readSource,
  covers,
  offerReader = readBulkepinOffer,
  ai,
  docsDiscovery = discoverSupplierDocs,
}) {
  const previewPages = new Map();
  const previews = new Map();
  const previewDiscovery = new Map();
  const activeDiscovery = new Set();
  const quoteThrottle = new Map();
  const activeQuotes = new Set();
  const actorCache = new Map();
  const compressedAssets = new Map();
  const readJwtExpMs = (authHeader) => {
    try {
      const token = authHeader.slice(7).split(".")[1];
      if (!token) return 0;
      const payload = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
      return typeof payload?.exp === "number" ? payload.exp * 1000 : 0;
    } catch {
      return 0;
    }
  };
  function cancelPreviews(id) {
    previewDiscovery.delete(id);
    for (const controller of previews.get(id) || []) controller.abort();
  }
  return createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, "http://localhost");
      const imagePath = /^\/supplier-media\/([a-f0-9]{64})\.webp$/.exec(url.pathname);
      if (imagePath && (req.method === "GET" || req.method === "HEAD")) {
        const data = covers?.get(imagePath[1]);
        if (!data) return send(404, { error: "not_found" });
        res.writeHead(200, {
          "Content-Type": "image/webp",
          "Content-Length": data.length,
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(req.method === "HEAD" ? undefined : data);
      }
      if (url.pathname === "/health")
        return send(200, {
          ok: true,
          syncEnabled: store.list().some((source) => source.syncEnabled),
        });
      if (url.pathname.startsWith("/api/")) {
        if (!req.headers.authorization?.startsWith("Bearer "))
          return send(401, { error: "سجّل الدخول أولًا." });
        if (!supabaseUrl || !supabaseKey)
          return send(503, { error: "اتصال قاعدة البيانات غير مجهز." });
        const useActorCache = fetcher === fetch;
        const tokenHash = useActorCache
          ? createHash("sha256").update(req.headers.authorization).digest("hex")
          : "";
        let actor = null;
        if (useActorCache) {
          const cached = actorCache.get(tokenHash);
          if (cached && Date.now() < cached.expiresAt) {
            actor = cached.actor;
          } else if (cached) {
            actorCache.delete(tokenHash);
          }
        }
        if (!actor) {
          const actorResponse = await fetcher(
            `${supabaseUrl}/rest/v1/rpc/erp_current_user`,
            {
              method: "POST",
              headers: {
                Authorization: req.headers.authorization,
                apikey: supabaseKey,
                "Content-Type": "application/json",
              },
              body: "{}",
              signal: AbortSignal.timeout(10000),
            },
          );
          if (!actorResponse.ok) return send(401, { error: "انتهت الجلسة." });
          actor = await actorResponse.json();
          if (useActorCache && actor?.isActive && actor.role === "admin") {
            const expMs = readJwtExpMs(req.headers.authorization);
            const ttlUntil = expMs > 0 ? Math.min(expMs, Date.now() + 10000) : Date.now() + 10000;
            if (ttlUntil > Date.now()) {
              if (actorCache.size >= 50) actorCache.delete(actorCache.keys().next().value);
              actorCache.set(tokenHash, { actor, expiresAt: ttlUntil });
            }
          }
        }
        if (!actor?.isActive || actor.role !== "admin")
          return send(403, { error: "إعدادات المصادر متاحة للمدير فقط." });
        if (url.pathname === "/api/catalog/commit" && req.method === "POST") {
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (Buffer.byteLength(body) > 6_000_000) {
              return send(413, { error: "حجم بيانات الكتالوج أكبر من المسموح." });
            }
          }
          let input;
          try {
            input = JSON.parse(body || "{}");
          } catch {
            return send(400, { error: "بيانات الكتالوج غير صالحة." });
          }
          if (!erp?.commitAdminCatalog) {
            return send(503, { error: "خدمة حفظ الكتالوج غير متاحة حاليًا." });
          }
          try {
            const result = await erp.commitAdminCatalog(input);
            return send(200, result);
          } catch (error) {
            const msg = error instanceof Error ? error.message : "تعذر حفظ الكتالوج.";
            const status = msg.includes("جلسة تانية") ? 409 : msg.includes("غير صالحة") || msg.includes("غير مدعوم") ? 400 : 502;
            return send(status, { error: msg });
          }
        }
        if (url.pathname === "/api/sources/ai" && req.method === "GET")
          return send(200, { settings: ai?.status() });
        if (url.pathname === "/api/sources/ai/models" && req.method === "GET") {
          try { return send(200, { models: await ai.models() }); }
          catch (error) { return send(502, { error: error.message }); }
        }
        if (url.pathname === "/api/sources/ai" && req.method === "POST") {
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 4096) return send(413, { error: "بيانات كبيرة." });
          }
          try { return send(200, { settings: ai.save(JSON.parse(body)) }); }
          catch (error) { return send(400, { error: error.message }); }
        }
        if (url.pathname === "/api/sources/ai/test" && req.method === "POST") {
          try { return send(200, { settings: await ai.test() }); }
          catch (error) { return send(502, { error: error.message }); }
        }
        if (url.pathname === "/api/sources/aliases" && req.method === "GET")
          return send(200, { aliases: catalog.aliases() });
        if (url.pathname === "/api/sources/aliases" && req.method === "POST") {
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 2000) return send(413, { error: "بيانات كبيرة." });
          }
          try {
            const input = JSON.parse(body);
            if (input.remove === true) catalog.removeAlias(input.alias);
            else catalog.saveAlias(input.alias, input.canonical);
            await erp?.sync();
            return send(200, { aliases: catalog.aliases() });
          } catch (error) { return send(400, { error: error.message }); }
        }
        const aiSource = /^\/api\/sources\/([^/]+)\/ai$/.exec(url.pathname);
        if (aiSource && req.method === "POST") {
          const source = store.get(decodeURIComponent(aiSource[1]));
          if (!source) return send(404, { error: "المصدر غير موجود." });
          try {
            const signal = AbortSignal.timeout(25000);
            const endpoint = source.catalogEndpoint || source.endpoint;
            const pending = store.readPrivate?.("catalog-ai-pending")?.[source.id];
            if (pending?.revision === source.revision && pending.proposal)
              return send(200, { proposal: pending.proposal });
            const payload = await requestSourceJson({ ...source, endpoint }, source.apiKey, undefined, signal);
            const proposal = await ai.suggest(source, payload, { signal });
            if (store.get(source.id)?.revision !== source.revision)
              return send(409, { error: "المصدر اتغير أثناء التحليل. أعد المحاولة." });
            return send(200, { proposal });
          } catch (error) { return send(502, { error: error.message }); }
        }
        const docsMatch = /^\/api\/sources\/([^/]+)\/(discover-docs|logs)$/.exec(url.pathname);
        if (docsMatch) {
          const source = store.get(decodeURIComponent(docsMatch[1]));
          if (!source) return send(404, { error: "المصدر غير موجود." });
          if (docsMatch[2] === "logs" && req.method === "GET")
            return send(200, { logs: catalog.discoveryLogs(source.id) });
          if (docsMatch[2] === "discover-docs" && req.method === "POST") {
            if (activeDiscovery.has(source.id))
              return send(409, { error: "تحليل توثيق المورد جارٍ بالفعل." });
            let body = "";
            for await (const chunk of req) {
              body += chunk;
              if (Buffer.byteLength(body) > 2_200_000) return send(413, { error: "حجم ملف التوثيق أكبر من الحد المسموح (1.5 ميجابايت)." });
            }
            let docsUrl;
            let docFile;
            try { ({ docsUrl, docFile } = JSON.parse(body || "{}")); }
            catch { return send(400, { error: "بيانات غير صالحة." }); }
            if (activeDiscovery.has(source.id) || activeDiscovery.size >= 4)
              return send(409, { error: "انتظر انتهاء تحليل التوثيق الجاري." });
            const controller = new AbortController();
            const onClose = () => controller.abort();
            activeDiscovery.add(source.id);
            res.once("close", onClose);
            const logs = () => catalog.discoveryLogs(source.id);
            try {
              const result = await docsDiscovery({ ...source, docsUrl: docsUrl || source.docsUrl }, {
                signal: controller.signal,
                docFile,
                rank: ai?.status()?.enabled ? ai.rankDocs : undefined,
                analyzeDocs: ai?.status()?.enabled ? ai.analyzeDocs : undefined,
                suggestMapping: ai?.status()?.enabled ? (page, payload, signal) => ai.suggest(page, payload, { signal }) : undefined,
                log: entry => {
                  if (store.get(source.id)?.revision === source.revision) catalog.addDiscoveryLog(source.id, entry);
                },
              });
              if (store.get(source.id)?.revision !== source.revision)
                return send(409, { error: "إعدادات المصدر اتغيرت أثناء التحليل. أعد المحاولة." });
              return send(200, { ...result, logs: logs(), revision: source.revision });
            } catch (error) {
              return send(502, { error: error.message, logs: logs() });
            } finally {
              activeDiscovery.delete(source.id);
              res.off("close", onClose);
            }
          }
        }
        const buildStatuses = () => {
          const states = new Map(
            (catalog?.status() || []).map((state) => [state.source_id, state]),
          );
          const counts = catalog?.offerCounts?.() || new Map();
          const runs = catalog?.syncRuns?.() || new Map();
          return store.list().map((source) => {
            const state = states.get(source.id);
            return {
              source_id: source.id,
              sourceName: source.name,
              provider: source.provider || "custom",
              syncEnabled: source.syncEnabled,
              syncing: worker?.isRunning?.(source.id) || false,
              offerCount: counts.get(source.id) || 0,
              lastRun: runs.get(source.id),
              attempted_at: state?.attempted_at ?? null,
              succeeded_at: state?.succeeded_at ?? null,
              error: state?.error ?? null,
              retry_at: state?.retry_at ?? null,
              revision: state?.revision ?? null,
            };
          });
        };
        if (url.pathname === "/api/sources" && req.method === "GET")
          return send(200, {
            sources: store.list(),
            statuses: buildStatuses(),
            erp: erp?.status(),
          });
        if (url.pathname === "/api/sources" && req.method === "POST") {
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (Buffer.byteLength(body) > 20000)
              return send(413, { error: "حجم البيانات أكبر من المسموح." });
          }
          let input;
          try {
            input = JSON.parse(body);
          } catch {
            return send(400, { error: "بيانات غير صالحة." });
          }
          try {
            const source = store.save(input);
            worker?.cancel?.(source.id);
            cancelPreviews(source.id);
            await erp?.sync();
            return send(200, {
              source,
              statuses: buildStatuses(),
              erp: erp?.status(),
            });
          } catch (error) {
            return send(400, { error: error.message });
          }
        }
        if (url.pathname === "/api/sources/catalog" && req.method === "GET") {
          const groups = catalog.catalog(erp?.status().rateUSD_EGP);
          const query = (
            url.searchParams.get("search") || ""
          ).toLocaleLowerCase();
          const filtered = query
            ? groups.filter((group) =>
                group.name.toLocaleLowerCase().includes(query),
              )
            : groups;
          const offset = Math.max(
            0,
            Number(url.searchParams.get("offset")) || 0,
          );
          return send(200, {
            total: filtered.length,
            groups: filtered.slice(offset, offset + 50),
            erp: erp?.status(),
            statuses: buildStatuses(),
          });
        }
        if (url.pathname === "/api/sources/tree" && req.method === "GET") {
          try {
            const games = (await erp?.getTree?.()) || [];
            return send(200, { games });
          } catch (error) {
            return send(502, { error: error.message });
          }
        }
        const removeMatch = url.pathname.match(/^\/api\/sources\/([^/]+)$/);
        if (removeMatch && req.method === "DELETE") {
          const sourceId = decodeURIComponent(removeMatch[1]);
          worker?.cancel?.(sourceId);
          cancelPreviews(sourceId);
          const removed = store.remove(sourceId);
          if (!removed) return send(404, { error: "المصدر غير موجود." });
          catalog?.removeSource?.(sourceId);
          await erp?.sync({ authorization: req.headers.authorization });
          return send(200, {
            ok: true,
            sources: store.list(),
            statuses: buildStatuses(),
            erp: erp?.status(),
          });
        }
        const importMatch = url.pathname.match(
          /^\/api\/sources\/([^/]+)\/import$/,
        );
        if (importMatch && req.method === "POST") {
          const sourceId = decodeURIComponent(importMatch[1]);
          const existing = store.get(sourceId);
          if (!existing) return send(404, { error: "المصدر غير موجود." });
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (Buffer.byteLength(body) > 512000)
              return send(413, { error: "حجم البيانات أكبر من المسموح." });
          }
          let input;
          try {
            input = JSON.parse(body);
          } catch {
            return send(400, { error: "بيانات غير صالحة." });
          }
          const importAll = input.importAll === true;
          const importKind =
            typeof input.importKind === "string"
              ? input.importKind.trim()
              : "";
          const categories = Array.isArray(input.categories)
            ? input.categories
                .filter((item) => item && typeof item.id === "string" && item.id.trim())
                .map((item) => ({
                  id: item.id.trim(),
                  name: typeof item.name === "string" ? item.name.trim() : "",
                }))
            : [];
          const offers = Array.isArray(input.offers) ? input.offers : [];
          if (!importAll && !importKind && !categories.length && !offers.length)
            return send(400, {
              error: "اختر باقة أو لعبة أو قسمًا للاستيراد أولًا.",
            });
          const validOffers = [];
          for (const item of offers) {
            if (
              !item ||
              typeof item.externalId !== "string" ||
              !item.externalId.trim() ||
              typeof item.name !== "string" ||
              !item.name.trim() ||
              !isValidPurchaseCost(Number(item.price), item, existing)
            )
              return send(400, { error: "أحد العروض المختارة غير مكتمل البيانات أو تكلفته غير صالحة." });
            validOffers.push({
              externalId: item.externalId.trim(),
              parentExternalId:
                typeof item.parentExternalId === "string"
                  ? item.parentExternalId
                  : undefined,
              name: item.name.trim(),
              price: Number(item.price),
              currency: String(item.currency || existing.currency || "USD")
                .toUpperCase()
                .slice(0, 3),
              game: typeof item.game === "string" ? item.game : undefined,
              categoryName: typeof item.categoryName === "string" ? item.categoryName.slice(0, 200) : undefined,
              categoryExternalId: typeof item.categoryExternalId === "string" ? item.categoryExternalId.slice(0, 200) : undefined,
              ...Object.fromEntries(["platform", "deliveryType", "duration", "plan"]
                .filter(key => typeof item[key] === "string" && item[key].length <= 200)
                .map(key => [key, item[key].trim()])),
              variant:
                typeof item.variant === "string" ? item.variant : undefined,
              region: typeof item.region === "string" ? item.region : undefined,
              serviceType:
                typeof item.serviceType === "string"
                  ? item.serviceType
                  : undefined,
              description:
                typeof item.description === "string"
                  ? item.description
                  : undefined,
              image: supplierImageUrl(item.image),
              gameImage: supplierImageUrl(item.gameImage),
              sectionImage: supplierImageUrl(item.sectionImage),
              gameDescription: typeof item.gameDescription === "string"
                ? item.gameDescription.slice(0, 2000) : undefined,
              stock:
                typeof item.stock === "number" && Number.isFinite(item.stock)
                  ? item.stock
                  : undefined,
              available: item.available !== false,
              fetchedAt: item.fetchedAt || new Date().toISOString(),
            });
          }
          const mode = input.placement?.mode || "default";
          let placement = null;
          if (mode === "existing") {
            const gameId = String(input.placement?.gameId || "").trim();
            const gameName = String(input.placement?.gameName || "").trim();
            if (!gameId)
              return send(400, { error: "اختر اللعبة من شجرة المنتجات أولًا." });
            const customSectionName = String(
              input.placement?.newSectionName || "",
            ).trim();
            const sectionId = customSectionName
              ? "supplier_sec_" + randomUUID().slice(0, 8)
              : String(input.placement?.sectionId || "").trim();
            const sectionName =
              customSectionName ||
              String(input.placement?.sectionName || "").trim() ||
              "منتجات الموردين";
            if (!sectionId)
              return send(400, { error: "اختر القسم أو اكتب اسم قسم جديد." });
            placement = { gameId, gameName, sectionId, sectionName };
          } else if (mode === "new") {
            const gameName = String(input.placement?.gameName || "").trim();
            const sectionName =
              String(input.placement?.sectionName || "").trim() ||
              "باقات الموردين";
            if (!gameName)
              return send(400, { error: "اكتب اسم الشجرة / اللعبة المخصصة." });
            placement = {
              gameId: "supplier_game_" + randomUUID().slice(0, 8),
              gameName,
              sectionId: "supplier_sec_" + randomUUID().slice(0, 8),
              sectionName,
            };
          } else if (mode === "auto_by_game") {
            placement = {
              gameId: "__auto_by_game__",
              gameName: "تلقائي باسم كل لعبة",
              sectionId: "__auto_by_game__",
              sectionName: "باقات الموردين",
            };
          }
          try {
            const newIds = [
              ...(importKind ? [`${importKind}:*`] : []),
              ...categories.map((item) => item.id),
              ...validOffers.map((item) => item.externalId),
            ];
            const nextSelectedIds = importAll
              ? null
              : existing.selectedIds === null && input.replaceSelection !== true
                ? newIds
                : [...new Set([...(existing.selectedIds || []), ...newIds])];
            const saved = store.save({
              ...existing,
              id: existing.id,
              apiKey: "",
              selectedIds: nextSelectedIds,
              syncEnabled:
                importAll ||
                importKind ||
                categories.length > 0 ||
                input.enableSync !== false
                  ? true
                  : existing.syncEnabled,
            });
            worker?.cancel?.(saved.id);
            cancelPreviews(saved.id);
            const freshSource = store.get(saved.id);
            if (validOffers.length) {
              const prepared = covers
                ? await covers.prepare(validOffers, AbortSignal.timeout(8000))
                : validOffers;
              if (store.get(saved.id)?.revision !== freshSource.revision)
                return send(409, { error: "إعدادات المصدر اتغيرت أثناء الاستيراد." });
              catalog.importOffers(freshSource, prepared, placement);
            }
            const placementKeys = [
              ...(importAll ? ["*"] : []),
              ...(importKind ? [`${importKind}:*`] : []),
              ...categories.map((item) => item.id),
            ];
            if (placement && placementKeys.length) {
              catalog.savePlacements?.(saved.id, placementKeys, placement);
            }

            if (importAll || importKind || categories.length > 0) {
              const syncPromise = worker.sync(saved.id);
              const raced = await Promise.race([
                syncPromise.then((res) => ({ done: true, res })),
                new Promise((resolve) =>
                  setTimeout(() => resolve({ done: false }), 15000),
                ),
              ]);
              if (raced.done) {
                await erp?.sync({ authorization: req.headers.authorization });
                return send(200, {
                  ok: true,
                  importedCount: raced.res?.count ?? validOffers.length,
                  backgroundSyncStarted: false,
                  source: store.get(saved.id)
                    ? { ...saved, selectedIds: saved.selectedIds }
                    : saved,
                  statuses: buildStatuses(),
                  erp: erp?.status(),
                  placement,
                });
              }
              // Keep background sync running without crashing on late errors (worker records error in catalog.failure).
              syncPromise.catch(() => {});
              if (validOffers.length) {
                await erp?.sync({ authorization: req.headers.authorization });
              }
              return send(200, {
                ok: true,
                importedCount: validOffers.length,
                backgroundSyncStarted: true,
                source: saved,
                statuses: buildStatuses(),
                erp: erp?.status(),
                placement,
              });
            }

            await erp?.sync({ authorization: req.headers.authorization });
            return send(200, {
              ok: true,
              importedCount: validOffers.length,
              backgroundSyncStarted: false,
              source: saved,
              statuses: buildStatuses(),
              erp: erp?.status(),
              placement,
            });
          } catch (error) {
            return send(400, { error: error.message });
          }
        }
        const quote = /^\/api\/sources\/([^/]+)\/quote$/.exec(url.pathname);
        if (quote && req.method === "POST") {
          const id = decodeURIComponent(quote[1]);
          const source = store.get(id);
          const externalId = url.searchParams.get("offer") || "";
          const known = externalId.length <= 500 && catalog?.getOffer(id, externalId);
          if (!source || !known) return send(404, { error: "العرض غير موجود." });
          const endpoint = source.catalogEndpoint || source.endpoint;
          const bulkepin = isBulkepinEndpoint(endpoint);
          const reloadly = isReloadlyEndpoint(endpoint);
          if ((!bulkepin && !reloadly) || known._revision !== source.revision || !known.parentExternalId)
            return send(409, { error: "الفحص المباشر غير متاح لهذا العرض. حدّث كتالوج المورد أولًا." });
          const now = Date.now();
          const nextAllowed = Math.max(quoteThrottle.get(id) || 0, catalog.syncRuns?.().get(id)?.providerRetryUntil || 0);
          if (nextAllowed > now || activeQuotes.has(id) || worker?.isRunning?.(id))
            return send(429, { error: "المورد قيد التحديث أو طلب تأجيل الطلبات. حاول بعد قليل." });
          quoteThrottle.set(id, now + 1500);
          activeQuotes.add(id);
          try {
            const signal = AbortSignal.timeout(25000);
            const offer = bulkepin
              ? await offerReader(source, source.apiKey, known, (page, token) =>
                requestSourceJson(page, token, undefined, signal))
              : (await sourceReader({ ...source, selectedIds: [known.externalId] }, source.apiKey, undefined, { signal }))
                .products.find(product => product.externalId === known.externalId);
            if (store.get(id)?.revision !== source.revision)
              return send(409, { error: "إعدادات المورد تغيّرت أثناء الفحص. أعد المحاولة." });
            if (!offer || offer.available === false || offer.stock === 0)
              return send(200, { state: "unavailable" });
            const unchanged = offer.price === known.price && offer.currency === known.currency;
            return send(200, {
              state: unchanged ? "confirmed" : "changed",
              price: offer.price, currency: offer.currency, checkedAt: new Date().toISOString(),
            });
          } catch (error) {
            if (error.retryAfterSeconds) quoteThrottle.set(id, Date.now() + error.retryAfterSeconds * 1000);
            return send(502, { error: error.message });
          } finally {
            activeQuotes.delete(id);
          }
        }
        const refresh = url.pathname.match(/^\/api\/sources\/([^/]+)\/sync$/);
        if (refresh && req.method === "POST") {
          const sourceId = decodeURIComponent(refresh[1]);
          if (url.searchParams.get("async") === "1") {
            const source = store.get(sourceId);
            if (!source) return send(404, { error: "المصدر غير موجود." });
            if (!source.syncEnabled)
              return send(400, { error: "فعّل المزامنة للمصدر أولًا." });
            const savedRun = catalog.syncRuns?.().get(sourceId);
            if (savedRun?.providerRetryUntil && Date.now() < savedRun.providerRetryUntil) {
              return send(429, {
                error: "المورد طلب تأجيل الطلبات. موعد المحاولة ظاهر في حالة المورد.",
              });
            }
            if (!worker?.isRunning?.(sourceId)) {
              void worker.sync(sourceId).catch(() => {
                /* Error state is persisted in catalog status for the UI poller. */
              });
            }
            return send(202, {
              started: true,
              syncing: true,
              statuses: buildStatuses(),
            });
          }
          try {
            return send(200, await worker.sync(sourceId));
          } catch (error) {
            return send(400, { error: error.message });
          }
        }
        if (url.pathname === "/api/sources/link" && req.method === "POST") {
          let body = "";
          for await (const chunk of req) {
            body += chunk;
            if (Buffer.byteLength(body) > 2000)
              return send(413, { error: "حجم البيانات أكبر من المسموح." });
          }
          try {
            const input = JSON.parse(body);
            catalog.link(input.sourceId, input.externalId, input.matchKey);
            await erp?.sync();
            return send(200, { ok: true });
          } catch (error) {
            return send(400, { error: error.message });
          }
        }
        const preview = url.pathname.match(
          /^\/api\/sources\/([^/]+)\/preview$/,
        );
        if (preview && req.method === "POST") {
          const source = store.get(decodeURIComponent(preview[1]));
          if (!source) return send(404, { error: "المصدر غير موجود." });
          const token = url.searchParams.get("pageToken");
          const navigation = token ? previewPages.get(token) : undefined;
          if (token && (!navigation || navigation.expires < Date.now() ||
              navigation.revision !== source.revision || navigation.sourceId !== source.id ||
              navigation.actorId !== actor.id))
            return send(409, { error: "انتهت جلسة التصفح. ابحث من جديد لعرض أول صفحة." });
          const controller = new AbortController();
          const active = previews.get(source.id) || new Set();
          active.add(controller);
          previews.set(source.id, active);
          const onClose = () => controller.abort();
          res.once("close", onClose);
          try {
            const readIndex = (name) => {
              const value = Number(url.searchParams.get(name));
              return url.searchParams.has(name) &&
                Number.isSafeInteger(value) &&
                value >= 0 &&
                value <= 10000000
                ? value
                : undefined;
            };
            let metadata = previewDiscovery.get(source.id);
            if (metadata?.revision !== source.revision) {
              if (previewDiscovery.size >= 100) previewDiscovery.delete(previewDiscovery.keys().next().value);
              metadata = { revision: source.revision };
              previewDiscovery.set(source.id, metadata);
            }
            const {
              products,
              mapping,
              skippedCount,
              availableFields,
              availableContainers,
              adapter,
              sampled,
              browse,
              total,
              page,
              needsPagination,
              discovery,
              continuation,
              gameCount,
              review,
            } = await sourceReader(source, source.apiKey, undefined, {
              preview: true,
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
              continuation: navigation?.continuation,
              discoveryCache: metadata,
              browse: {
                gamesFirst: url.searchParams.get("view") === "games",
                kind: (url.searchParams.get("kind") || "").slice(0, 30),
                category: (url.searchParams.get("category") || "").slice(
                  0,
                  300,
                ),
                search: (url.searchParams.get("search") || "")
                  .trim()
                  .slice(0, 100),
                offset: readIndex("offset"),
                offerOffset: readIndex("offerOffset"),
              },
            });
            controller.signal.throwIfAborted();
            if (!token && products.length && !skippedCount)
              store.recordDiscovery?.(source, discovery);
            let nextPageToken;
            if (continuation) {
              if (previewPages.size >= 200) previewPages.delete(previewPages.keys().next().value);
              nextPageToken = randomUUID();
              previewPages.set(nextPageToken, {
                continuation, revision: source.revision, sourceId: source.id,
                actorId: actor.id, expires: Date.now() + 30 * 60 * 1000,
              });
            }
            return send(200, {
              count: products.length,
              gameCount,
              review,
              nextPageToken,
              pagePosition: navigation?.continuation.position ?? 0,
              products,
              mapping,
              skippedCount: skippedCount || 0,
              availableFields,
              availableContainers,
              adapter,
              sampled,
              browse,
              total,
              page,
              needsPagination,
            });
          } catch (error) {
            return send(502, {
              error: error.message,
              review: error.review,
              ...(error?.availableContainers
                ? { availableContainers: error.availableContainers }
                : {}),
            });
          } finally {
            res.off("close", onClose);
            active.delete(controller);
            if (!active.size) previews.delete(source.id);
          }
        }
        return send(404, { error: "المسار غير موجود." });
      }
      if (!["GET", "HEAD"].includes(req.method))
        return send(405, { error: "method_not_allowed" });
      const root = resolve(staticDir);
      const pathname = decodeURIComponent(url.pathname);
      const file = resolve(root, `.${pathname}`);
      if (!file.startsWith(root + "/") && file !== root)
        return send(404, { error: "not_found" });
      let content;
      let extension = extname(file);
      try {
        content = await readFile(file);
      } catch {
        if (extension) return send(404, { error: "not_found" });
        content = await readFile(resolve(root, "index.html"));
        extension = ".html";
      }
      const types = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".ico": "image/x-icon",
        ".woff2": "font/woff2",
      };
      const compressible = [".js", ".css", ".html", ".svg"].includes(extension);
      const accepted = String(req.headers["accept-encoding"] || "").split(",");
      const acceptsGzip = accepted.some(part => {
        const [name, ...params] = part.trim().toLowerCase().split(";");
        const quality = params.map(p => p.trim()).find(p => p.startsWith("q="));
        return name === "gzip" && (!quality || Number(quality.slice(2)) > 0);
      });
      const useGzip = compressible && acceptsGzip && content.length >= 1024;
      if (useGzip) {
        const key = createHash("sha256").update(content).digest("hex");
        let pending = compressedAssets.get(key);
        if (!pending) {
          pending = gzipAsync(content);
          if (compressedAssets.size >= 32) compressedAssets.delete(compressedAssets.keys().next().value);
          compressedAssets.set(key, pending);
          pending.catch(() => compressedAssets.delete(key));
        }
        content = await pending;
      }
      res.writeHead(200, {
        "Content-Type": types[extension] || "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": extension === ".html" ? "no-cache" : "public, max-age=3600",
        ...(compressible ? { "Vary": "Accept-Encoding" } : {}),
        ...(useGzip ? { "Content-Encoding": "gzip" } : {}),
        "Content-Length": content.length,
      });
      res.end(req.method === "HEAD" ? undefined : content);
    } catch {
      if (!res.headersSent) send(500, { error: "تعذر إتمام الطلب." });
      else res.end();
    }
  });
}
