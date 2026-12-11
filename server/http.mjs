import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { readSource } from "./connectors.mjs";

export function createApp({
  store,
  catalog,
  worker,
  erp,
  supabaseUrl,
  supabaseKey,
  staticDir = "dist",
  fetcher = fetch,
}) {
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
        const actor = await actorResponse.json();
        if (!actor?.isActive || actor.role !== "admin")
          return send(403, { error: "إعدادات المصادر متاحة للمدير فقط." });
        const buildStatuses = () => {
          const states = new Map(
            (catalog?.status() || []).map((state) => [state.source_id, state]),
          );
          const counts = catalog?.offerCounts?.() || new Map();
          return store.list().map((source) => {
            const state = states.get(source.id);
            return {
              source_id: source.id,
              sourceName: source.name,
              provider: source.provider || "custom",
              syncEnabled: source.syncEnabled,
              syncing: worker?.isRunning?.(source.id) || false,
              offerCount: counts.get(source.id) || 0,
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
              !Number.isFinite(Number(item.price)) ||
              Number(item.price) < 0
            )
              return send(400, { error: "أحد العروض المختارة غير مكتمل البيانات." });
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
              image:
                typeof item.image === "string" &&
                item.image.startsWith("https://")
                  ? item.image
                  : undefined,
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
            const freshSource = store.get(saved.id);
            if (validOffers.length) {
              catalog.importOffers(freshSource, validOffers, placement);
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
        const refresh = url.pathname.match(/^\/api\/sources\/([^/]+)\/sync$/);
        if (refresh && req.method === "POST") {
          try {
            return send(200, await worker.sync(decodeURIComponent(refresh[1])));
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
            } = await readSource(source, source.apiKey, undefined, {
              preview: true,
              browse: {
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
            return send(200, {
              count: products.length,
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
              ...(error?.availableContainers
                ? { availableContainers: error.availableContainers }
                : {}),
            });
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
      res.writeHead(200, {
        "Content-Type": types[extension] || "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control":
          extension === ".html" ? "no-cache" : "public, max-age=3600",
      });
      res.end(req.method === "HEAD" ? undefined : content);
    } catch {
      if (!res.headersSent) send(500, { error: "تعذر إتمام الطلب." });
      else res.end();
    }
  });
}
