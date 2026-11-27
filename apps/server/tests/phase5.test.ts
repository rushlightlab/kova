import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import type { S3Client, S3ClientConfig } from "@aws-sdk/client-s3";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { getEnv } from "../src/env";
import { S3ClientPool } from "../src/storage/client-pool";

const TEST_KEY = randomBytes(32).toString("hex");

function makeMockS3Factory(
  handler: (cmdName: string, input: Record<string, unknown>) => Promise<unknown>,
) {
  return (_config: S3ClientConfig) =>
    ({
      send: async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) =>
        handler(cmd.constructor.name, cmd.input ?? {}),
      destroy: () => {},
    }) as unknown as S3Client;
}

describe("Phase 5 Head, ETag Conflict Edit, Metadata & FTS5 Bucket Reindex", () => {
  let dbHandle: DatabaseHandle | null = null;

  afterEach(async () => {
    if (dbHandle) {
      await dbHandle.close();
      dbHandle = null;
    }
  });

  it("handles HEAD metadata, 412 ETAG_CONFLICT guard, metadata replace, and full bucket FTS5 reindex", async () => {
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

    let currentEtag = '"etag-v1"';
    let lastCopyInput: Record<string, unknown> | null = null;

    const clientPool = new S3ClientPool(
      crypto,
      makeMockS3Factory(async (cmdName, input) => {
        if (cmdName === "HeadObjectCommand") {
          return {
            ContentLength: 42,
            ContentType: "application/json",
            ETag: currentEtag,
            LastModified: new Date("2026-06-01T00:00:00Z"),
            CacheControl: "max-age=60",
            Metadata: { owner: "rushlight" },
          };
        }
        if (cmdName === "PutObjectCommand") {
          currentEtag = '"etag-v2"';
          return { ETag: currentEtag };
        }
        if (cmdName === "CopyObjectCommand") {
          lastCopyInput = input;
          return {};
        }
        if (cmdName === "ListObjectsV2Command") {
          return {
            Contents: [
              { Key: "config/app.json", Size: 42, ETag: '"etag-v2"' },
              { Key: "docs/architecture-spec.md", Size: 2048, ETag: '"etag-md"' },
            ],
            IsTruncated: false,
          };
        }
        return {};
      }),
    );

    const app = createApp({ env, dbHandle, auth, crypto, clientPool, storageCache });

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
    const { connection } = (await connRes.json()) as { connection: { id: string } };

    // 1. HEAD object metadata
    const headRes = await app.request(
      `/api/objects/head?connectionId=${connection.id}&bucket=assets&key=config/app.json`,
      { headers: { cookie } },
    );
    expect(headRes.status).toBe(200);
    const headJson = (await headRes.json()) as {
      etag: string;
      contentType: string;
      metadata: Record<string, string>;
    };
    expect(headJson.etag).toBe('"etag-v1"');
    expect(headJson.metadata.owner).toBe("rushlight");

    // 2. Stale If-Match returns 412 ETAG_CONFLICT
    const conflictRes = await app.request("/api/objects/content", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        key: "config/app.json",
        content: '{"ok":true}',
        contentType: "application/json",
        ifMatch: '"etag-stale"',
      }),
    });
    expect(conflictRes.status).toBe(412);

    // 3. Matching If-Match succeeds and returns new ETag
    const saveRes = await app.request("/api/objects/content", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        key: "config/app.json",
        content: '{"ok":true}',
        contentType: "application/json",
        ifMatch: '"etag-v1"',
      }),
    });
    expect(saveRes.status).toBe(200);
    const saveJson = (await saveRes.json()) as { etag: string };
    expect(saveJson.etag).toBe('"etag-v2"');

    // 4. Metadata update uses CopyObject with MetadataDirective: REPLACE
    const metaRes = await app.request("/api/objects/metadata", {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        key: "config/app.json",
        contentType: "application/json",
        cacheControl: "public, max-age=3600",
        metadata: { env: "prod" },
      }),
    });
    expect(metaRes.status).toBe(200);
    expect((lastCopyInput as Record<string, unknown> | null)?.["MetadataDirective"]).toBe(
      "REPLACE",
    );

    // 5. Full bucket FTS5 reindex + status + search
    const reindexRes = await app.request(`/api/buckets/${connection.id}/assets/reindex`, {
      method: "POST",
      headers: { cookie },
    });
    expect(reindexRes.status).toBe(200);
    const reindexJson = (await reindexRes.json()) as { indexedCount: number };
    expect(reindexJson.indexedCount).toBe(2);

    const statusRes = await app.request(`/api/buckets/${connection.id}/assets/index-status`, {
      headers: { cookie },
    });
    const statusJson = (await statusRes.json()) as { indexedCount: number };
    expect(statusJson.indexedCount).toBe(2);

    const searchRes = await app.request("/api/search?q=architecture", {
      headers: { cookie },
    });
    const searchJson = (await searchRes.json()) as { hits: Array<{ key: string }> };
    expect(searchJson.hits.length).toBe(1);
    expect(searchJson.hits[0]?.key).toBe("docs/architecture-spec.md");
  });
});
