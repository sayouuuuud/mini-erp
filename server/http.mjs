import { createServer } from "node:http";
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
          return store.list().map((source) => {
            const state = states.get(source.id);
            return {
              source_id: source.id,
              sourceName: source.name,
              syncEnabled: source.syncEnabled,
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
              adapter,
              sampled,
              browse,
              total,
              page,
              needsPagination,
            });
          } catch (error) {
            return send(502, { error: error.message });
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
