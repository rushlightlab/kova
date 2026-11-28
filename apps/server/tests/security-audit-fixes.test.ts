import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { isSafeObjectKey, ruleMatchesScope } from "@kova/shared";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import {
  activityLogs,
  connectionPermissions,
  connections,
  passkey,
  user as userTable,
} from "../src/db/schema";
import { getEnv } from "../src/env";
import { csvEscape } from "../src/routes/activity";
import { sanitizeZipEntryName } from "../src/routes/objects";
import { upsertObjectIndexEntry } from "../src/search/indexer";
import { securityHeadersMiddleware } from "../src/security/headers";
import { createClientIpResolver } from "../src/security/ip";
import { isPrivateOrReservedIp } from "../src/security/ssrf";
import { S3ClientPool } from "../src/storage/client-pool";
import { makeMockS3Factory, readJson } from "./test-helpers";

const TEST_KEY = randomBytes(32).toString("hex");

function makeEnv(overrides: Record<string, string> = {}) {
  return getEnv({
    NODE_ENV: "test",
    KOVA_ENCRYPTION_KEY: TEST_KEY,
    KOVA_BASE_URL: "https://kova.example.com",
    KOVA_DB_PATH: ":memory:",
    ...overrides,
  });
}

describe("Security Audit Remediation Suite", () => {
  const handles: DatabaseHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const h = handles.pop();

      if (h) await h.close();
    }
  });

  async function bootHarness(options?: {
    envOverrides?: Record<string, string>;
    objects?: Map<string, { body: Uint8Array; contentType: string }>;
    onGetObject?: (key: string) => void;
  }) {
    const env = makeEnv(options?.envOverrides);
    const dbHandle = createDatabase(env);
    handles.push(dbHandle);
    await runAutoMigrations(dbHandle);

    const auth = createAuth(dbHandle.db, env);
    const crypto = createSecretCrypto(TEST_KEY);
    const storageCache = new StorageCache();

    const store = options?.objects ?? new Map<string, { body: Uint8Array; contentType: string }>();

    const clientPool = new S3ClientPool(
      crypto,
      makeMockS3Factory(async (cmdName, input) => {
        if (cmdName === "PutObjectCommand") {
          const rawBody = input["Body"];

          const bytes =
            rawBody instanceof Uint8Array
              ? rawBody
              : new TextEncoder().encode(String(rawBody ?? ""));

          store.set(String(input["Key"]), {
            body: bytes,
            contentType: String(input["ContentType"] ?? "application/octet-stream"),
          });

          return { ETag: '"etag-1"' };
        }

        if (cmdName === "HeadObjectCommand") {
          const rec = store.get(String(input["Key"]));

          return {
            ContentLength: rec?.body.byteLength ?? 4,
            ContentType: rec?.contentType ?? "application/octet-stream",
            ETag: '"etag-1"',
          };
        }

        if (cmdName === "GetObjectCommand") {
          const key = String(input["Key"]);
          options?.onGetObject?.(key);

          const rec = store.get(key) ?? {
            body: new TextEncoder().encode(`body:${key}`),
            contentType: "application/octet-stream",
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
          const prefix = String(input["Prefix"] ?? "");
          const matching: Array<{ Key: string; Size: number; LastModified: Date }> = [];

          for (const [Key, rec] of store.entries()) {
            if (!prefix || Key.startsWith(prefix)) {
              matching.push({
                Key,
                Size: rec.body.byteLength,
                LastModified: new Date("2026-07-01T00:00:00Z"),
              });
            }
          }

          return { CommonPrefixes: [], Contents: matching, IsTruncated: false };
        }

        if (cmdName === "CopyObjectCommand" || cmdName === "DeleteObjectCommand") {
          return {};
        }

        if (cmdName === "DeleteObjectsCommand") {
          return { Deleted: [], Errors: [] };
        }

        return {};
      }),
    );

    const app = createApp({ env, dbHandle, auth, crypto, clientPool, storageCache });

    return { app, dbHandle, auth, store };
  }

  async function setupAdminAndConnection(
    app: ReturnType<typeof createApp>,
    options?: { proxyMode?: boolean },
  ) {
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
        proxyMode: options?.proxyMode ?? false,
        accessKeyId: "AKIA1234",
        secretAccessKey: "SECRET1234",
      }),
    });

    const { connection } = await readJson<{ connection: { id: string } }>(connRes);

    return { adminCookie, connectionId: connection.id };
  }

  it("serves untrusted types as attachment and isolates inline passive content on /api/objects/proxy", async () => {
    const { app, store } = await bootHarness();
    const { adminCookie, connectionId } = await setupAdminAndConnection(app, { proxyMode: true });

    store.set("client-a/page.html", {
      body: new TextEncoder().encode("<h1>hello</h1>"),
      contentType: "text/html; charset=utf-8",
    });
    store.set("client-a/logo.svg", {
      body: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
      contentType: "image/svg+xml",
    });
    store.set("client-a/photo.png", {
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      contentType: "image/png",
    });
    store.set("client-a/doc.pdf", {
      body: new TextEncoder().encode("%PDF-1.4"),
      contentType: "application/pdf",
    });

    const htmlRes = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=client-a/page.html`,
      { headers: { cookie: adminCookie } },
    );

    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toBe("application/octet-stream");
    expect(htmlRes.headers.get("content-disposition")).toContain("attachment;");
    expect(htmlRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    const svgRes = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=client-a/logo.svg`,
      { headers: { cookie: adminCookie } },
    );

    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get("content-type")).toBe("application/octet-stream");
    expect(svgRes.headers.get("content-disposition")).toContain("attachment;");

    const pngRes = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=client-a/photo.png`,
      { headers: { cookie: adminCookie } },
    );

    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");
    expect(pngRes.headers.get("content-disposition")).toContain("inline;");
    expect(pngRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    const pdfRes = await app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=client-a/doc.pdf`,
      { headers: { cookie: adminCookie } },
    );

    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
    expect(pdfRes.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
  });

  it("enforces prefix boundaries, normalizes legacy unslashed scopes, and blocks dot segments", async () => {
    expect(isSafeObjectKey("client-a/../client-b/secret.txt")).toBe(false);
    expect(isSafeObjectKey("client-a/./secret.txt")).toBe(false);
    expect(isSafeObjectKey("client-a\\..\\evil.bat")).toBe(false);
    expect(isSafeObjectKey("C:/x.txt")).toBe(false);
    expect(isSafeObjectKey("/etc/passwd")).toBe(false);
    expect(isSafeObjectKey("client-a/report.pdf")).toBe(true);
    expect(isSafeObjectKey("client-a/")).toBe(true);

    const legacyRule = {
      connectionId: "conn-1",
      bucket: "assets",
      prefix: "client-a",
      permissions: ["objects:read", "objects:delete", "shares:manage"] as const,
    };

    expect(
      ruleMatchesScope(legacyRule, {
        connectionId: "conn-1",
        bucket: "assets",
        key: "client-a",
        permission: "objects:read",
      }),
    ).toBe(false);
    expect(
      ruleMatchesScope(legacyRule, {
        connectionId: "conn-1",
        bucket: "assets",
        key: "client-a-private/secret.txt",
        permission: "objects:delete",
      }),
    ).toBe(false);
    expect(
      ruleMatchesScope(legacyRule, {
        connectionId: "conn-1",
        bucket: "assets",
        key: "client-a/ok.txt",
        permission: "objects:read",
      }),
    ).toBe(true);
    expect(
      ruleMatchesScope(legacyRule, {
        connectionId: "conn-1",
        bucket: "assets",
        key: "client-a/../client-b/secret.txt",
        permission: "objects:read",
      }),
    ).toBe(false);

    const { app, dbHandle } = await bootHarness();
    const { adminCookie, connectionId } = await setupAdminAndConnection(app);

    await app.request("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "Scoped",
        email: "scoped@example.com",
        role: "member",
        password: "MemberPass#2026!",
        mustChangePassword: false,
        scopes: [
          {
            connectionId,
            bucket: "assets",
            prefix: "client-a",
            permissions: ["objects:read"],
          },
        ],
      }),
    });

    const [perm] = await dbHandle.db.select().from(connectionPermissions).limit(1);
    expect(perm?.prefix).toBe("client-a/");
  });

  it("enforces share mode permissions, object vs folder isolation, creator scope revalidation, and atomic maxDownloads", async () => {
    const { app, store } = await bootHarness();
    const { adminCookie, connectionId } = await setupAdminAndConnection(app);

    store.set("docs/report.pdf", {
      body: new TextEncoder().encode("real-report"),
      contentType: "application/pdf",
    });
    store.set("docs/report.pdf.bak", {
      body: new TextEncoder().encode("backup-secret"),
      contentType: "application/octet-stream",
    });
    store.set("docs/report.pdf-old/v1.pdf", {
      body: new TextEncoder().encode("old-secret"),
      contentType: "application/pdf",
    });
    store.set("team/ok.txt", {
      body: new TextEncoder().encode("team-ok"),
      contentType: "text/plain",
    });

    // 1. Object share isolates report.pdf from .bak and -old/ siblings
    const objShareRes = await app.request("/api/shares", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        connectionId,
        bucket: "assets",
        prefix: "docs/report.pdf",
        targetKind: "object",
        mode: "download",
      }),
    });

    expect(objShareRes.status).toBe(201);
    const { share: objShare } = await readJson<{ share: { token: string } }>(objShareRes);

    const objList = await app.request(`/api/public/shares/${objShare.token}`);

    const objListJson = await readJson<{ objects: Array<{ name: string; subPath: string }> }>(
      objList,
    );

    expect(objListJson.objects).toHaveLength(1);
    expect(objListJson.objects[0]?.name).toBe("report.pdf");

    const siblingAttempt = await app.request(
      `/api/public/shares/${objShare.token}/download?subPath=.bak`,
    );

    expect(siblingAttempt.status).toBe(400);

    // 2. Member with shares:manage + objects:read cannot create upload or both shares (403)
    const uRes = await app.request("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "ReaderSharer",
        email: "sharer@example.com",
        role: "member",
        password: "MemberPass#2026!",
        mustChangePassword: false,
        scopes: [
          {
            connectionId,
            bucket: "assets",
            prefix: "team/",
            permissions: ["objects:read", "shares:manage"],
          },
        ],
      }),
    });

    const { user: memberUser } = await readJson<{ user: { id: string } }>(uRes);

    const mLogin = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "sharer@example.com", password: "MemberPass#2026!" }),
    });

    const mCookie = mLogin.headers.get("set-cookie")!;

    const deniedBoth = await app.request("/api/shares", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: mCookie },
      body: JSON.stringify({
        connectionId,
        bucket: "assets",
        prefix: "team/",
        mode: "both",
      }),
    });

    expect(deniedBoth.status).toBe(403);

    const memberShareRes = await app.request("/api/shares", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: mCookie },
      body: JSON.stringify({
        connectionId,
        bucket: "assets",
        prefix: "team/",
        mode: "download",
      }),
    });

    expect(memberShareRes.status).toBe(201);
    const { share: memberShare } = await readJson<{ share: { token: string } }>(memberShareRes);

    // Admin removes member scopes -> member share immediately becomes inactive (404)
    await app.request(`/api/users/${memberUser.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ scopes: [] }),
    });

    const afterRevoke = await app.request(
      `/api/public/shares/${memberShare.token}/download?subPath=ok.txt`,
    );

    expect(afterRevoke.status).toBe(404);

    // 3. Atomic maxDownloads=1 allows strictly 1 download out of 5 concurrent requests
    const cappedRes = await app.request("/api/shares", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        connectionId,
        bucket: "assets",
        prefix: "team/",
        mode: "download",
        maxDownloads: 1,
      }),
    });

    const { share: cappedShare } = await readJson<{ share: { token: string } }>(cappedRes);

    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.request(`/api/public/shares/${cappedShare.token}/download?subPath=ok.txt`),
      ),
    );

    const statuses = concurrent.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 410)).toHaveLength(4);
  });

  it("isolates Better Auth rate limit per resolved client IP in production and ignores spoofed headers", async () => {
    const { app } = await bootHarness({
      envOverrides: { NODE_ENV: "production" },
    });

    const resolver = createClientIpResolver("127.0.0.1,172.16.0.0/12");

    const spoofedHeaders = new Headers({
      "cf-connecting-ip": "192.0.2.77",
      "x-forwarded-for": "203.0.113.9",
    });

    // Without KOVA_CLIENT_IP_HEADER=cf-connecting-ip, CF header is ignored behind generic trusted proxy
    expect(resolver.resolve(spoofedHeaders, "172.18.0.2")).toBe("203.0.113.9");

    // Hop-count mode must not honor forwarded headers when direct peer is a public IP
    const hopResolver = createClientIpResolver("1");
    expect(hopResolver.resolve(spoofedHeaders, "198.51.100.50")).toBe("198.51.100.50");

    // Hex-form IPv4-mapped & NAT64/6to4/site-local SSRF checks
    expect(isPrivateOrReservedIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:a9fe:a9fe")).toBe(true);
    expect(isPrivateOrReservedIp("64:ff9b::7f00:1")).toBe(true);
    expect(isPrivateOrReservedIp("2002:7f00:1::")).toBe(true);
    expect(isPrivateOrReservedIp("fec0::1")).toBe(true);

    await setupAdminAndConnection(app);

    // Attacker fails 3 sign-ins from peer A (trying to spoof x-kova-client-ip as peer B)
    for (let i = 0; i < 3; i++) {
      const res = await app.fetch(
        new Request("https://kova.example.com/api/auth/sign-in/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://kova.example.com",
            "x-kova-client-ip": "203.0.113.9",
          },
          body: JSON.stringify({ email: "admin@example.com", password: "WrongPassword#1!" }),
        }),
        { remoteAddress: "198.51.100.7" },
      );

      expect(res.status).toBe(401);
    }

    // 4th attempt from peer A hits Better Auth rate limit (429)
    const attackerFourth = await app.fetch(
      new Request("https://kova.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://kova.example.com",
        },
        body: JSON.stringify({ email: "admin@example.com", password: "WrongPassword#1!" }),
      }),
      { remoteAddress: "198.51.100.7" },
    );

    expect(attackerFourth.status).toBe(429);

    // Legitimate Admin sign-in from peer B still succeeds (200)
    const victimLogin = await app.fetch(
      new Request("https://kova.example.com/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://kova.example.com",
        },
        body: JSON.stringify({ email: "admin@example.com", password: "KovaAdmin#2026!" }),
      }),
      { remoteAddress: "203.0.113.9" },
    );

    expect(victimLogin.status).toBe(200);
  });

  it("blocks passkey enrollment during mustChangePassword, revokes passkeys on password reset, and links OIDC accounts only by verified email", async () => {
    const { app, dbHandle, auth } = await bootHarness();

    // Implicit linking is on by default but Better Auth still requires email_verified from the
    // (untrusted) IdP and a verified local user; Phase 8 made pre-provisioned users work.
    expect(auth.options.account?.accountLinking).toMatchObject({
      disableImplicitLinking: false,
      requireLocalEmailVerified: true,
    });

    const { adminCookie } = await setupAdminAndConnection(app);

    const createRes = await app.request("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "TempUser",
        email: "temp@example.com",
        role: "member",
        password: "TempPassword#2026!",
        mustChangePassword: true,
        scopes: [],
      }),
    });

    const { user: memberUser } = await readJson<{ user: { id: string } }>(createRes);

    const loginRes = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "temp@example.com", password: "TempPassword#2026!" }),
    });

    const memberCookie = loginRes.headers.get("set-cookie")!;

    // Passkey registration & social linking blocked while mustChangePassword=true
    const regOpts = await app.request("/api/auth/passkey/generate-register-options", {
      headers: { cookie: memberCookie },
    });

    expect(regOpts.status).toBe(403);

    const linkSocial = await app.request("/api/auth/link-social", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ provider: "oidc" }),
    });

    expect(linkSocial.status).toBe(403);

    // Seed a passkey row and verify forced password change clears it
    await dbHandle.db.insert(passkey).values({
      id: "pk-1",
      name: "Test Key",
      publicKey: "pub",
      userId: memberUser.id,
      credentialID: "cred-1",
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
      createdAt: new Date(),
    });

    const chgRes = await app.request("/api/auth/change-password", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({
        currentPassword: "TempPassword#2026!",
        newPassword: "NewStrongPass#2026!",
        revokeOtherSessions: true,
      }),
    });

    expect(chgRes.status).toBe(200);
    expect(
      await dbHandle.db.select().from(passkey).where(eq(passkey.userId, memberUser.id)),
    ).toHaveLength(0);

    // Re-seed passkey and verify Admin reset-password also clears it
    await dbHandle.db.insert(passkey).values({
      id: "pk-2",
      name: "Test Key 2",
      publicKey: "pub",
      userId: memberUser.id,
      credentialID: "cred-2",
      counter: 0,
      deviceType: "singleDevice",
      backedUp: false,
      createdAt: new Date(),
    });

    const resetRes = await app.request(`/api/users/${memberUser.id}/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        password: "RecoveredPass#2026!",
        mustChangePassword: true,
        revokeSessions: false,
      }),
    });

    expect(resetRes.status).toBe(200);
    expect(
      await dbHandle.db.select().from(passkey).where(eq(passkey.userId, memberUser.id)),
    ).toHaveLength(0);
  });

  it("streams ZIP downloads lazily with backpressure, deduplicates keys, and sanitizes ZIP entry names", async () => {
    const used = new Set<string>();
    expect(sanitizeZipEntryName("client-a\\..\\..\\evil.bat", used)).toBe("client-a/evil.bat");
    expect(sanitizeZipEntryName("C:/windows/system.ini", used)).toBe("windows/system.ini");
    expect(sanitizeZipEntryName("client-a\\..\\..\\evil.bat", used)).toBe("client-a/evil (2).bat");

    const getCalls: string[] = [];

    const { app, store } = await bootHarness({
      onGetObject: (key) => getCalls.push(key),
    });

    store.set("a/one.bin", {
      body: new Uint8Array(64).fill(1),
      contentType: "application/octet-stream",
    });
    store.set("a/two.bin", {
      body: new Uint8Array(64).fill(2),
      contentType: "application/octet-stream",
    });

    const { adminCookie, connectionId } = await setupAdminAndConnection(app);

    const zipRes = await app.request("/api/objects/zip", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        connectionId,
        bucket: "assets",
        keys: ["a/one.bin", "a/one.bin", "a/two.bin"],
      }),
    });

    expect(zipRes.status).toBe(200);
    const reader = zipRes.body!.getReader();
    await reader.read();
    await reader.cancel();

    // Only a/one.bin should have been pulled before client cancel; a/two.bin never opened
    expect(getCalls).toEqual(["a/one.bin"]);
  });

  it("serializes first-run /setup atomically, enforces CSRF & Content-Type, hides admin webhook & out-of-scope move destinations, tracks downloads, and restricts search index deletion", async () => {
    const { app, dbHandle, store } = await bootHarness();

    // Concurrent setups -> strictly one 201 and four 409s
    const setups = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        app.request("/api/auth/setup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: `Admin ${i}`,
            email: `admin${i}@example.com`,
            password: "KovaAdmin#2026!",
          }),
        }),
      ),
    );

    const codes = setups.map((r) => r.status);
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(4);
    expect(await dbHandle.db.select().from(userTable)).toHaveLength(1);

    const winner = setups.find((r) => r.status === 201)!;
    const adminCookie = winner.headers.get("set-cookie")!;

    // CSRF checks
    const badOrigin = await app.request("/api/connections", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://files.example.com",
        cookie: adminCookie,
      },
      body: JSON.stringify({}),
    });

    expect(badOrigin.status).toBe(403);

    const badMime = await app.request("/api/users", {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        cookie: adminCookie,
      },
      body: JSON.stringify({}),
    });

    expect(badMime.status).toBe(415);

    const connRes = await app.request("/api/connections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "assets-r2",
        provider: "cloudflare-r2",
        region: "auto",
        accessKeyId: "AKIA1234",
        secretAccessKey: "SECRET1234",
      }),
    });

    const { connection } = await readJson<{ connection: { id: string } }>(connRes);
    await dbHandle.db
      .update(connections)
      .set({ proxyMode: false })
      .where(eq(connections.id, connection.id));

    // Viewer member on bucket assets, plus source-only activity reader
    await app.request("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "Viewer",
        email: "viewer@example.com",
        role: "member",
        password: "MemberPass#2026!",
        mustChangePassword: false,
        scopes: [
          {
            connectionId: connection.id,
            bucket: "assets",
            prefix: null,
            permissions: ["objects:read"],
          },
        ],
      }),
    });

    await app.request("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "SourceReader",
        email: "source@example.com",
        role: "member",
        password: "MemberPass#2026!",
        mustChangePassword: false,
        scopes: [
          {
            connectionId: connection.id,
            bucket: "assets",
            prefix: "a/",
            permissions: ["objects:read", "activity:read"],
          },
        ],
      }),
    });

    const vLogin = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "viewer@example.com", password: "MemberPass#2026!" }),
    });

    const viewerCookie = vLogin.headers.get("set-cookie")!;

    const srLogin = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "source@example.com", password: "MemberPass#2026!" }),
    });

    const sourceCookie = srLogin.headers.get("set-cookie")!;

    // Viewer cannot wipe shared FTS5 index (403)
    await upsertObjectIndexEntry(dbHandle.db, {
      connectionId: connection.id,
      bucket: "assets",
      key: "a/secret.txt",
      size: 10,
      etag: '"1"',
    });

    const clearRes = await app.request(`/api/search/indexes/${connection.id}/assets`, {
      method: "DELETE",
      headers: { cookie: viewerCookie },
    });

    expect(clearRes.status).toBe(403);

    // Admin enables trackDirectDownloads & sets webhookUrl; member GET hides webhookUrl
    await app.request("/api/settings/activity", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        retentionDays: 30,
        trackDirectDownloads: true,
        webhookUrl: "https://ingest.example.com/hook?secret=top-secret",
      }),
    });

    const memberPolicy = await app.request("/api/settings/activity", {
      headers: { cookie: viewerCookie },
    });

    const policyJson = await readJson<{
      policy: { webhookUrl: string | null; webhookConfigured: boolean };
    }>(memberPolicy);

    expect(policyJson.policy.webhookUrl).toBeNull();
    expect(policyJson.policy.webhookConfigured).toBe(true);

    // Direct download tracking writes object.download across presign-get, proxy, and zip
    store.set("a/file.txt", { body: new TextEncoder().encode("hi"), contentType: "text/plain" });

    const presignRes = await app.request("/api/objects/presign-get", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: viewerCookie },
      body: JSON.stringify({ connectionId: connection.id, bucket: "assets", key: "a/file.txt" }),
    });

    expect(presignRes.status).toBe(200);

    const proxyDownloadRes = await app.request(
      `/api/objects/proxy?connectionId=${connection.id}&bucket=assets&key=a%2Ffile.txt`,
      { headers: { cookie: viewerCookie } },
    );

    expect(proxyDownloadRes.status).toBe(200);
    await proxyDownloadRes.arrayBuffer();

    const zipDownloadRes = await app.request("/api/objects/zip", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: viewerCookie },
      body: JSON.stringify({ connectionId: connection.id, bucket: "assets", keys: ["a/file.txt"] }),
    });

    expect(zipDownloadRes.status).toBe(200);
    await zipDownloadRes.arrayBuffer();

    const downloads = await dbHandle.db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.action, "object.download"));

    expect(downloads).toHaveLength(3);

    // Cross-prefix move destination hidden from source-only activity:read member
    await app.request("/api/objects/rename", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        connectionId: connection.id,
        bucket: "assets",
        sourceKey: "a/file.txt",
        destKey: "b/classified.pdf",
      }),
    });

    const scopedAct = await app.request("/api/activity", {
      headers: { cookie: sourceCookie },
    });

    const actText = await scopedAct.text();
    expect(actText).not.toContain("b/classified.pdf");
    expect(actText).toContain("[outside your scope]");

    // CSV formula neutralization & CR quoting
    expect(csvEscape("=3+3")).toBe("'=3+3");
    expect(csvEscape("inbox/x\r=2+2")).toBe('"inbox/x\r=2+2"');
  });

  it("allows WASM/blob workers/presigned fonts in CSP and gates HSTS on HTTPS", async () => {
    const httpsApp = new Hono();
    httpsApp.use("*", securityHeadersMiddleware(true, true));
    httpsApp.get("/ok", (c) => c.text("ok"));

    const httpsRes = await httpsApp.request("/ok");
    const csp = httpsRes.headers.get("content-security-policy") ?? "";

    expect(httpsRes.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain("worker-src 'self' blob:");
    expect(csp).toContain("font-src 'self' data: blob: https: http:");
    expect(csp).toContain("connect-src 'self' blob: data: https: http:");

    const httpApp = new Hono();
    httpApp.use("*", securityHeadersMiddleware(true, false));
    httpApp.get("/ok", (c) => c.text("ok"));

    const httpRes = await httpApp.request("/ok");
    expect(httpRes.headers.get("strict-transport-security")).toBeNull();
  });
});
