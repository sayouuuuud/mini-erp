import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { detectProvider, validateSource } from "./connectors.mjs";
import { isEpinbyEndpoint } from "./epinby.mjs";
import { isG2BulkEndpoint } from "./g2bulk.mjs";

export function createSourceStore(file, secret) {
  const encryptionKey = Buffer.from(secret || "", "hex");
  if (!/^[a-fA-F0-9]{64}$/.test(secret || "") || encryptionKey.length !== 32)
    throw new Error(
      "SOURCE_ENCRYPTION_KEY must contain 64 hexadecimal characters",
    );
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, config TEXT NOT NULL, encrypted_key TEXT NOT NULL, updated_at TEXT NOT NULL)",
  );
  const repairEpinby = db.prepare("UPDATE sources SET config=? WHERE id=?");
  for (const row of db.prepare("SELECT id, config FROM sources WHERE encrypted_key <> ''").all()) {
    const config = JSON.parse(row.config);
    if (isEpinbyEndpoint(config.endpoint) && !config.gamesEndpoint &&
        (!config.catalogEndpoint || isEpinbyEndpoint(config.catalogEndpoint)) &&
        (config.provider !== "epinby" || config.authType !== "header" || config.headerName !== "X-API-KEY")) {
      repairEpinby.run(JSON.stringify({ ...config, provider: "epinby", authType: "header", headerName: "X-API-KEY" }), row.id);
    } else if (isG2BulkEndpoint(config.endpoint) && !config.gamesEndpoint &&
        (!config.catalogEndpoint || isG2BulkEndpoint(config.catalogEndpoint)) &&
        (config.provider !== "g2bulk" || config.authType !== "header" || config.headerName !== "X-API-Key")) {
      repairEpinby.run(JSON.stringify({ ...config, provider: "g2bulk", authType: "header", headerName: "X-API-Key" }), row.id);
    }
  }
  const encrypt = (value) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
    return [
      iv,
      cipher.update(value, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]
      .map((part) => part.toString("hex"))
      .join(".");
  };
  const decrypt = (value) => {
    const [iv, data, last, tag] = value
      .split(".")
      .map((part) => Buffer.from(part, "hex"));
    const cipher = createDecipheriv("aes-256-gcm", encryptionKey, iv);
    cipher.setAuthTag(tag);
    return Buffer.concat([
      cipher.update(data),
      cipher.update(last),
      cipher.final(),
    ]).toString();
  };
  const expose = (row) => {
    const parsed = JSON.parse(row.config);
    return {
      provider: detectProvider(parsed.endpoint),
      intervalSeconds: 300,
      selectedIds: null,
      pagination: {
        mode: "none",
        parameter: "page",
        sizeParameter: "limit",
        pageSize: 100,
        start: 1,
        maxPages: 5000,
        delayMs: 1500,
      },
      revision: row.updated_at,
      id: row.id,
      ...parsed,
      hasKey: !!row.encrypted_key,
      updatedAt: row.updated_at,
      syncEnabled: parsed.syncEnabled === true,
    };
  };
  db.exec("CREATE TABLE IF NOT EXISTS private_settings (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  return {
    readPrivate(id) {
      const row = db.prepare("SELECT data FROM private_settings WHERE id=?").get(id);
      return row ? JSON.parse(decrypt(row.data)) : null;
    },
    writePrivate(id, value) {
      db.prepare("INSERT OR REPLACE INTO private_settings VALUES (?,?)").run(id, encrypt(JSON.stringify(value)));
    },
    list: () =>
      db
        .prepare("SELECT * FROM sources ORDER BY updated_at DESC")
        .all()
        .map(expose),
    get(id) {
      const row = db.prepare("SELECT * FROM sources WHERE id=?").get(id);
      return row
        ? {
            ...expose(row),
            apiKey: row.encrypted_key ? decrypt(row.encrypted_key) : "",
          }
        : null;
    },
    save(input) {
      const config = validateSource(input);
      config.revision = randomUUID();
      const id = input.id || randomUUID();
      if (typeof id !== "string" || id.length > 100)
        throw new Error("رقم المصدر غير صالح.");
      const previous = this.get(id);
      if (input.id && !previous) throw new Error("المصدر غير موجود.");
      if (input.expectedRevision && previous?.revision !== input.expectedRevision)
        throw new Error("المصدر اتغير بعد اختبار المسارات. حلل التوثيق مرة أخرى.");
      // Credentials belong to one endpoint. Changing it requires a new key.
      const sameEndpoint = previous?.endpoint === config.endpoint;
      const sameCatalog = sameEndpoint &&
        previous?.catalogEndpoint === config.catalogEndpoint &&
        previous?.gamesEndpoint === config.gamesEndpoint &&
        previous?.detailQueryParam === config.detailQueryParam &&
        (previous?.queryParam || "") === (config.queryParam || "") &&
        previous?.provider === config.provider &&
        previous?.autoDetect === config.autoDetect &&
        previous?.currency === config.currency &&
        JSON.stringify(previous?.mapping) === JSON.stringify(config.mapping) &&
        JSON.stringify(previous?.relations || []) === JSON.stringify(config.relations || []) &&
        JSON.stringify(previous?.pagination) === JSON.stringify(config.pagination);
      if (sameCatalog && previous.discovery) config.discovery = previous.discovery;
      const apiKey =
        input.apiKey || (sameEndpoint ? previous?.apiKey : "") || "";
      if (config.authType !== "none" && !apiKey)
        throw new Error(
          "أدخل مفتاحًا لهذا المصدر. تغيير الرابط يحتاج إدخال المفتاح مجددًا.",
        );
      if (
        typeof apiKey !== "string" ||
        /[\r\n]/.test(apiKey) ||
        apiKey.length > 4096
      )
        throw new Error("المفتاح غير صالح.");
      const encrypted = config.authType === "none" ? "" : encrypt(apiKey);
      const updatedAt = new Date().toISOString();
      db.prepare(
        "INSERT INTO sources VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config, encrypted_key=excluded.encrypted_key, updated_at=excluded.updated_at",
      ).run(id, JSON.stringify(config), encrypted, updatedAt);
      return {
        id,
        ...config,
        hasKey: !!encrypted,
        updatedAt,
        syncEnabled: config.syncEnabled,
      };
    },
    recordDiscovery(source, observed) {
      if (!observed || JSON.stringify(observed).length > 12000) return;
      if (source.apiKey && JSON.stringify(observed).includes(source.apiKey)) return;
      const row = db.prepare("SELECT config, updated_at FROM sources WHERE id=?").get(source.id);
      if (!row) return;
      const config = JSON.parse(row.config);
      if ((config.revision ?? row.updated_at) !== source.revision) return;
      if (config.discovery?.current?.fingerprint === observed.fingerprint) return;
      config.discovery = {
        current: observed,
        ...(config.discovery?.current && { previous: config.discovery.current }),
      };
      db.prepare("UPDATE sources SET config=? WHERE id=?").run(JSON.stringify(config), source.id);
    },
    remove(id) {
      const result = db.prepare("DELETE FROM sources WHERE id=?").run(id);
      return result.changes > 0;
    },
    database: db,
    close: () => db.close(),
  };
}
