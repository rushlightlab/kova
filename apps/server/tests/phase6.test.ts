import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { getEnv } from "../src/env";
import { resolveShareBaseUrl, sanitizeShareSubPath } from "../src/routes/shares";
import { S3ClientPool } from "../src/storage/client-pool";
import { makeMockS3Factory, readJson } from "./test-helpers";

const TEST_KEY = randomBytes(32).toString("hex");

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

    const { user: adminUser } = await readJson<{
      user: { id: string };
    }>(setupRes);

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

    const { connection } = await readJson<{ connection: { id: string } }>(connRes);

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

    const { share } = await readJson<{
      share: { id: string; token: string };
    }>(shareRes);

    // Locked public share reveals ZERO filenames or bucket names
    const lockedRes = await app.request(`/api/public/shares/${share.token}`);
    expect(lockedRes.status).toBe(200);

    const lockedJson = await readJson<{
      locked: boolean;
      objects?: unknown[];
      bucket?: string;
    }>(lockedRes);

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

    const unlockedJson = await readJson<{
      locked: boolean;
      objects: Array<{ name: string }>;
    }>(unlockedRes);

    expect(unlockedJson.locked).toBe(false);
    expect(unlockedJson.objects[0]?.name).toBe("proposal.pdf");

    // Path traversal blocked on public download
    const traversalRes = await app.request(
      `/api/public/shares/${share.token}/download?subPath=../secret.env`,
      { headers: { cookie: shareCookie } },
    );

    expect(traversalRes.status).toBe(400);

    // 4b. Manage / update share passcode, limits, and expiry via PATCH /api/shares/:id
    const shortPassPatch = await app.request(`/api/shares/${share.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ password: "abc" }),
    });

    expect(shortPassPatch.status).toBe(400);

    const memberPatch = await app.request(`/api/shares/${share.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ maxDownloads: 10 }),
    });

    expect(memberPatch.status).toBe(403);

    const rotatePatch = await app.request(`/api/shares/${share.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        password: "rotated-pass-2026",
        maxDownloads: 10,
        expiresInHours: 48,
      }),
    });

    expect(rotatePatch.status).toBe(200);

    const rotatedJson = await readJson<{
      share: {
        passwordProtected: boolean;
        maxDownloads: number | null;
        expiresAt: number | null;
      };
    }>(rotatePatch);

    expect(rotatedJson.share.passwordProtected).toBe(true);
    expect(rotatedJson.share.maxDownloads).toBe(10);
    expect(rotatedJson.share.expiresAt).not.toBeNull();

    // Old unlock cookie is invalidated immediately after passcode rotation
    const staleCookieRes = await app.request(`/api/public/shares/${share.token}`, {
      headers: { cookie: shareCookie },
    });

    const staleCookieJson = await readJson<{ locked: boolean }>(staleCookieRes);
    expect(staleCookieJson.locked).toBe(true);

    const newUnlockRes = await app.request(`/api/public/shares/${share.token}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "rotated-pass-2026" }),
    });

    expect(newUnlockRes.status).toBe(200);
    const newShareCookie = newUnlockRes.headers.get("set-cookie")!;

    const unlockedRotatedRes = await app.request(`/api/public/shares/${share.token}`, {
      headers: { cookie: newShareCookie },
    });

    const unlockedRotatedJson = await readJson<{ locked: boolean }>(unlockedRotatedRes);
    expect(unlockedRotatedJson.locked).toBe(false);

    // Removing passcode via password: null makes the link publicly accessible again
    const removePassPatch = await app.request(`/api/shares/${share.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ password: null }),
    });

    expect(removePassPatch.status).toBe(200);
    const removedJson = await readJson<{ share: { passwordProtected: boolean } }>(removePassPatch);
    expect(removedJson.share.passwordProtected).toBe(false);

    const publicAfterRemoval = await app.request(`/api/public/shares/${share.token}`);
    const publicAfterJson = await readJson<{ locked: boolean }>(publicAfterRemoval);
    expect(publicAfterJson.locked).toBe(false);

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
    expect(csvText).toContain("share.update");
    expect(csvText).toContain("settings.audit_policy");
  });

  it("resolves share base URL to local dev origin when KOVA_BASE_URL is loopback", () => {
    const devEnv = getEnv({
      NODE_ENV: "development",
      KOVA_ENCRYPTION_KEY: TEST_KEY,
      KOVA_BASE_URL: "http://localhost:3000",
      KOVA_DB_PATH: ":memory:",
    });

    expect(resolveShareBaseUrl(new Headers({ origin: "http://localhost:5173" }), devEnv)).toBe(
      "http://localhost:5173",
    );

    expect(
      resolveShareBaseUrl(
        new Headers({ referer: "http://127.0.0.1:5173/settings/shares" }),
        devEnv,
      ),
    ).toBe("http://127.0.0.1:5173");

    expect(resolveShareBaseUrl(new Headers({ origin: "https://evil.example" }), devEnv)).toBe(
      "http://localhost:3000",
    );

    const explicitDevEnv = getEnv({
      NODE_ENV: "development",
      KOVA_ENCRYPTION_KEY: TEST_KEY,
      KOVA_BASE_URL: "https://kova.example.com",
      KOVA_DB_PATH: ":memory:",
    });

    expect(
      resolveShareBaseUrl(new Headers({ origin: "http://localhost:5173" }), explicitDevEnv),
    ).toBe("https://kova.example.com");

    const prodEnv = getEnv({
      NODE_ENV: "production",
      KOVA_ENCRYPTION_KEY: TEST_KEY,
      KOVA_BASE_URL: "http://localhost:3000",
      KOVA_DB_PATH: ":memory:",
    });

    expect(resolveShareBaseUrl(new Headers({ origin: "http://localhost:5173" }), prodEnv)).toBe(
      "http://localhost:3000",
    );
  });

  it("returns active dev origin share URLs across POST, GET, and PATCH /api/shares", async () => {
    const devEnv = getEnv({
      NODE_ENV: "development",
      KOVA_ENCRYPTION_KEY: TEST_KEY,
      KOVA_BASE_URL: "http://localhost:3000",
      KOVA_DB_PATH: ":memory:",
    });

    dbHandle = createDatabase(devEnv);
    await runAutoMigrations(dbHandle);
    const auth = createAuth(dbHandle.db, devEnv);
    const crypto = createSecretCrypto(TEST_KEY);
    const storageCache = new StorageCache();

    const clientPool = new S3ClientPool(
      crypto,
      makeMockS3Factory(async () => ({})),
    );

    const app = createApp({ env: devEnv, dbHandle, auth, crypto, clientPool, storageCache });

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:5173" },
      body: JSON.stringify({
        name: "Abraham",
        email: "abraham@rushlightlab.com",
        password: "KovaAdmin#2026!",
      }),
    });

    expect(setupRes.status).toBe(201);
    const adminCookie = setupRes.headers.get("set-cookie")!;

    const connRes = await app.request("/api/connections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: adminCookie,
        origin: "http://localhost:5173",
      },
      body: JSON.stringify({
        name: "dev-r2",
        provider: "cloudflare-r2",
        region: "auto",
        accessKeyId: "AKIA1234",
        secretAccessKey: "SECRET1234",
      }),
    });

    expect(connRes.status).toBe(201);
    const { connection } = await readJson<{ connection: { id: string } }>(connRes);

    const createRes = await app.request("/api/shares", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: adminCookie,
        origin: "http://localhost:5173",
      },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        prefix: "public/",
        mode: "download",
      }),
    });

    expect(createRes.status).toBe(201);

    const createdJson = await readJson<{ share: { id: string; token: string; url: string } }>(
      createRes,
    );

    expect(createdJson.share.url).toBe(`http://localhost:5173/s/${createdJson.share.token}`);

    const listRes = await app.request("/api/shares", {
      headers: {
        cookie: adminCookie,
        referer: "http://localhost:5173/settings/shares",
      },
    });

    expect(listRes.status).toBe(200);
    const listJson = await readJson<{ shares: Array<{ id: string; url: string }> }>(listRes);
    expect(listJson.shares[0]?.url).toBe(`http://localhost:5173/s/${createdJson.share.token}`);

    const patchRes = await app.request(`/api/shares/${createdJson.share.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        cookie: adminCookie,
        origin: "http://localhost:5173",
      },
      body: JSON.stringify({ password: "new-pass-2026" }),
    });

    expect(patchRes.status).toBe(200);
    const patchedJson = await readJson<{ share: { url: string } }>(patchRes);
    expect(patchedJson.share.url).toBe(`http://localhost:5173/s/${createdJson.share.token}`);
  });
});
