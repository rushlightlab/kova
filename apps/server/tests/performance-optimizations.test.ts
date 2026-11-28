import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { eq, sql } from "drizzle-orm";
import { createApp } from "../src/app";
import { getAuditPolicy } from "../src/audit/policy";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { appSettings } from "../src/db/schema";
import { getEnv } from "../src/env";
import { S3ClientPool } from "../src/storage/client-pool";
import { makeMockS3Factory, readJson } from "./test-helpers";

const TEST_KEY = randomBytes(32).toString("hex");

function makeEnv() {
  return getEnv({
    NODE_ENV: "test",
    KOVA_ENCRYPTION_KEY: TEST_KEY,
    KOVA_BASE_URL: "https://kova.example.com",
    KOVA_DB_PATH: ":memory:",
  });
}

describe("Performance Optimization Suite", () => {
  const handles: DatabaseHandle[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const h = handles.pop();

      if (h) await h.close();
    }

    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();

      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  async function bootHarness() {
    const staticDir = mkdtempSync(join(tmpdir(), "kova-perf-static-"));
    tempDirs.push(staticDir);

    mkdirSync(join(staticDir, "assets"), { recursive: true });

    writeFileSync(
      join(staticDir, "index.html"),
      `<!doctype html><html><head><title>Kova</title></head><body><div id="root">${"<!--pad-->".repeat(160)}</div></body></html>`,
    );

    writeFileSync(
      join(staticDir, "assets", "index-test.js"),
      `export const kovaPayload = "${"k".repeat(2048)}";\n`,
    );

    const env = makeEnv();
    const dbHandle = createDatabase(env);
    handles.push(dbHandle);
    await runAutoMigrations(dbHandle);

    const auth = createAuth(dbHandle.db, env);
    const crypto = createSecretCrypto(TEST_KEY);
    const storageCache = new StorageCache();
    const store = new Map<string, { body: Uint8Array; contentType: string; lastModified: Date }>();
    const counters = { listCalls: 0 };
    const putBodyKinds: string[] = [];

    const clientPool = new S3ClientPool(
      crypto,
      makeMockS3Factory(async (cmdName, input) => {
        if (cmdName === "PutObjectCommand") {
          const rawBody = input["Body"];

          if (rawBody instanceof Uint8Array) {
            putBodyKinds.push("uint8array");
            store.set(String(input["Key"]), {
              body: rawBody,
              contentType: String(input["ContentType"] ?? "application/octet-stream"),
              lastModified: new Date("2026-07-02T00:00:00Z"),
            });
          } else {
            putBodyKinds.push("stream");
            const size = Number(input["ContentLength"] ?? 0);
            store.set(String(input["Key"]), {
              body: new Uint8Array(Math.min(size, 64)),
              contentType: String(input["ContentType"] ?? "application/octet-stream"),
              lastModified: new Date("2026-07-02T00:00:00Z"),
            });
          }

          return { ETag: '"etag-1"' };
        }

        if (cmdName === "GetObjectCommand") {
          const key = String(input["Key"]);

          const rec = store.get(key) ?? {
            body: new TextEncoder().encode("hi"),
            contentType: "text/plain",
            lastModified: new Date("2026-07-01T00:00:00Z"),
          };

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(rec.body);
              controller.close();
            },
          });

          return {
            ContentType: rec.contentType,
            ContentLength: rec.body.byteLength,
            ETag: '"etag-1"',
            Body: {
              transformToWebStream: () => stream,
            },
          };
        }

        if (cmdName === "ListObjectsV2Command") {
          counters.listCalls++;
          const prefix = String(input["Prefix"] ?? "");
          const delimiter = input["Delimiter"] ? String(input["Delimiter"]) : "";

          if (!delimiter) {
            const contents: Array<{ Key: string; Size: number; LastModified: Date }> = [];

            for (const [Key, rec] of store.entries()) {
              if (!prefix || Key.startsWith(prefix)) {
                contents.push({
                  Key,
                  Size: rec.body.byteLength,
                  LastModified: rec.lastModified,
                });
              }
            }

            return { CommonPrefixes: [], Contents: contents, IsTruncated: false };
          }

          const commonSet = new Set<string>();
          const contents: Array<{ Key: string; Size: number; LastModified: Date }> = [];

          for (const [Key, rec] of store.entries()) {
            if (prefix && !Key.startsWith(prefix)) continue;

            const rest = Key.slice(prefix.length);
            const slashIdx = rest.indexOf("/");

            if (slashIdx !== -1) {
              commonSet.add(`${prefix}${rest.slice(0, slashIdx + 1)}`);
            } else {
              contents.push({
                Key,
                Size: rec.body.byteLength,
                LastModified: rec.lastModified,
              });
            }
          }

          const commonPrefixes: Array<{ Prefix: string }> = [];

          for (const p of commonSet) {
            commonPrefixes.push({ Prefix: p });
          }

          return { CommonPrefixes: commonPrefixes, Contents: contents, IsTruncated: false };
        }

        return {};
      }),
    );

    const app = createApp({ env, dbHandle, auth, crypto, clientPool, storageCache, staticDir });

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Admin",
        email: "admin@example.com",
        password: "KovaAdmin#2026!",
      }),
    });

    const adminCookie = setupRes.headers.get("set-cookie")!;

    const connRes = await app.request("/api/connections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "assets-r2",
        provider: "cloudflare-r2",
        region: "auto",
        proxyMode: true,
        accessKeyId: "AKIA1234",
        secretAccessKey: "SECRET1234",
      }),
    });

    const { connection } = await readJson<{ connection: { id: string } }>(connRes);

    return {
      app,
      dbHandle,
      store,
      counters,
      putBodyKinds,
      adminCookie,
      connectionId: connection.id,
    };
  }

  it("sets immutable caching on hashed assets, no-cache on SPA HTML, and compresses non-binary responses", async () => {
    const { app, store, adminCookie, connectionId } = await bootHarness();

    const assetRes = await app.request("/assets/index-test.js", {
      headers: { "accept-encoding": "gzip" },
    });

    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(assetRes.headers.get("content-encoding")).toBe("gzip");

    const htmlRes = await app.request("/", {
      headers: { "accept-encoding": "gzip" },
    });

    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("cache-control")).toBe("no-cache, must-revalidate");
    expect(htmlRes.headers.get("content-encoding")).toBe("gzip");

    const spaRouteRes = await app.request("/settings/profile", {
      headers: { "accept-encoding": "gzip" },
    });

    expect(spaRouteRes.status).toBe(200);
    expect(spaRouteRes.headers.get("cache-control")).toBe("no-cache, must-revalidate");
    expect(spaRouteRes.headers.get("content-encoding")).toBe("gzip");

    store.set("large.txt", {
      body: new TextEncoder().encode("x".repeat(2048)),
      contentType: "text/plain",
      lastModified: new Date("2026-07-01T00:00:00Z"),
    });

    const proxyRes = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=large.txt`,
      { headers: { cookie: adminCookie, "accept-encoding": "gzip" } },
    );

    expect(proxyRes.status).toBe(200);
    expect(proxyRes.headers.get("content-encoding")).toBeNull();

    for (let i = 0; i < 25; i++) {
      store.set(`bulk/file-${i}.txt`, {
        body: new Uint8Array(64),
        contentType: "text/plain",
        lastModified: new Date("2026-07-01T00:00:00Z"),
      });
    }

    const listRes = await app.request(
      `/api/objects?connectionId=${connectionId}&bucket=assets&prefix=bulk%2F`,
      { headers: { cookie: adminCookie, "accept-encoding": "gzip" } },
    );

    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("content-encoding")).toBe("gzip");
  });

  it("computes prefixStats via single GROUP BY query, reuses cached stats, and invalidates caches on reindex and index clear", async () => {
    const { app, store, counters, adminCookie, connectionId } = await bootHarness();

    store.set("examples/images/a.png", {
      body: new Uint8Array(512),
      contentType: "image/png",
      lastModified: new Date("2026-07-01T00:00:00Z"),
    });
    store.set("examples/images/b.jpg", {
      body: new Uint8Array(1024),
      contentType: "image/jpeg",
      lastModified: new Date("2026-07-03T00:00:00Z"),
    });
    store.set("examples/docs/readme.md", {
      body: new Uint8Array(256),
      contentType: "text/markdown",
      lastModified: new Date("2026-07-02T00:00:00Z"),
    });
    store.set("other/sub.txt", {
      body: new Uint8Array(128),
      contentType: "text/plain",
      lastModified: new Date("2026-07-04T00:00:00Z"),
    });

    const reindexRes = await app.request(`/api/buckets/${connectionId}/assets/reindex?wait=1`, {
      method: "POST",
      headers: { cookie: adminCookie },
    });

    expect(reindexRes.status).toBe(200);
    const reindexJson = await readJson<{ indexedCount: number }>(reindexRes);
    expect(reindexJson.indexedCount).toBe(4);

    const callsBeforeRoot = counters.listCalls;

    const rootListRes = await app.request(
      `/api/objects?connectionId=${connectionId}&bucket=assets`,
      {
        headers: { cookie: adminCookie },
      },
    );

    expect(rootListRes.status).toBe(200);
    expect(counters.listCalls).toBe(callsBeforeRoot + 1);

    const rootJson = await readJson<{
      prefixes: string[];
      prefixStats: Record<string, { count: number; size: number; lastModified: string | null }>;
    }>(rootListRes);

    expect(rootJson.prefixStats["examples/"]?.count).toBe(3);
    expect(rootJson.prefixStats["examples/"]?.size).toBe(1792);
    expect(rootJson.prefixStats["examples/"]?.lastModified).toBe("2026-07-03T00:00:00.000Z");
    expect(rootJson.prefixStats["other/"]?.count).toBe(1);
    expect(rootJson.prefixStats["other/"]?.size).toBe(128);

    // Cached page hit returns cached prefixStats without issuing another S3 ListObjectsV2 call
    const cachedRootRes = await app.request(
      `/api/objects?connectionId=${connectionId}&bucket=assets`,
      { headers: { cookie: adminCookie } },
    );

    expect(cachedRootRes.status).toBe(200);
    expect(counters.listCalls).toBe(callsBeforeRoot + 1);

    // Nested prefix grouping
    const nestedRes = await app.request(
      `/api/objects?connectionId=${connectionId}&bucket=assets&prefix=examples%2F`,
      { headers: { cookie: adminCookie } },
    );

    const nestedJson = await readJson<{
      prefixStats: Record<string, { count: number; size: number }>;
    }>(nestedRes);

    expect(nestedJson.prefixStats["examples/images/"]?.count).toBe(2);
    expect(nestedJson.prefixStats["examples/images/"]?.size).toBe(1536);
    expect(nestedJson.prefixStats["examples/docs/"]?.count).toBe(1);
    expect(nestedJson.prefixStats["examples/docs/"]?.size).toBe(256);

    // Clearing search index invalidates cached object pages so stale folder counts aren't served
    const clearRes = await app.request(`/api/search/indexes/${connectionId}/assets`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });

    expect(clearRes.status).toBe(200);

    const afterClearRes = await app.request(
      `/api/objects?connectionId=${connectionId}&bucket=assets`,
      { headers: { cookie: adminCookie } },
    );

    const afterClearJson = await readJson<{
      prefixStats: Record<string, { count: number; size: number }>;
    }>(afterClearRes);

    expect(afterClearJson.prefixStats["examples/"]).toBeUndefined();
  });

  it("creates composite RBAC index, streams large proxy uploads, and filters activity logs in SQL", async () => {
    const { app, dbHandle, putBodyKinds, adminCookie, connectionId } = await bootHarness();

    const idxRows = await dbHandle.db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'conn_perms_user_conn_idx'`,
    );

    expect(idxRows).toHaveLength(1);

    // Small upload stays buffered as Uint8Array
    const smallPut = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=small.txt`,
      {
        method: "PUT",
        headers: { cookie: adminCookie, "content-type": "text/plain" },
        body: new Uint8Array([1, 2, 3, 4]),
      },
    );

    expect(smallPut.status).toBe(200);
    expect(putBodyKinds[0]).toBe("uint8array");

    // Large upload (> 4 MiB with known Content-Length) streams request body directly
    const largeBytes = new Uint8Array(4 * 1024 * 1024 + 64);

    const largePut = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=large.bin`,
      {
        method: "PUT",
        headers: {
          cookie: adminCookie,
          "content-type": "application/octet-stream",
          "content-length": String(largeBytes.byteLength),
        },
        body: largeBytes,
      },
    );

    expect(largePut.status).toBe(200);
    expect(putBodyKinds[1]).toBe("stream");

    // Activity SQL category/status filtering + preserved availableActions
    const folderCreateRes = await app.request("/api/objects/folder", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ connectionId, bucket: "assets", prefix: "folder-a/" }),
    });

    expect(folderCreateRes.status).toBe(201);

    const filteredRes = await app.request(
      "/api/activity?category=object&status=ok&action=object.upload",
      { headers: { cookie: adminCookie } },
    );

    expect(filteredRes.status).toBe(200);

    const filteredJson = await readJson<{
      items: Array<{ category: string; action: string; status: string }>;
      availableActions: string[];
    }>(filteredRes);

    expect(filteredJson.items.length).toBe(2);
    expect(filteredJson.items.every((item) => item.action === "object.upload")).toBe(true);
    expect(filteredJson.availableActions).toContain("object.upload");
    expect(filteredJson.availableActions).toContain("object.folder_create");
  });

  it("serves Brotli precompressed SPA/assets with ETag 304, conditional proxy 304, filtered connections pagination, batched member shares, and cached audit policy", async () => {
    const { app, dbHandle, store, adminCookie, connectionId } = await bootHarness();

    const assetBrRes = await app.request("/assets/index-test.js", {
      headers: { "accept-encoding": "br, gzip" },
    });

    expect(assetBrRes.status).toBe(200);
    expect(assetBrRes.headers.get("content-encoding")).toBe("br");
    expect(assetBrRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(assetBrRes.headers.get("vary")).toBe("Accept-Encoding");

    const assetBody = brotliDecompressSync(new Uint8Array(await assetBrRes.arrayBuffer()));
    expect(new TextDecoder().decode(assetBody)).toContain("kovaPayload");

    const htmlBrRes = await app.request("/", {
      headers: { "accept-encoding": "br, gzip" },
    });

    expect(htmlBrRes.status).toBe(200);
    expect(htmlBrRes.headers.get("content-encoding")).toBe("br");
    expect(htmlBrRes.headers.get("cache-control")).toBe("no-cache, must-revalidate");
    expect(htmlBrRes.headers.get("vary")).toBe("Accept-Encoding");

    const htmlEtag = htmlBrRes.headers.get("etag");
    expect(htmlEtag).toBeTruthy();

    const htmlBody = brotliDecompressSync(new Uint8Array(await htmlBrRes.arrayBuffer()));
    expect(new TextDecoder().decode(htmlBody)).toContain("Kova");

    const htmlNotModifiedRes = await app.request("/", {
      headers: { "if-none-match": htmlEtag! },
    });

    expect(htmlNotModifiedRes.status).toBe(304);

    store.set("cached.txt", {
      body: new TextEncoder().encode("cached-content"),
      contentType: "text/plain",
      lastModified: new Date("2026-07-01T00:00:00Z"),
    });

    const firstProxyRes = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=cached.txt`,
      { headers: { cookie: adminCookie } },
    );

    expect(firstProxyRes.status).toBe(200);
    expect(firstProxyRes.headers.get("cache-control")).toBe("private, no-cache");
    expect(firstProxyRes.headers.get("etag")).toBe('"etag-1"');

    const conditionalProxyRes = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=cached.txt`,
      { headers: { cookie: adminCookie, "if-none-match": '"etag-1"' } },
    );

    expect(conditionalProxyRes.status).toBe(304);
    expect(conditionalProxyRes.headers.get("cache-control")).toBe("private, no-cache");

    const secondConnRes = await app.request("/api/connections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "backup-s3",
        provider: "aws-s3",
        region: "us-east-1",
        proxyMode: false,
        accessKeyId: "AKIA5678",
        secretAccessKey: "SECRET5678",
      }),
    });

    expect(secondConnRes.status).toBe(201);

    const connPageRes = await app.request(
      "/api/connections?provider=cloudflare-r2&q=assets&page=1&pageSize=1",
      { headers: { cookie: adminCookie } },
    );

    expect(connPageRes.status).toBe(200);

    const connPageJson = await readJson<{
      connections: Array<{ name: string; provider: string }>;
      pagination: { total: number; totalPages: number };
    }>(connPageRes);

    expect(connPageJson.pagination.total).toBe(1);
    expect(connPageJson.connections).toHaveLength(1);
    expect(connPageJson.connections[0]?.name).toBe("assets-r2");

    // Batched member GET /api/shares filtering
    for (const sharePrefix of ["allowed/", "readonly/admin/", "secret/"]) {
      const created = await app.request("/api/shares", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          connectionId,
          bucket: "assets",
          prefix: sharePrefix,
          mode: "download",
        }),
      });

      expect(created.status).toBe(201);
    }

    const memberCreate = await app.request("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "Member",
        email: "member@example.com",
        role: "member",
        password: "MemberPass#2026!",
        mustChangePassword: false,
        scopes: [
          {
            connectionId,
            bucket: "assets",
            prefix: "allowed/",
            permissions: ["shares:manage", "objects:delete"],
          },
          {
            connectionId,
            bucket: "assets",
            prefix: "readonly/",
            permissions: ["shares:manage", "objects:read"],
          },
        ],
      }),
    });

    expect(memberCreate.status).toBe(201);

    const memberLogin = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "member@example.com",
        password: "MemberPass#2026!",
      }),
    });

    expect(memberLogin.status).toBe(200);
    const memberCookie = memberLogin.headers.get("set-cookie")!;

    const memberOwnShare = await app.request("/api/shares", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({
        connectionId,
        bucket: "assets",
        prefix: "readonly/own/",
        mode: "download",
      }),
    });

    expect(memberOwnShare.status).toBe(201);

    const memberSharesRes = await app.request("/api/shares", {
      headers: { cookie: memberCookie },
    });

    expect(memberSharesRes.status).toBe(200);

    const memberSharesJson = await readJson<{
      shares: Array<{ prefix: string }>;
    }>(memberSharesRes);

    const visiblePrefixes = memberSharesJson.shares.map((s) => s.prefix).sort();
    expect(visiblePrefixes).toEqual(["allowed/", "readonly/own/"]);

    // Audit policy cache + PATCH invalidation
    const patchRes1 = await app.request("/api/settings/activity", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        retentionDays: 45,
        trackDirectDownloads: true,
        webhookUrl: null,
      }),
    });

    expect(patchRes1.status).toBe(200);
    expect((await getAuditPolicy(dbHandle.db)).retentionDays).toBe(45);

    const [settingRow] = await dbHandle.db.select().from(appSettings).limit(1);
    expect(settingRow).toBeDefined();

    await dbHandle.db.delete(appSettings).where(eq(appSettings.key, settingRow!.key));
    expect((await getAuditPolicy(dbHandle.db)).retentionDays).toBe(45);

    const patchRes2 = await app.request("/api/settings/activity", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        retentionDays: 30,
        trackDirectDownloads: false,
        webhookUrl: null,
      }),
    });

    expect(patchRes2.status).toBe(200);

    const updatedPolicy = await getAuditPolicy(dbHandle.db);
    expect(updatedPolicy.retentionDays).toBe(30);
    expect(updatedPolicy.trackDirectDownloads).toBe(false);
  });
});
