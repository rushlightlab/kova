import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import type { S3Client, S3ClientConfig } from "@aws-sdk/client-s3";
import { PROVIDER_KINDS, PROVIDER_PRESETS } from "@kova/shared";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { getEnv } from "../src/env";
import { S3ClientPool } from "../src/storage/client-pool";
import { MAX_ICON_BYTES, validateConnectionIcon } from "../src/storage/icons";

const TEST_KEY = randomBytes(32).toString("hex");

// Minimal valid 1x1 PNG bytes
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);

// Minimal RIFF...WEBP header
const TINY_WEBP = Buffer.from("RIFF\x12\x00\x00\x00WEBPVP8 ", "binary");

function makeMockS3Factory(
  handler: (
    commandName: string,
    input: Record<string, unknown>,
    config: S3ClientConfig,
  ) => Promise<unknown>,
) {
  return (config: S3ClientConfig) =>
    ({
      send: async (cmd: { constructor: { name: string }; input: Record<string, unknown> }) => {
        return handler(cmd.constructor.name, cmd.input ?? {}, config);
      },
      destroy: () => {},
    }) as unknown as S3Client;
}

describe("Provider presets & Connection icon validation", () => {
  it("configures all 10 provider presets with WHEN_REQUIRED checksums", () => {
    const crypto = createSecretCrypto(TEST_KEY);
    const pool = new S3ClientPool(crypto);

    expect(PROVIDER_KINDS.length).toBe(10);
    for (const kind of PROVIDER_KINDS) {
      const preset = PROVIDER_PRESETS[kind];
      const cfg = pool.buildConfig({
        provider: kind,
        accessKeyId: "AKIA1234",
        secretAccessKey: "SECRET1234",
      });
      expect(cfg.requestChecksumCalculation).toBe("WHEN_REQUIRED");
      expect(cfg.region).toBe(preset.defaultRegion);
      expect(cfg.forcePathStyle).toBe(preset.forcePathStyle);
    }
  });

  it("accepts PNG & WebP icons <= 64 KB and rejects SVG or oversized files", () => {
    const png = validateConnectionIcon(TINY_PNG);
    expect(png.mimeType).toBe("image/png");
    expect(png.hash.length).toBe(8);

    const webp = validateConnectionIcon(TINY_WEBP);
    expect(webp.mimeType).toBe("image/webp");

    expect(() =>
      validateConnectionIcon(Buffer.from("<svg><script>alert(1)</script></svg>")),
    ).toThrow();

    expect(() => validateConnectionIcon(Buffer.alloc(MAX_ICON_BYTES + 1, 0x89))).toThrow();
  });
});

describe("Phase 2 Connections, Probing, Avatars, Buckets & Caching", () => {
  let dbHandle: DatabaseHandle | null = null;

  afterEach(async () => {
    if (dbHandle) {
      await dbHandle.close();
      dbHandle = null;
    }
  });

  it("handles Connections CRUD, capability probe, avatars, LRU bucket cache, and CreateBucket self-learning", async () => {
    const env = getEnv({
      NODE_ENV: "test",
      KOVA_ENCRYPTION_KEY: TEST_KEY,
      KOVA_BASE_URL: "https://kova.example.com",
      KOVA_DB_PATH: ":memory:",
      KOVA_ALLOW_PRIVATE_ENDPOINTS: "false",
    });

    dbHandle = createDatabase(env);
    await runAutoMigrations(dbHandle);
    const auth = createAuth(dbHandle.db, env);
    const crypto = createSecretCrypto(TEST_KEY);
    const storageCache = new StorageCache();

    let listBucketsCalls = 0;
    let createBucketShouldDeny = false;
    let lastCreateInput: Record<string, unknown> | null = null;
    let corsPutCalled = false;

    const clientPool = new S3ClientPool(
      crypto,
      makeMockS3Factory(async (cmdName, input) => {
        if (cmdName === "ListBucketsCommand") {
          listBucketsCalls++;
          return {
            Buckets: [
              { Name: "assets", CreationDate: new Date("2026-01-01T00:00:00Z") },
              { Name: "backups", CreationDate: new Date("2026-02-01T00:00:00Z") },
            ],
          };
        }
        if (cmdName === "ListObjectsV2Command") {
          return { Contents: [], CommonPrefixes: [], IsTruncated: false };
        }
        if (cmdName === "GetBucketCorsCommand") {
          const err = new Error("No CORS") as Error & {
            Code: string;
            $metadata: { httpStatusCode: number };
          };
          err.Code = "NoSuchCORSConfiguration";
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        if (cmdName === "CreateBucketCommand") {
          lastCreateInput = input;
          if (createBucketShouldDeny) {
            const err = new Error("Access Denied") as Error & {
              Code: string;
              $metadata: { httpStatusCode: number };
            };
            err.Code = "AccessDenied";
            err.$metadata = { httpStatusCode: 403 };
            throw err;
          }
          return {};
        }
        if (cmdName === "PutBucketCorsCommand") {
          corsPutCalled = true;
          return {};
        }
        if (cmdName === "DeleteBucketCommand") {
          return {};
        }
        if (cmdName === "ListMultipartUploadsCommand") {
          return {
            Uploads: [{ Key: "big.zip", UploadId: "up-1" }],
            IsTruncated: false,
          };
        }
        if (cmdName === "AbortMultipartUploadCommand") {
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

    // Bootstrap Admin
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

    // 1. SSRF blocks private endpoint when KOVA_ALLOW_PRIVATE_ENDPOINTS=false
    const blockedConn = await app.request("/api/connections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "Local MinIO",
        provider: "minio",
        endpoint: "http://127.0.0.1:9000",
        region: "us-east-1",
        accessKeyId: "minioadmin",
        secretAccessKey: "minioadmin",
      }),
    });
    expect(blockedConn.status).toBe(400);

    // 2. Create Cloudflare R2 connection (credentials encrypted + masked in response)
    const createRes = await app.request("/api/connections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "prod-r2",
        provider: "cloudflare-r2",
        region: "auto",
        accessKeyId: "R2ACCESSKEY9876",
        secretAccessKey: "R2SUPERSECRETVALUE",
      }),
    });
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      connection: { id: string; accessKeyPreview: string; secretAccessKey?: string };
    };
    const connId = createdJson.connection.id;
    expect(createdJson.connection.accessKeyPreview).toBe("••••9876");
    expect(createdJson.connection.secretAccessKey).toBeUndefined();

    // 3. Non-destructive capability probe persists capabilities_json
    const testRes = await app.request(`/api/connections/${connId}/test`, {
      method: "POST",
      headers: { cookie },
    });
    expect(testRes.status).toBe(200);
    const probeJson = (await testRes.json()) as {
      ok: boolean;
      corsConfigured: boolean;
      capabilities: {
        listBuckets: boolean;
        readObjects: boolean;
        manageCors: boolean;
        createBuckets: string;
      };
    };
    expect(probeJson.ok).toBe(true);
    expect(probeJson.capabilities.listBuckets).toBe(true);
    expect(probeJson.capabilities.readObjects).toBe(true);
    expect(probeJson.capabilities.manageCors).toBe(true);
    expect(probeJson.corsConfigured).toBe(false);

    // 4. Upload PNG avatar & fetch with immutable cache header; reject SVG
    const badIcon = await app.request(`/api/connections/${connId}/icon`, {
      method: "PUT",
      headers: { cookie, "content-type": "image/svg+xml" },
      body: "<svg></svg>",
    });
    expect(badIcon.status).toBe(400);

    const goodIcon = await app.request(`/api/connections/${connId}/icon`, {
      method: "PUT",
      headers: { cookie, "content-type": "image/png" },
      body: TINY_PNG,
    });
    expect(goodIcon.status).toBe(200);
    const iconJson = (await goodIcon.json()) as { hash: string; url: string };

    const fetchedIcon = await app.request(iconJson.url, {
      headers: { cookie },
    });
    expect(fetchedIcon.status).toBe(200);
    expect(fetchedIcon.headers.get("content-type")).toBe("image/png");
    expect(fetchedIcon.headers.get("cache-control")).toContain("immutable");

    // 5. ListBuckets uses LRU cache (second call does not re-hit S3; refresh=1 does)
    const callsBefore = listBucketsCalls;
    const b1 = await app.request(`/api/buckets?connectionId=${connId}`, {
      headers: { cookie },
    });
    expect(b1.status).toBe(200);
    expect(listBucketsCalls).toBe(callsBefore + 1);

    const b2 = await app.request(`/api/buckets?connectionId=${connId}`, {
      headers: { cookie },
    });
    expect(b2.status).toBe(200);
    expect(listBucketsCalls).toBe(callsBefore + 1); // cached!

    await app.request(`/api/buckets?connectionId=${connId}&refresh=1`, {
      headers: { cookie },
    });
    expect(listBucketsCalls).toBe(callsBefore + 2); // bypassed cache

    // 6. CreateBucket omits LocationConstraint on R2 and auto-applies CORS
    const createBucketRes = await app.request("/api/buckets", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connId,
        bucket: "new-media-2026",
        configureCors: true,
      }),
    });
    expect(createBucketRes.status).toBe(201);
    expect(lastCreateInput?.["CreateBucketConfiguration"]).toBeUndefined();
    expect(corsPutCalled).toBe(true);

    // 7. Runtime self-learning on CreateBucket 403 AccessDenied
    createBucketShouldDeny = true;
    const deniedBucketRes = await app.request("/api/buckets", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        connectionId: connId,
        bucket: "denied-bucket",
      }),
    });
    expect(deniedBucketRes.status).toBe(403);
    const deniedJson = (await deniedBucketRes.json()) as { hint?: string };
    expect(deniedJson.hint).toContain("Admin Read & Write");

    // Verify capabilities_json learned createBuckets = "no"
    const listConns = (await (
      await app.request("/api/connections", { headers: { cookie } })
    ).json()) as {
      connections: Array<{ id: string; capabilities: { createBuckets: string } }>;
    };
    const updatedConn = listConns.connections.find((c) => c.id === connId);
    expect(updatedConn?.capabilities.createBuckets).toBe("no");

    // 8. Orphaned multipart cleanup
    const cleanupRes = await app.request(`/api/buckets/${connId}/assets/cleanup-multipart`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ olderThanHours: 0 }),
    });
    expect(cleanupRes.status).toBe(200);
    const cleanupJson = (await cleanupRes.json()) as { aborted: number; failed: number };
    expect(cleanupJson.aborted).toBe(1);
    expect(cleanupJson.failed).toBe(0);
  });
});
