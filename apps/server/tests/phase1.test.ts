import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  detectPermissionPreset,
  evaluatePassword,
  PERMISSION_PRESETS,
  ruleMatchesScope,
} from "@kova/shared";
import { createApp } from "../src/app";
import { buildTrustedOrigins, createAuth } from "../src/auth/index";
import { assertNotLastAdmin, LastAdminConflictError } from "../src/auth/last-admin";
import { createSecretCrypto, maskSecret } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { connections, objectIndex, user as userTable } from "../src/db/schema";
import { readJson } from "./test-helpers";
import { getEnv } from "../src/env";
import { createClientIpResolver } from "../src/security/ip";
import { validateEndpointUrl } from "../src/security/ssrf";
import { normalizeBetterAuthResponse } from "../src/http/errors";

const KEY_A = randomBytes(32).toString("hex");
const KEY_B = randomBytes(32).toString("base64");

function makeTestEnv(overrides: Record<string, string> = {}) {
  return getEnv({
    NODE_ENV: "test",
    KOVA_ENCRYPTION_KEY: KEY_A,
    KOVA_BASE_URL: "http://localhost:3000",
    KOVA_DB_PATH: ":memory:",
    ...overrides,
  });
}

describe("Shared password & RBAC helpers", () => {
  it("enforces 12-char strong password policy", () => {
    expect(evaluatePassword("short1!A").valid).toBe(false);
    expect(evaluatePassword("alllowercase12!").valid).toBe(false);
    expect(evaluatePassword("ALLUPPERCASE12!").valid).toBe(false);
    expect(evaluatePassword("NoNumbersHere!!").valid).toBe(false);
    expect(evaluatePassword("NoSymbolsHere12").valid).toBe(false);
    expect(evaluatePassword("KovaVault#2026!").valid).toBe(true);
  });

  it("detects Viewer/Editor/Manager/Custom presets and matches scopes", () => {
    expect(detectPermissionPreset(PERMISSION_PRESETS.viewer)).toBe("viewer");
    expect(detectPermissionPreset(PERMISSION_PRESETS.editor)).toBe("editor");
    expect(detectPermissionPreset(PERMISSION_PRESETS.manager)).toBe("manager");
    expect(detectPermissionPreset(["objects:read", "objects:delete"])).toBe("custom");

    const rule = {
      connectionId: "conn-1",
      bucket: "assets",
      prefix: "marketing/",
      permissions: PERMISSION_PRESETS.editor,
    };

    expect(
      ruleMatchesScope(rule, {
        connectionId: "conn-1",
        bucket: "assets",
        key: "marketing/hero.png",
        permission: "objects:upload",
      }),
    ).toBe(true);
    expect(
      ruleMatchesScope(rule, {
        connectionId: "conn-1",
        bucket: "assets",
        key: "billing/invoice.pdf",
        permission: "objects:read",
      }),
    ).toBe(false);
    expect(
      ruleMatchesScope(rule, {
        connectionId: "conn-1",
        bucket: "assets",
        key: "marketing/hero.png",
        permission: "objects:delete",
      }),
    ).toBe(false);
  });
});

describe("AES-256-GCM crypto & key rotation", () => {
  it("encrypts with random IVs, supports hex/base64 keys, and rotates via previous key", () => {
    const oldCrypto = createSecretCrypto(KEY_A);
    const enc1 = oldCrypto.encrypt("AKIAEXAMPLE1234");
    const enc2 = oldCrypto.encrypt("AKIAEXAMPLE1234");
    expect(enc1).not.toBe(enc2); // random IV per call

    const rotatedCrypto = createSecretCrypto(KEY_B, KEY_A);
    const decOld = rotatedCrypto.decrypt(enc1);
    expect(decOld.plaintext).toBe("AKIAEXAMPLE1234");
    expect(decOld.usedPreviousKey).toBe(true);

    const reEncrypted = rotatedCrypto.encrypt(decOld.plaintext);
    const decNew = rotatedCrypto.decrypt(reEncrypted);
    expect(decNew.plaintext).toBe("AKIAEXAMPLE1234");
    expect(decNew.usedPreviousKey).toBe(false);

    expect(maskSecret("AKIAEXAMPLE1234")).toBe("••••1234");
    expect(maskSecret("abc")).toBe("••••");
  });
});

describe("SSRF endpoint guard & Trusted Proxy IP resolution", () => {
  it("blocks private/loopback/metadata endpoints unless opted in", async () => {
    const blocked = [
      "http://localhost:9000",
      "http://127.0.0.1:9000",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5:9000",
      "http://192.168.1.50:9000",
      "http://172.16.0.10:9000",
      "http://[::1]:9000",
    ];

    for (const url of blocked) {
      const res = await validateEndpointUrl(url, {
        allowPrivateEndpoints: false,
        skipDnsLookup: true,
      });

      expect(res.allowed).toBe(false);
    }

    const allowedLocal = await validateEndpointUrl("http://192.168.1.50:9000", {
      allowPrivateEndpoints: true,
      skipDnsLookup: true,
    });

    expect(allowedLocal.allowed).toBe(true);

    const allowedPublic = await validateEndpointUrl("https://s3.us-east-1.amazonaws.com", {
      allowPrivateEndpoints: false,
      skipDnsLookup: true,
    });

    expect(allowedPublic.allowed).toBe(true);
  });

  it("ignores X-Forwarded-For by default and honors KOVA_TRUSTED_PROXIES", () => {
    const headers = new Headers({
      "x-forwarded-for": "203.0.113.5, 10.0.0.2",
    });

    const strict = createClientIpResolver(undefined);
    expect(strict.resolve(headers, "198.51.100.9")).toBe("198.51.100.9");

    const cidr = createClientIpResolver("127.0.0.1,10.0.0.0/8");
    expect(cidr.resolve(headers, "10.0.0.1")).toBe("203.0.113.5");
    // Untrusted peer still cannot spoof
    expect(cidr.resolve(headers, "198.51.100.9")).toBe("198.51.100.9");
  });

  it("normalizes raw Better Auth errors like 'Invalid origin' into clean JSON with hints", async () => {
    const raw = new Response(JSON.stringify({ message: "Invalid origin" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });

    const normalized = await normalizeBetterAuthResponse(raw);
    expect(normalized.status).toBe(403);

    const json = await readJson<{
      error: string;
      code: string;
      hint?: string;
    }>(normalized);

    expect(json.code).toBe("INVALID_ORIGIN");
    expect(json.error).toContain("origin security check");
    expect(json.hint).toContain("KOVA_BASE_URL");
  });
});

describe("Phase 1 server, SQLite FTS5 & Better Auth end-to-end", () => {
  let dbHandle: DatabaseHandle | null = null;

  afterEach(async () => {
    if (dbHandle) {
      await dbHandle.close();
      dbHandle = null;
    }
  });

  it("runs migrations, FTS5 trigram search, /setup bootstrap, Last-Admin lock, and /change-password", async () => {
    const env = makeTestEnv();
    dbHandle = createDatabase(env);
    await runAutoMigrations(dbHandle);

    const auth = createAuth(dbHandle.db, env);
    const app = createApp({ env, dbHandle, auth });

    // 1. Health & security headers
    const healthRes = await app.request("/api/health");
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");
    const healthJson = await readJson<{ status: string; db: string }>(healthRes);
    expect(healthJson.status).toBe("ok");
    expect(healthJson.db).toBe("ok");

    // 2. Setup status & providers (OIDC hidden by default)
    const statusBefore = await readJson<{
      needsSetup: boolean;
    }>(await app.request("/api/auth/setup-status"));

    expect(statusBefore.needsSetup).toBe(true);

    const providers = await readJson<{
      oidc: { enabled: boolean };
      passkey: { enabled: boolean };
    }>(await app.request("/api/auth/providers"));

    expect(providers.oidc.enabled).toBe(false);
    expect(providers.passkey.enabled).toBe(true);

    // 3. Public sign-up blocked
    const blockedSignUp = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Mallory",
        email: "mallory@example.com",
        password: "StrongPassword#2026!",
      }),
    });

    expect(blockedSignUp.status).toBe(403);

    // 4. /api/auth/setup rejects weak password
    const weakSetup = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Abraham",
        email: "abraham@rushlightlab.com",
        password: "weak",
      }),
    });

    expect(weakSetup.status).toBe(400);

    // 5. /api/auth/setup creates initial Admin and sets session cookie
    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Abraham",
        email: "abraham@rushlightlab.com",
        password: "KovaAdmin#2026!",
      }),
    });

    expect(setupRes.status).toBe(201);
    const cookie = setupRes.headers.get("set-cookie");
    expect(cookie).toBeTruthy();

    const setupJson = await readJson<{
      user: { id: string; role: string };
    }>(setupRes);

    expect(setupJson.user.role).toBe("admin");

    // 6. Second /setup call returns 409 Conflict
    const secondSetup = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Second",
        email: "second@example.com",
        password: "KovaAdmin#2026!",
      }),
    });

    expect(secondSetup.status).toBe(409);

    // 7. Last-Admin lock rejects demoting/deleting the sole Admin
    await expect(assertNotLastAdmin(dbHandle.db, setupJson.user.id)).rejects.toBeInstanceOf(
      LastAdminConflictError,
    );

    // 8. Authenticated /me and /sessions work
    const meRes = await app.request("/api/auth/me", {
      headers: { cookie: cookie! },
    });

    expect(meRes.status).toBe(200);

    const sessionsRes = await app.request("/api/auth/sessions", {
      headers: { cookie: cookie! },
    });

    expect(sessionsRes.status).toBe(200);

    const sessionsJson = await readJson<{
      sessions: { isCurrent: boolean }[];
    }>(sessionsRes);

    expect(sessionsJson.sessions.length).toBeGreaterThanOrEqual(1);
    expect(sessionsJson.sessions.some((s) => s.isCurrent)).toBe(true);

    // 9. Change password enforces no-reuse & clears mustChangePassword
    await dbHandle.db
      .update(userTable)
      .set({ mustChangePassword: true })
      .where(eq(userTable.id, setupJson.user.id));

    const reuseRes = await app.request("/api/auth/change-password", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookie!,
      },
      body: JSON.stringify({
        currentPassword: "KovaAdmin#2026!",
        newPassword: "KovaAdmin#2026!",
      }),
    });

    expect(reuseRes.status).toBe(400);

    const changeRes = await app.request("/api/auth/change-password", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookie!,
      },
      body: JSON.stringify({
        currentPassword: "KovaAdmin#2026!",
        newPassword: "KovaAdminRotated#2026!",
        revokeOtherSessions: true,
      }),
    });

    expect(changeRes.status).toBe(200);

    // 10. FTS5 trigram trigger works on object_index
    const now = Date.now();
    await dbHandle.db.insert(connections).values({
      id: "conn-test",
      name: "Test R2",
      provider: "cloudflare-r2",
      accessKeyEnc: "enc",
      secretKeyEnc: "enc",
      createdAt: now,
      updatedAt: now,
    });
    await dbHandle.db.insert(objectIndex).values({
      connectionId: "conn-test",
      bucket: "docs",
      key: "2026/q4/acme-invoice-0042.pdf",
      size: 12345,
      etag: '"abc"',
      lastModified: now,
      indexedAt: now,
    });

    const ftsMatches = await dbHandle.db.all(
      sql`SELECT rowid, key FROM object_index_fts WHERE object_index_fts MATCH 'invoice'`,
    );

    expect(ftsMatches.length).toBe(1);
  });

  it("builds normalized trusted origins for passkeys and auth in dev vs production", async () => {
    const devEnv = makeTestEnv({
      NODE_ENV: "development",
      KOVA_BASE_URL: "http://localhost:3000",
      KOVA_PORT: "4000",
    });

    const devOrigins = buildTrustedOrigins(devEnv);

    expect(new Set(devOrigins).size).toBe(devOrigins.length);
    expect(devOrigins).toContain("http://localhost:3000");
    expect(devOrigins).toContain("http://localhost:5173");
    expect(devOrigins).toContain("http://127.0.0.1:5173");
    expect(devOrigins).toContain("http://127.0.0.1:3000");
    expect(devOrigins).toContain("http://localhost:4000");
    expect(devOrigins).toContain("http://127.0.0.1:4000");

    const prodEnv = makeTestEnv({
      NODE_ENV: "production",
      KOVA_BASE_URL: "https://kova.example.com/",
    });

    expect(buildTrustedOrigins(prodEnv)).toEqual(["https://kova.example.com"]);

    const e2eDevEnv = makeTestEnv({
      NODE_ENV: "development",
      KOVA_BASE_URL: "http://localhost:3000",
    });

    dbHandle = createDatabase(e2eDevEnv);
    await runAutoMigrations(dbHandle);

    const auth = createAuth(dbHandle.db, e2eDevEnv);
    const app = createApp({ env: e2eDevEnv, dbHandle, auth });

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
      },
      body: JSON.stringify({
        name: "Abraham",
        email: "abraham@rushlightlab.com",
        password: "KovaAdmin#2026!",
      }),
    });

    expect(setupRes.status).toBe(201);
    const adminCookie = setupRes.headers.get("set-cookie")!;

    const regOptsRes = await app.request("/api/auth/passkey/generate-register-options", {
      headers: {
        cookie: adminCookie,
        origin: "http://localhost:5173",
      },
    });

    expect(regOptsRes.status).toBe(200);

    const regOpts = await readJson<{
      challenge: string;
      rp: { id: string };
    }>(regOptsRes);

    expect(regOpts.rp.id).toBe("localhost");
    expect(regOpts.challenge.length).toBeGreaterThan(0);
  });
});
