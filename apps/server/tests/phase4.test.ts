import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { activityLogs } from "../src/db/schema";
import { getEnv } from "../src/env";
import { S3ClientPool } from "../src/storage/client-pool";
import { makeMockS3Factory, readJson } from "./test-helpers";

const TEST_KEY = randomBytes(32).toString("hex");

describe("Phase 4 Objects, Multipart, Batched Delete, Bookmarks & FTS5 Search", () => {
  let dbHandle: DatabaseHandle | null = null;

  afterEach(async () => {
    if (dbHandle) {
      await dbHandle.close();
      dbHandle = null;
    }
  });

  it("handles list cache, confirm -> FTS5 + audit, multipart lifecycle, 1000-key batched delete, bookmarks, and search", async () => {
    const env = getEnv({
      NODE_ENV: "test",
      KOVA_ENCRYPTION_KEY: TEST_KEY,
      KOVA_BASE_URL: "https://kova.example.com",
      KOVA_DB_PATH: ":memory:",
    });

    dbHandle = createDatabase(env);
    await runAutoMigrations(dbHandle);
    const auth = createAuth(dbHandle.db, env);
    const crypto = createSecretCrypto(TEST_KEY);
    const storageCache = new StorageCache();

    let listCalls = 0;
    const deleteBatchSizes: number[] = [];
    let abortedUploadId: string | null = null;

    const clientPool = new S3ClientPool(
      crypto,
      makeMockS3Factory(async (cmdName, input) => {
        if (cmdName === "ListObjectsV2Command") {
          listCalls++;

          if (input["Prefix"] === "bulk/") {
            // Return 1,250 keys to verify sequential 1,000-key batching
            const contents = Array.from({ length: 1250 }, (_, i) => ({
              Key: `bulk/file-${i}.txt`,
              Size: 10,
            }));

            return { Contents: contents, IsTruncated: false };
          }

          return {
            CommonPrefixes: [{ Prefix: "invoices/" }],
            Contents: [
              {
                Key: "hello.txt",
                Size: 5,
                ETag: '"etag1"',
                LastModified: new Date("2026-05-01T00:00:00Z"),
              },
            ],
            IsTruncated: false,
          };
        }

        if (cmdName === "CreateMultipartUploadCommand") {
          return { UploadId: "mp-123" };
        }

        if (cmdName === "CompleteMultipartUploadCommand") {
          return { ETag: '"mp-etag"' };
        }

        if (cmdName === "AbortMultipartUploadCommand") {
          abortedUploadId = String(input["UploadId"]);

          return {};
        }

        if (cmdName === "DeleteObjectsCommand") {
          // SAFETY: DeleteObjectsCommand input always carries Delete.Objects in this test fixture.
          const del = input["Delete"] as { Objects?: Array<{ Key: string }> } | undefined;
          const objs = del?.Objects ?? [];
          deleteBatchSizes.push(objs.length);

          return { Deleted: objs, Errors: [] };
        }

        if (cmdName === "PutObjectCommand") {
          return { ETag: '"folder-etag"' };
        }

        if (cmdName === "CopyObjectCommand") {
          return {};
        }

        if (cmdName === "HeadObjectCommand") {
          return { ContentLength: 1024, ETag: '"copied-etag"' };
        }

        if (cmdName === "DeleteObjectCommand") {
          return {};
        }

        return {};
      }),
    );

    const app = createApp({
      env,
      dbHandle,
      auth,
      crypto,
      clientPool,
      storageCache,
    });

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Abraham",
        email: "abraham@rushlightlab.com",
        password: "KovaAdmin#2026!",
      }),
    });

    const cookie = setupRes.headers.get("set-cookie")!;

    const connRes = await app.request("/api/connections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "prod-r2",
        provider: "cloudflare-r2",
        region: "auto",
        accessKeyId: "AKIA1234",
        secretAccessKey: "SECRET1234",
      }),
    });

    const { connection } = await readJson<{ connection: { id: string } }>(connRes);

    // 1. Cached ListObjectsV2
    const l1 = await app.request(`/api/objects?connectionId=${connection.id}&bucket=assets`, {
      headers: { cookie },
    });

    expect(l1.status).toBe(200);
    expect(listCalls).toBe(1);

    await app.request(`/api/objects?connectionId=${connection.id}&bucket=assets`, {
      headers: { cookie },
    });
    expect(listCalls).toBe(1); // served from LRU cache

    // 2. Post-PUT /confirm updates FTS5 index & logs activity
    const confirmRes = await app.request("/api/objects/confirm", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        key: "invoices/q4-quarterly-report.pdf",
        size: 4096,
        etag: '"etag-pdf"',
      }),
    });

    expect(confirmRes.status).toBe(200);

    // Search via FTS5 trigram
    const searchRes = await app.request("/api/search?q=quarterly", {
      headers: { cookie },
    });

    expect(searchRes.status).toBe(200);
    const searchJson = await readJson<{ hits: Array<{ key: string }> }>(searchRes);
    expect(searchJson.hits.length).toBe(1);
    expect(searchJson.hits[0]?.key).toBe("invoices/q4-quarterly-report.pdf");

    // 3. Multipart create -> complete -> abort (via text/plain sendBeacon)
    const mpCreate = await app.request("/api/multipart/create", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        key: "videos/demo.mp4",
        contentType: "video/mp4",
      }),
    });

    expect(mpCreate.status).toBe(201);

    const mpComplete = await app.request("/api/multipart/complete", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        key: "videos/demo.mp4",
        uploadId: "mp-123",
        size: 15_000_000,
        parts: [
          { partNumber: 1, etag: '"p1"' },
          { partNumber: 2, etag: '"p2"' },
        ],
      }),
    });

    expect(mpComplete.status).toBe(200);

    const mpAbort = await app.request("/api/multipart/abort", {
      method: "POST",
      headers: { "content-type": "text/plain", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        key: "videos/aborted.mp4",
        uploadId: "mp-abort-9",
      }),
    });

    expect(mpAbort.status).toBe(200);
    expect<string | null>(abortedUploadId).toBe("mp-abort-9");

    // 4. Recursive folder delete batches 1,250 keys into [1000, 250]
    const delRes = await app.request("/api/objects/delete", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        prefixes: ["bulk/"],
      }),
    });

    expect(delRes.status).toBe(200);
    const delJson = await readJson<{ deleted: number; failed: number }>(delRes);
    expect(delJson.deleted).toBe(1250);
    expect(deleteBatchSizes).toEqual([1000, 250]);

    // 5. Bookmarks CRUD
    const bmCreate = await app.request("/api/bookmarks", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        prefix: "invoices/",
        label: "Invoices",
      }),
    });

    expect(bmCreate.status).toBe(201);
    const { bookmark } = await readJson<{ bookmark: { id: string } }>(bmCreate);

    // Duplicate POST updates label idempotently instead of inserting a second row
    const bmDuplicate = await app.request("/api/bookmarks", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        prefix: "invoices/",
        label: "Client Invoices",
      }),
    });

    expect(bmDuplicate.status).toBe(200);
    const bmDupJson = await readJson<{ bookmark: { id: string; label: string } }>(bmDuplicate);
    expect(bmDupJson.bookmark.id).toBe(bookmark.id);
    expect(bmDupJson.bookmark.label).toBe("Client Invoices");

    const bmList = await readJson<{ bookmarks: Array<{ id: string }> }>(
      await app.request("/api/bookmarks", { headers: { cookie } }),
    );

    expect(bmList.bookmarks.length).toBe(1);

    // PATCH /api/bookmarks/:id renames and validates label
    const bmRenameEmpty = await app.request(`/api/bookmarks/${bookmark.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ label: "   " }),
    });

    expect(bmRenameEmpty.status).toBe(400);

    const bmRename = await app.request(`/api/bookmarks/${bookmark.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ label: "Invoices 2026" }),
    });

    expect(bmRename.status).toBe(200);
    const bmRenamedJson = await readJson<{ bookmark: { label: string } }>(bmRename);
    expect(bmRenamedJson.bookmark.label).toBe("Invoices 2026");

    const bmMissingPatch = await app.request("/api/bookmarks/nonexistent-id", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ label: "Nope" }),
    });

    expect(bmMissingPatch.status).toBe(404);

    await app.request(`/api/bookmarks/${bookmark.id}`, {
      method: "DELETE",
      headers: { cookie },
    });

    // Verify activity logs recorded uploads & delete
    const logs = await dbHandle.db.select().from(activityLogs);
    expect(logs.length).toBeGreaterThanOrEqual(3);
  });
});
