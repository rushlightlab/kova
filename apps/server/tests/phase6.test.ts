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
import { sanitizeShareSubPath } from "../src/routes/shares";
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

describe("Phase 6 RBAC Users, Scoped Shares & Audit Activity Log", () => {
  let dbHandle: DatabaseHandle | null = null;

  afterEach(async () => {
    if (dbHandle) {
      await dbHandle.close();
      dbHandle = null;
    }
  });

  it("blocks path traversal in sanitizeShareSubPath", () => {
    expect(sanitizeShareSubPath("../secret.txt")).toBeNull();
    expect(sanitizeShareSubPath("a/../../b")).toBeNull();
    expect(sanitizeShareSubPath("/etc/passwd")).toBeNull();
    expect(sanitizeShareSubPath("folder\\file.txt")).toBeNull();
    expect(sanitizeShareSubPath("reports/q4.pdf")).toBe("reports/q4.pdf");
  });

  it("enforces Member RBAC, Last-Admin 409, password-protected /s/:token prefix jail, and Admin-only audit policy", async () => {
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

    const clientPool = new S3ClientPool(
      crypto,
      makeMockS3Factory(async (cmdName) => {
        if (cmdName === "ListObjectsV2Command") {
          return {
            CommonPrefixes: [],
            Contents: [
              {
                Key: "client-a/proposal.pdf",
                Size: 1024,
                LastModified: new Date("2026-07-01T00:00:00Z"),
              },
            ],
            IsTruncated: false,
          };
        }
        return {};
      }),
    );

    const app = createApp({ env, dbHandle, auth, crypto, clientPool, storageCache });

    // 1. Bootstrap Admin
    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Abraham",
        email: "abraham@rushlightlab.com",
        password: "KovaAdmin#2026!",
      }),
    });
    const adminCookie = setupRes.headers.get("set-cookie")!;
    const { user: adminUser } = (await setupRes.json()) as {
      user: { id: string };
    };

    // Create a connection
    const connRes = await app.request("/api/connections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "prod-r2",
        provider: "cloudflare-r2",
        region: "auto",
        accessKeyId: "AKIA1234",
        secretAccessKey: "SECRET1234",
      }),
    });
    const { connection } = (await connRes.json()) as { connection: { id: string } };

    // 2. Last-Admin lock blocks demoting sole Admin
    const demoteSole = await app.request(`/api/users/${adminUser.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ role: "member" }),
    });
    expect(demoteSole.status).toBe(409);

    // 3. Create Member with Viewer scope on prod-r2/assets/client-a/
    const memberCreate = await app.request("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "Alex",
        email: "alex@example.com",
        role: "member",
        password: "MemberPass#2026!",
        mustChangePassword: false,
        scopes: [
          {
            connectionId: connection.id,
            bucket: "assets",
            prefix: "client-a/",
            permissions: ["objects:read"],
          },
        ],
      }),
    });
    expect(memberCreate.status).toBe(201);

    // Sign in as Member
    const memberLogin = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "alex@example.com",
        password: "MemberPass#2026!",
      }),
    });
    expect(memberLogin.status).toBe(200);
    const memberCookie = memberLogin.headers.get("set-cookie")!;

    // Member blocked from Admin-only /api/users and /api/settings/activity PATCH
    expect((await app.request("/api/users", { headers: { cookie: memberCookie } })).status).toBe(
      403,
    );
    expect(
      (
        await app.request("/api/settings/activity", {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: memberCookie },
          body: JSON.stringify({
            retentionDays: 30,
            trackDirectDownloads: false,
            webhookUrl: null,
          }),
        })
      ).status,
    ).toBe(403);

    // 4. Create password-protected scoped share link
    const shareRes = await app.request("/api/shares", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        prefix: "client-a/",
        mode: "download",
        password: "share-pass-99",
        maxDownloads: 5,
      }),
    });
    expect(shareRes.status).toBe(201);
    const { share } = (await shareRes.json()) as {
      share: { id: string; token: string };
    };

    // Locked public share reveals ZERO filenames or bucket names
    const lockedRes = await app.request(`/api/public/shares/${share.token}`);
    expect(lockedRes.status).toBe(200);
    const lockedJson = (await lockedRes.json()) as Record<string, unknown>;
    expect(lockedJson.locked).toBe(true);
    expect(lockedJson.objects).toBeUndefined();
    expect(lockedJson.bucket).toBeUndefined();

    // Wrong passcode fails 401
    const badUnlock = await app.request(`/api/public/shares/${share.token}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "wrong" }),
    });
    expect(badUnlock.status).toBe(401);

    // Correct passcode sets HttpOnly cookie and lists prefix-jailed objects
    const goodUnlock = await app.request(`/api/public/shares/${share.token}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "share-pass-99" }),
    });
    expect(goodUnlock.status).toBe(200);
    const shareCookie = goodUnlock.headers.get("set-cookie")!;

    const unlockedRes = await app.request(`/api/public/shares/${share.token}`, {
      headers: { cookie: shareCookie },
    });
    const unlockedJson = (await unlockedRes.json()) as {
      locked: boolean;
      objects: Array<{ name: string }>;
    };
    expect(unlockedJson.locked).toBe(false);
    expect(unlockedJson.objects[0]?.name).toBe("proposal.pdf");

    // Path traversal blocked on public download
    const traversalRes = await app.request(
      `/api/public/shares/${share.token}/download?subPath=../secret.env`,
      { headers: { cookie: shareCookie } },
    );
    expect(traversalRes.status).toBe(400);

    // 5. Admin updates audit policy & exports CSV
    const policyRes = await app.request("/api/settings/activity", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        retentionDays: 30,
        trackDirectDownloads: true,
        webhookUrl: null,
      }),
    });
    expect(policyRes.status).toBe(200);

    const csvRes = await app.request("/api/activity/export?format=csv", {
      headers: { cookie: adminCookie },
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csvText = await csvRes.text();
    expect(csvText).toContain("settings.audit_policy");
  });
});
