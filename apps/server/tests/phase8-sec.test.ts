import { afterEach, describe, expect, it } from "bun:test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ListBucketsCommand } from "@aws-sdk/client-s3";
import { and, eq } from "drizzle-orm";
import { unzipSync } from "fflate";
import { Hono } from "hono";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import {
  activityLogs,
  connectionPermissions,
  objectIndex,
  shareLinks,
  user as userTable,
} from "../src/db/schema";
import { moreThanOneAdminSql } from "../src/auth/last-admin";
import { deriveShareCookieKey, resolveAuthSecret } from "../src/auth/secrets";
import { hashLegacyShareTokens, hashShareToken } from "../src/auth/share-tokens";
import { loadScopeEvaluator } from "../src/auth/rbac-check";
import { upsertObjectIndexEntry } from "../src/search/indexer";
import { getEnv } from "../src/env";
import { createClientIpResolver } from "../src/security/ip";
import { inlineScriptHashes } from "../src/security/headers";
import { createRateLimiter } from "../src/security/rate-limit";
import { createEndpointGuard } from "../src/security/ssrf";
import { S3ClientPool } from "../src/storage/client-pool";
import { makeMockS3Factory, makeS3Error, readJson, type MockS3Record } from "./test-helpers";

const TEST_KEY = randomBytes(32).toString("hex");

interface StoredObject {
  body: Uint8Array;
  contentType: string;
  etag: string;
}

type CommandHook = (commandName: string, input: MockS3Record) => Promise<MockS3Record> | null;

interface HarnessState {
  hook: CommandHook | null;
  etagCounter: number;
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonPayload = Record<string, JsonValue>;

function makeEnv(overrides: Record<string, string> = {}) {
  return getEnv({
    NODE_ENV: "test",
    KOVA_ENCRYPTION_KEY: TEST_KEY,
    KOVA_BASE_URL: "https://kova.example.com",
    KOVA_DB_PATH: ":memory:",
    ...overrides,
  });
}

const handles: DatabaseHandle[] = [];

afterEach(async () => {
  while (handles.length > 0) {
    await handles.pop()?.close();
  }
});

/** In-memory S3 double: objects live in `store`; `hook` can intercept any command first. */
async function bootHarness(options: { envOverrides?: Record<string, string> } = {}) {
  const env = makeEnv(options.envOverrides);
  const dbHandle = createDatabase(env);
  handles.push(dbHandle);
  await runAutoMigrations(dbHandle);

  const auth = createAuth(dbHandle.db, env);
  const crypto = createSecretCrypto(TEST_KEY);
  const store = new Map<string, StoredObject>();
  const calls: Array<{ name: string; input: MockS3Record }> = [];
  const state: HarnessState = { hook: null, etagCounter: 0 };

  const clientPool = new S3ClientPool(
    crypto,
    makeMockS3Factory(async (name, input) => {
      calls.push({ name, input });
      const hooked = state.hook?.(name, input);

      if (hooked) return hooked;

      const key = String(input["Key"] ?? "");

      switch (name) {
        case "PutObjectCommand": {
          const raw = input["Body"];

          const body =
            raw instanceof Uint8Array ? raw : new TextEncoder().encode(String(raw ?? ""));

          state.etagCounter++;
          const etag = `"etag-${state.etagCounter}"`;
          store.set(key, { body, contentType: String(input["ContentType"] ?? ""), etag });

          return { ETag: etag };
        }

        case "HeadObjectCommand": {
          const rec = store.get(key);

          if (!rec) throw makeS3Error("Not Found", "NotFound", 404);

          return {
            ContentLength: rec.body.byteLength,
            ContentType: rec.contentType,
            ETag: rec.etag,
          };
        }

        case "GetObjectCommand": {
          const rec = store.get(key);

          if (!rec) throw makeS3Error("The specified key does not exist.", "NoSuchKey", 404);

          return {
            ContentType: rec.contentType,
            ContentLength: rec.body.byteLength,
            ETag: rec.etag,
            Body: {
              transformToWebStream: () =>
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    controller.enqueue(rec.body);
                    controller.close();
                  },
                }),
            },
          };
        }

        case "ListObjectsV2Command": {
          const prefix = String(input["Prefix"] ?? "");
          const delimiter = input["Delimiter"] ? String(input["Delimiter"]) : null;
          const maxKeys = Number(input["MaxKeys"] ?? 1000);
          const start = input["ContinuationToken"] ? Number(input["ContinuationToken"]) : 0;
          const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
          const contents: MockS3Record[] = [];
          const commonPrefixes = new Set<string>();

          for (const k of keys) {
            const rest = k.slice(prefix.length);
            const slash = delimiter ? rest.indexOf(delimiter) : -1;

            if (slash >= 0) {
              commonPrefixes.add(prefix + rest.slice(0, slash + 1));
            } else {
              contents.push({
                Key: k,
                Size: store.get(k)!.body.byteLength,
                LastModified: new Date("2026-07-01T00:00:00Z"),
              });
            }
          }

          const page = contents.slice(start, start + maxKeys);
          const truncated = start + maxKeys < contents.length;

          return {
            Contents: page,
            CommonPrefixes: start === 0 ? [...commonPrefixes].map((Prefix) => ({ Prefix })) : [],
            IsTruncated: truncated,
            NextContinuationToken: truncated ? String(start + maxKeys) : undefined,
          };
        }

        case "DeleteObjectsCommand": {
          // SAFETY: Kova sends Delete.Objects as an array of { Key } records.
          const objects = (input["Delete"] as { Objects: Array<{ Key: string }> }).Objects;

          for (const o of objects) store.delete(o.Key);

          return { Deleted: objects.map((o) => ({ Key: o.Key })), Errors: [] };
        }

        default:
          return {};
      }
    }),
  );

  const app = createApp({
    env,
    dbHandle,
    auth,
    crypto,
    clientPool,
    storageCache: new StorageCache(),
  });

  return { app, dbHandle, auth, store, calls, state, env };
}

type Harness = Awaited<ReturnType<typeof bootHarness>>;

async function setupAdmin(h: Harness) {
  const setupRes = await h.app.request("/api/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Admin",
      email: "admin@example.com",
      password: "KovaAdmin#2026!",
    }),
  });

  const adminCookie = setupRes.headers.get("set-cookie")!;

  const connRes = await h.app.request("/api/connections", {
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

  return { adminCookie, connectionId: connection.id };
}

async function createMember(
  h: Harness,
  adminCookie: string,
  email: string,
  scopes: Array<{ connectionId: string; bucket?: string; prefix?: string; permissions: string[] }>,
) {
  await h.app.request("/api/users", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: adminCookie },
    body: JSON.stringify({
      name: email.split("@")[0],
      email,
      role: "member",
      password: "MemberPass#2026!",
      mustChangePassword: false,
      scopes,
    }),
  });

  const signIn = await h.app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://kova.example.com" },
    body: JSON.stringify({ email, password: "MemberPass#2026!" }),
  });

  return signIn.headers.get("set-cookie")!;
}

function jsonRequest(cookie: string | null, method: string, body: JsonPayload): RequestInit {
  const headers = new Headers({ "content-type": "application/json" });

  if (cookie) headers.set("cookie", cookie);

  return { method, headers, body: JSON.stringify(body) };
}

async function createShare(h: Harness, adminCookie: string, body: JsonPayload) {
  const res = await h.app.request("/api/shares", jsonRequest(adminCookie, "POST", body));
  expect(res.status).toBe(201);

  return (await readJson<{ share: { id: string; token: string } }>(res)).share;
}

describe("Phase 8 SEC: share uploads", () => {
  it("rejects disallowed types and oversized files using the per-share limits", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "inbox/",
      mode: "upload",
      maxFileSize: 1000,
      allowedExtensions: [".PDF", "png"],
    });

    const wrongType = await h.app.request(
      `/api/public/shares/${share.token}/upload-url`,
      jsonRequest(null, "POST", { filename: "page.html", size: 10 }),
    );

    expect(wrongType.status).toBe(415);
    expect((await readJson<{ code: string }>(wrongType)).code).toBe("FILE_TYPE_NOT_ALLOWED");

    const tooBig = await h.app.request(
      `/api/public/shares/${share.token}/upload-url`,
      jsonRequest(null, "POST", { filename: "report.pdf", size: 1001 }),
    );

    expect(tooBig.status).toBe(413);

    const info = await readJson<{ upload: { maxFileSize: number; allowedExtensions: string[] } }>(
      await h.app.request(`/api/public/shares/${share.token}`),
    );

    expect(info.upload).toEqual({ maxFileSize: 1000, allowedExtensions: ["pdf", "png"] });
  });

  it("signs Content-Type, Content-Length and If-None-Match, choosing the type on the server", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "inbox/",
      mode: "upload",
    });

    const res = await h.app.request(
      `/api/public/shares/${share.token}/upload-url`,
      jsonRequest(null, "POST", { filename: "logo.svg", size: 42, contentType: "image/svg+xml" }),
    );

    expect(res.status).toBe(200);

    const body = await readJson<{ url: string; key: string; headers: Record<string, string> }>(res);
    const signedHeaders = new URL(body.url).searchParams.get("X-Amz-SignedHeaders");

    expect(signedHeaders).toBe("content-length;content-type;host;if-none-match");
    expect(body.headers).toEqual({
      "Content-Type": "application/octet-stream",
      "If-None-Match": "*",
    });
    expect(body.key).toBe("logo.svg");

    const pdf = await readJson<{ headers: Record<string, string> }>(
      await h.app.request(
        `/api/public/shares/${share.token}/upload-url`,
        jsonRequest(null, "POST", { filename: "scan.PDF", size: 42 }),
      ),
    );

    expect(pdf.headers["Content-Type"]).toBe("application/pdf");
  });

  it("never targets an existing key and picks a numbered name instead", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    const existing = { body: new Uint8Array([1]), contentType: "text/plain", etag: '"x"' };
    h.store.set("inbox/notes.txt", existing);
    h.store.set("inbox/notes (2).txt", existing);

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "inbox/",
      mode: "both",
    });

    const res = await h.app.request(
      `/api/public/shares/${share.token}/upload-url`,
      jsonRequest(null, "POST", { filename: "notes.txt", size: 3 }),
    );

    const body = await readJson<{ key: string; renamed: boolean; url: string }>(res);

    expect(body.key).toBe("notes (3).txt");
    expect(body.renamed).toBe(true);
    expect(decodeURIComponent(new URL(body.url).pathname)).toEndWith("inbox/notes (3).txt");
  });

  it("validates and normalizes allowed extensions on create and update", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const invalid = await h.app.request(
      "/api/shares",
      jsonRequest(adminCookie, "POST", {
        connectionId,
        bucket: "assets",
        prefix: "inbox/",
        mode: "upload",
        allowedExtensions: ["p d f"],
      }),
    );

    expect(invalid.status).toBe(400);

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "inbox/",
      mode: "upload",
    });

    const patched = await h.app.request(
      `/api/shares/${share.id}`,
      jsonRequest(adminCookie, "PATCH", { allowedExtensions: [".JPG", "jpg"], maxFileSize: 2048 }),
    );

    const { share: updated } = await readJson<{
      share: { allowedExtensions: string[] | null; maxFileSize: number | null };
    }>(patched);

    expect(updated.allowedExtensions).toEqual(["jpg"]);
    expect(updated.maxFileSize).toBe(2048);

    const cleared = await readJson<{ share: { allowedExtensions: string[] | null } }>(
      await h.app.request(
        `/api/shares/${share.id}`,
        jsonRequest(adminCookie, "PATCH", { allowedExtensions: [] }),
      ),
    );

    expect(cleared.share.allowedExtensions).toBeNull();
  });
});

describe("Phase 8 SEC: share downloads and ownership", () => {
  it("counts a capped download only after the object was fetched", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    h.store.set("docs/ok.txt", {
      body: new Uint8Array([1, 2]),
      contentType: "text/plain",
      etag: '"e"',
    });

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      mode: "download",
      maxDownloads: 1,
    });

    const missing = await h.app.request(
      `/api/public/shares/${share.token}/download?subPath=gone.txt`,
    );

    expect(missing.status).toBe(404);

    const [afterMissing] = await h.dbHandle.db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.id, share.id));

    expect(afterMissing?.downloadCount).toBe(0);

    const ok = await h.app.request(`/api/public/shares/${share.token}/download?subPath=ok.txt`);
    expect(ok.status).toBe(200);

    const used = await h.app.request(`/api/public/shares/${share.token}/download?subPath=ok.txt`);
    expect(used.status).toBe(410);
    expect((await readJson<{ code: string }>(used)).code).toBe("DOWNLOAD_LIMIT_REACHED");
  });

  it("does not count uncapped downloads of missing files", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      mode: "download",
    });

    const missing = await h.app.request(
      `/api/public/shares/${share.token}/download?subPath=gone.txt`,
    );

    expect(missing.status).toBe(404);

    const [row] = await h.dbHandle.db.select().from(shareLinks).where(eq(shareLinks.id, share.id));
    expect(row?.downloadCount).toBe(0);
  });

  it("reports expired links with a distinct code", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      mode: "download",
    });

    await h.dbHandle.db
      .update(shareLinks)
      .set({ expiresAt: Date.now() - 1000 })
      .where(eq(shareLinks.id, share.id));

    const res = await h.app.request(`/api/public/shares/${share.token}`);
    expect(res.status).toBe(410);
    expect((await readJson<{ code: string }>(res)).code).toBe("SHARE_EXPIRED");
  });

  it("treats orphaned links as revoked and hands kept links to the deleting admin", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const memberCookie = await createMember(h, adminCookie, "sharer@example.com", [
      { connectionId, bucket: "assets", permissions: ["objects:read", "shares:manage"] },
    ]);

    const share = await createShare(h, memberCookie, {
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      mode: "download",
    });

    const [row] = await h.dbHandle.db.select().from(shareLinks).where(eq(shareLinks.id, share.id));
    const memberId = row!.createdBy!;

    const del = await h.app.request(`/api/users/${memberId}?revokeShares=0`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });

    expect(del.status).toBe(200);

    const [kept] = await h.dbHandle.db.select().from(shareLinks).where(eq(shareLinks.id, share.id));
    expect(kept?.createdBy).not.toBe(memberId);
    expect(kept?.createdBy).toBeTruthy();
    expect((await h.app.request(`/api/public/shares/${share.token}`)).status).toBe(200);

    await h.dbHandle.db
      .update(shareLinks)
      .set({ createdBy: null })
      .where(eq(shareLinks.id, share.id));

    const orphan = await h.app.request(`/api/public/shares/${share.token}`);
    expect(orphan.status).toBe(404);
  });
});

describe("Phase 8 SEC: public folder ZIP and pagination", () => {
  it("streams a ZIP of the shared folder only and counts it as one download", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    const enc = (t: string) => new TextEncoder().encode(t);
    h.store.set("docs/a.txt", { body: enc("alpha"), contentType: "text/plain", etag: '"a"' });
    h.store.set("docs/sub/b.txt", { body: enc("beta"), contentType: "text/plain", etag: '"b"' });
    h.store.set("private/secret.txt", { body: enc("no"), contentType: "text/plain", etag: '"c"' });

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      mode: "download",
      maxDownloads: 5,
    });

    const res = await h.app.request(`/api/public/shares/${share.token}/zip`);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");

    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));

    expect(Object.keys(files).sort()).toEqual(["a.txt", "sub/b.txt"]);
    expect(new TextDecoder().decode(files["sub/b.txt"])).toBe("beta");

    const [row] = await h.dbHandle.db.select().from(shareLinks).where(eq(shareLinks.id, share.id));
    expect(row?.downloadCount).toBe(1);

    const subZip = await h.app.request(`/api/public/shares/${share.token}/zip?subPath=sub/`);
    expect(Object.keys(unzipSync(new Uint8Array(await subZip.arrayBuffer())))).toEqual(["b.txt"]);
  });

  it("refuses ZIP downloads on upload-only links", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "inbox/",
      mode: "upload",
    });

    expect((await h.app.request(`/api/public/shares/${share.token}/zip`)).status).toBe(403);
  });

  it("pages the public folder listing with a continuation token", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    for (let i = 0; i < 501; i++) {
      const name = `docs/file-${String(i).padStart(3, "0")}.txt`;
      h.store.set(name, { body: new Uint8Array([1]), contentType: "text/plain", etag: '"x"' });
    }

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      mode: "download",
    });

    const first = await readJson<{ objects: unknown[]; nextContinuationToken: string | null }>(
      await h.app.request(`/api/public/shares/${share.token}`),
    );

    expect(first.objects).toHaveLength(500);
    expect(first.nextContinuationToken).toBeTruthy();

    const second = await readJson<{
      objects: Array<{ name: string }>;
      nextContinuationToken: string | null;
    }>(
      await h.app.request(
        `/api/public/shares/${share.token}?continuationToken=${encodeURIComponent(first.nextContinuationToken!)}`,
      ),
    );

    expect(second.objects.map((o) => o.name)).toEqual(["file-500.txt"]);
    expect(second.nextContinuationToken).toBeNull();
  });
});

describe("Phase 8 SEC: batched RBAC and scoped search", () => {
  it("loads a member's rules once and matches them in memory", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    await createMember(h, adminCookie, "scoped@example.com", [
      { connectionId, bucket: "assets", prefix: "team/", permissions: ["objects:read"] },
    ]);

    const [member] = await h.dbHandle.db
      .select()
      .from(userTable)
      .where(eq(userTable.email, "scoped@example.com"));

    const scope = await loadScopeEvaluator(h.dbHandle.db, member!, connectionId);
    const target = { connectionId, bucket: "assets", permission: "objects:read" as const };

    expect(scope.rules).toHaveLength(1);
    expect(scope.can({ ...target, key: "team/a.txt" })).toBe(true);
    expect(scope.can({ ...target, key: "teammate/a.txt" })).toBe(false);
    expect(scope.can({ ...target, key: "team/a.txt", permission: "objects:delete" })).toBe(false);

    const adminScope = await loadScopeEvaluator(h.dbHandle.db, { id: "x", role: "admin" });
    expect(adminScope.rules).toBeNull();
  });

  it("returns in-scope hits even when out-of-scope matches dominate the index", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const memberCookie = await createMember(h, adminCookie, "searcher@example.com", [
      { connectionId, bucket: "assets", prefix: "team/", permissions: ["objects:read"] },
    ]);

    for (let i = 0; i < 300; i++) {
      await upsertObjectIndexEntry(h.dbHandle.db, {
        connectionId,
        bucket: "assets",
        key: `other/report-${i}.txt`,
        size: 1,
      });
    }

    for (const key of ["team/report-a.txt", "team/report-b.txt"]) {
      await upsertObjectIndexEntry(h.dbHandle.db, { connectionId, bucket: "assets", key, size: 1 });
    }

    const res = await h.app.request("/api/search?q=report&limit=5", {
      headers: { cookie: memberCookie },
    });

    const { hits } = await readJson<{ hits: Array<{ key: string }> }>(res);

    expect(hits.map((hit) => hit.key).sort()).toEqual(["team/report-a.txt", "team/report-b.txt"]);
  });

  it("denies bulk delete outside the member's delete scope", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    const obj = { body: new Uint8Array([1]), contentType: "text/plain", etag: '"x"' };
    h.store.set("team/a.txt", obj);
    h.store.set("team/b.txt", obj);

    const memberCookie = await createMember(h, adminCookie, "deleter@example.com", [
      {
        connectionId,
        bucket: "assets",
        prefix: "team/",
        permissions: ["objects:read", "objects:delete"],
      },
    ]);

    const denied = await h.app.request(
      "/api/objects/delete",
      jsonRequest(memberCookie, "POST", { connectionId, bucket: "assets", keys: ["other/x.txt"] }),
    );

    expect(denied.status).toBe(403);

    const ok = await h.app.request(
      "/api/objects/delete",
      jsonRequest(memberCookie, "POST", { connectionId, bucket: "assets", prefixes: ["team/"] }),
    );

    expect((await readJson<{ deleted: number }>(ok)).deleted).toBe(2);
  });
});

describe("Phase 8 SEC: overwrite protection and server-verified uploads", () => {
  const existing = { body: new Uint8Array([1, 2, 3]), contentType: "text/plain", etag: '"real"' };

  it("lets upload-only members create new keys but not replace existing ones", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    h.store.set("team/taken.txt", existing);

    const uploader = await createMember(h, adminCookie, "uploader@example.com", [
      { connectionId, bucket: "assets", permissions: ["objects:read", "objects:upload"] },
    ]);

    const editor = await createMember(h, adminCookie, "editor@example.com", [
      {
        connectionId,
        bucket: "assets",
        permissions: ["objects:read", "objects:upload", "objects:edit"],
      },
    ]);

    const presign = (cookie: string, key: string) =>
      h.app.request(
        "/api/objects/presign-put",
        jsonRequest(cookie, "POST", { connectionId, bucket: "assets", key }),
      );

    expect((await presign(uploader, "team/new.txt")).status).toBe(200);

    const denied = await presign(uploader, "team/taken.txt");
    expect(denied.status).toBe(403);
    expect((await readJson<{ code: string }>(denied)).code).toBe("OVERWRITE_FORBIDDEN");
    expect((await presign(editor, "team/taken.txt")).status).toBe(200);

    const proxy = await h.app.request(
      `/api/objects/proxy?connectionId=${connectionId}&bucket=assets&key=team/taken.txt`,
      { method: "PUT", headers: { cookie: uploader }, body: new Uint8Array([9]) },
    );

    expect(proxy.status).toBe(403);

    const multipart = await h.app.request(
      "/api/multipart/create",
      jsonRequest(uploader, "POST", { connectionId, bucket: "assets", key: "team/taken.txt" }),
    );

    expect(multipart.status).toBe(403);
  });

  it("indexes and audits the HEADed size and ETag on /confirm, not the client's", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    h.store.set("team/up.txt", existing);

    const res = await h.app.request(
      "/api/objects/confirm",
      jsonRequest(adminCookie, "POST", {
        connectionId,
        bucket: "assets",
        key: "team/up.txt",
        size: 999_999,
        etag: '"forged"',
      }),
    );

    expect(res.status).toBe(200);

    const [indexed] = await h.dbHandle.db
      .select()
      .from(objectIndex)
      .where(eq(objectIndex.key, "team/up.txt"));

    expect(indexed?.size).toBe(3);
    expect(indexed?.etag).toBe('"real"');

    const [audit] = await h.dbHandle.db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.action, "object.upload"));

    expect(JSON.parse(audit!.metadata)).toMatchObject({ size_bytes: 3, etag: '"real"' });

    const missing = await h.app.request(
      "/api/objects/confirm",
      jsonRequest(adminCookie, "POST", { connectionId, bucket: "assets", key: "team/none.txt" }),
    );

    expect(missing.status).toBe(404);
  });

  it("indexes the HEADed size after /multipart/complete", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    h.state.hook = (name, input) => {
      if (name !== "CompleteMultipartUploadCommand") return null;

      h.store.set(String(input["Key"]), {
        body: new Uint8Array(10),
        contentType: "application/octet-stream",
        etag: '"mp-2"',
      });

      return Promise.resolve({ ETag: '"mp-2"' });
    };

    const res = await h.app.request(
      "/api/multipart/complete",
      jsonRequest(adminCookie, "POST", {
        connectionId,
        bucket: "assets",
        key: "big/file.bin",
        uploadId: "u-1",
        size: 5,
        parts: [{ partNumber: 1, etag: '"p1"' }],
      }),
    );

    expect((await readJson<{ size: number }>(res)).size).toBe(10);

    const [indexed] = await h.dbHandle.db
      .select()
      .from(objectIndex)
      .where(eq(objectIndex.key, "big/file.bin"));

    expect(indexed?.size).toBe(10);
  });
});

describe("Phase 8 SEC: conditional edits and partial bulk deletes", () => {
  const save = (h: Harness, cookie: string, connectionId: string, ifMatch: string | null) =>
    h.app.request(
      "/api/objects/content",
      jsonRequest(cookie, "PUT", {
        connectionId,
        bucket: "assets",
        key: "notes/todo.md",
        content: "# updated",
        ifMatch,
      }),
    );

  it("sends If-Match on save and maps conflicts and deletions to 412 ETAG_CONFLICT", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    h.store.set("notes/todo.md", {
      body: new Uint8Array([1]),
      contentType: "text/markdown",
      etag: '"v1"',
    });

    const stale = await save(h, adminCookie, connectionId, '"v0"');
    expect(stale.status).toBe(412);
    expect(await readJson<{ code: string; currentEtag: string }>(stale)).toMatchObject({
      code: "ETAG_CONFLICT",
      currentEtag: '"v1"',
    });

    const ok = await save(h, adminCookie, connectionId, "v1");
    expect(ok.status).toBe(200);

    const put = h.calls.filter((call) => call.name === "PutObjectCommand").at(-1);
    expect(put?.input["IfMatch"]).toBe('"v1"');

    h.store.delete("notes/todo.md");
    expect((await save(h, adminCookie, connectionId, '"etag-1"')).status).toBe(412);
  });

  it("treats a provider-side precondition failure as a conflict", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    h.store.set("notes/todo.md", {
      body: new Uint8Array([1]),
      contentType: "text/markdown",
      etag: '"v1"',
    });

    h.state.hook = (name) =>
      name === "PutObjectCommand"
        ? Promise.reject(
            makeS3Error("At least one of the pre-conditions failed", "PreconditionFailed", 412),
          )
        : null;

    expect((await save(h, adminCookie, connectionId, '"v1"')).status).toBe(412);
  });

  it("falls back to a plain PUT when the provider rejects conditional writes", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    h.store.set("notes/todo.md", {
      body: new Uint8Array([1]),
      contentType: "text/markdown",
      etag: '"v1"',
    });

    h.state.hook = (name, input) =>
      name === "PutObjectCommand" && input["IfMatch"]
        ? Promise.reject(makeS3Error("Not implemented", "NotImplemented", 501))
        : null;

    const res = await save(h, adminCookie, connectionId, '"v1"');

    expect(res.status).toBe(200);
    expect(h.store.get("notes/todo.md")?.body).toEqual(new TextEncoder().encode("# updated"));
  });

  it("returns partial results and still audits when a delete batch or listing fails", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    const obj = { body: new Uint8Array([1]), contentType: "text/plain", etag: '"x"' };
    h.store.set("keep/a.txt", obj);
    h.store.set("broken/b.txt", obj);

    h.state.hook = (name, input) => {
      if (name === "ListObjectsV2Command" && input["Prefix"] === "broken/") {
        return Promise.reject(makeS3Error("Internal error", "InternalError", 500));
      }

      if (name === "DeleteObjectsCommand") {
        return Promise.reject(makeS3Error("Service unavailable", "SlowDown", 503));
      }

      return null;
    };

    const res = await h.app.request(
      "/api/objects/delete",
      jsonRequest(adminCookie, "POST", {
        connectionId,
        bucket: "assets",
        keys: ["keep/a.txt"],
        prefixes: ["broken/"],
      }),
    );

    expect(res.status).toBe(200);

    const body = await readJson<{ deleted: number; failed: number; failedKeys: string[] }>(res);

    expect(body.deleted).toBe(0);
    expect(body.failedKeys.sort()).toEqual(["broken/", "keep/a.txt"]);

    const [audit] = await h.dbHandle.db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.action, "object.delete"));

    expect(audit?.status).toBe("failed");
    expect(JSON.parse(audit!.metadata)).toMatchObject({ deleted_count: 0, failed_count: 2 });
  });
});

describe("Phase 8 SEC: presign caps, scope transactions and last-admin safety", () => {
  it("caps member presigned GET links at 24 hours but not admin links", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const memberCookie = await createMember(h, adminCookie, "viewer@example.com", [
      { connectionId, bucket: "assets", permissions: ["objects:read"] },
    ]);

    const presign = async (cookie: string) =>
      readJson<{ url: string; expiresIn: number }>(
        await h.app.request(
          "/api/objects/presign-get",
          jsonRequest(cookie, "POST", {
            connectionId,
            bucket: "assets",
            key: "a.txt",
            expiresIn: 604800,
          }),
        ),
      );

    const member = await presign(memberCookie);
    expect(member.expiresIn).toBe(86400);
    expect(new URL(member.url).searchParams.get("X-Amz-Expires")).toBe("86400");
    expect((await presign(adminCookie)).expiresIn).toBe(604800);
  });

  it("keeps the previous scope rules when replacing them fails midway", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    await createMember(h, adminCookie, "scoped2@example.com", [
      { connectionId, bucket: "assets", permissions: ["objects:read"] },
    ]);

    const [member] = await h.dbHandle.db
      .select()
      .from(userTable)
      .where(eq(userTable.email, "scoped2@example.com"));

    // The second rule references a missing connection, so its insert violates the foreign key
    const res = await h.app.request(
      `/api/users/${member!.id}`,
      jsonRequest(adminCookie, "PATCH", {
        scopes: [
          { connectionId, bucket: "other", permissions: ["objects:read"] },
          { connectionId: "missing-connection", permissions: ["objects:read"] },
        ],
      }),
    );

    expect(res.status).toBeGreaterThanOrEqual(400);

    const rules = await h.dbHandle.db
      .select()
      .from(connectionPermissions)
      .where(eq(connectionPermissions.userId, member!.id));

    expect(rules.map((r) => r.bucket)).toEqual(["assets"]);
  });

  it("never lets concurrent demotions remove the last admin", async () => {
    const h = await bootHarness();
    const { adminCookie } = await setupAdmin(h);

    await h.app.request(
      "/api/users",
      jsonRequest(adminCookie, "POST", {
        name: "Second",
        email: "second@example.com",
        role: "admin",
        password: "SecondAdmin#2026!",
        mustChangePassword: false,
      }),
    );

    const admins = await h.dbHandle.db.select().from(userTable).where(eq(userTable.role, "admin"));
    expect(admins).toHaveLength(2);

    const results = await Promise.all(
      admins.map((a) =>
        h.app.request(`/api/users/${a.id}`, jsonRequest(adminCookie, "PATCH", { role: "member" })),
      ),
    );

    const remaining = await h.dbHandle.db
      .select()
      .from(userTable)
      .where(eq(userTable.role, "admin"));

    expect(remaining).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);

    // The guard lives in the UPDATE itself: with one Admin left it matches no rows
    const guarded = await h.dbHandle.db
      .update(userTable)
      .set({ role: "member" })
      .where(and(eq(userTable.id, remaining[0]!.id), moreThanOneAdminSql()))
      .returning();

    expect(guarded).toHaveLength(0);
  });
});

describe("Phase 8 SEC: proxied multipart and client upload config", () => {
  it("streams a proxied part to UploadPart and returns its ETag", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    h.state.hook = (name) =>
      name === "UploadPartCommand" ? Promise.resolve({ ETag: '"part-etag"' }) : null;

    const qs = new URLSearchParams({
      connectionId,
      bucket: "assets",
      key: "big/video.mp4",
      uploadId: "up-1",
      partNumber: "3",
    });

    const res = await h.app.request(`/api/multipart/proxy-part?${qs}`, {
      method: "PUT",
      headers: {
        cookie: adminCookie,
        "content-type": "application/octet-stream",
        "content-length": "10",
      },
      body: new Uint8Array(10),
    });

    expect(res.status).toBe(200);
    expect(await readJson<{ etag: string; partNumber: number }>(res)).toEqual({
      partNumber: 3,
      etag: '"part-etag"',
    });

    const call = h.calls.find((c) => c.name === "UploadPartCommand");
    expect(call?.input).toMatchObject({ PartNumber: 3, UploadId: "up-1", ContentLength: 10 });

    const tooBig = await h.app.request(`/api/multipart/proxy-part?${qs}`, {
      method: "PUT",
      headers: {
        cookie: adminCookie,
        "content-type": "application/octet-stream",
        "content-length": String(200 * 1024 * 1024),
      },
      body: new Uint8Array(1),
    });

    expect(tooBig.status).toBe(413);
  });

  it("exposes KOVA_MAX_UPLOAD_CONCURRENCY on /api/auth/me", async () => {
    const h = await bootHarness({ envOverrides: { KOVA_MAX_UPLOAD_CONCURRENCY: "6" } });
    const { adminCookie } = await setupAdmin(h);

    const me = await readJson<{ uploads: { maxConcurrency: number; proxyPartMaxBytes: number } }>(
      await h.app.request("/api/auth/me", { headers: { cookie: adminCookie } }),
    );

    expect(me.uploads.maxConcurrency).toBe(6);
    expect(me.uploads.proxyPartMaxBytes).toBeGreaterThan(5 * 1024 * 1024);
  });
});

describe("Phase 8 SEC: separated secrets", () => {
  it("uses KOVA_AUTH_SECRET when set and the legacy derivation otherwise", () => {
    const legacy = createHmac("sha256", TEST_KEY)
      .update("kova:better-auth:session-secret:v1")
      .digest("hex");

    expect(resolveAuthSecret(makeEnv())).toBe(legacy);

    const dedicated = "a".repeat(40);
    expect(resolveAuthSecret(makeEnv({ KOVA_AUTH_SECRET: dedicated }))).toBe(dedicated);
    expect(deriveShareCookieKey(makeEnv()).equals(Buffer.from(TEST_KEY))).toBe(false);
  });

  it("issues unlock cookies with the derived key and still accepts legacy cookies", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);
    h.store.set("docs/a.txt", {
      body: new Uint8Array([1]),
      contentType: "text/plain",
      etag: '"a"',
    });

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      mode: "download",
      password: "open-sesame",
    });

    const cookieName = `kova_share_${share.token}`;

    const [row] = await h.dbHandle.db.select().from(shareLinks).where(eq(shareLinks.id, share.id));
    const iat = Math.floor(Date.now() / 1000);
    const fingerprint = createHash("sha256").update(row!.passwordHash!).digest("hex").slice(0, 16);

    const legacySig = createHmac("sha256", TEST_KEY)
      .update(`kova:share-unlock:${share.token}:${iat}:${fingerprint}`)
      .digest("hex");

    const legacyRes = await h.app.request(`/api/public/shares/${share.token}`, {
      headers: { cookie: `${cookieName}=${iat}.${legacySig}` },
    });

    expect((await readJson<{ locked: boolean }>(legacyRes)).locked).toBe(false);

    const unlock = await h.app.request(
      `/api/public/shares/${share.token}/unlock`,
      jsonRequest(null, "POST", { password: "open-sesame" }),
    );

    const issued = /kova_share_[^=]+=([^;]+)/.exec(unlock.headers.get("set-cookie") ?? "")?.[1];

    expect(issued).toBeTruthy();
    expect(issued).not.toBe(`${iat}.${legacySig}`);

    const forged = await h.app.request(`/api/public/shares/${share.token}`, {
      headers: { cookie: `${cookieName}=${iat}.${"0".repeat(64)}` },
    });

    expect((await readJson<{ locked: boolean }>(forged)).locked).toBe(true);
  });
});

describe("Phase 8 SEC: share tokens hashed at rest", () => {
  it("stores only the token hash plus an encrypted copy and still re-displays the URL", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    const share = await createShare(h, adminCookie, {
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      mode: "download",
    });

    const [row] = await h.dbHandle.db.select().from(shareLinks).where(eq(shareLinks.id, share.id));

    expect(row?.token).toBe(hashShareToken(share.token));
    expect(row?.tokenEnc).not.toContain(share.token);

    const { shares } = await readJson<{ shares: Array<{ token: string; url: string }> }>(
      await h.app.request("/api/shares", { headers: { cookie: adminCookie } }),
    );

    expect(shares[0]?.url).toBe(`https://kova.example.com/s/${share.token}`);
    expect((await h.app.request(`/api/public/shares/${share.token}`)).status).toBe(200);
    expect((await h.app.request(`/api/public/shares/${row!.token}`)).status).toBe(404);
  });

  it("migrates legacy plaintext tokens at startup and lazily on first use", async () => {
    const h = await bootHarness();
    const { connectionId } = await setupAdmin(h);
    const [admin] = await h.dbHandle.db.select().from(userTable).limit(1);

    const legacyRow = (id: string, token: string) => ({
      id,
      token,
      connectionId,
      bucket: "assets",
      prefix: "docs/",
      targetKind: "folder" as const,
      mode: "download" as const,
      createdBy: admin!.id,
      createdAt: Date.now(),
    });

    await h.dbHandle.db.insert(shareLinks).values(legacyRow("legacy-1", "legacyTokenAAAA"));

    expect(await hashLegacyShareTokens(h.dbHandle.db, createSecretCrypto(TEST_KEY))).toBe(1);

    const [migrated] = await h.dbHandle.db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.id, "legacy-1"));

    expect(migrated?.token).toBe(hashShareToken("legacyTokenAAAA"));
    expect((await h.app.request("/api/public/shares/legacyTokenAAAA")).status).toBe(200);

    await h.dbHandle.db.insert(shareLinks).values(legacyRow("legacy-2", "legacyTokenBBBB"));

    expect((await h.app.request("/api/public/shares/legacyTokenBBBB")).status).toBe(200);

    const [lazy] = await h.dbHandle.db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.id, "legacy-2"));

    expect(lazy?.token).toBe(hashShareToken("legacyTokenBBBB"));
    expect(lazy?.tokenEnc).toBeTruthy();
  });
});

describe("Phase 8 SEC: OIDC linking and rate limits", () => {
  it("links pre-provisioned OIDC users by verified email unless disabled", () => {
    expect(makeEnv().KOVA_OIDC_ALLOW_IMPLICIT_LINKING).toBe(true);

    const disabled = makeEnv({ KOVA_OIDC_ALLOW_IMPLICIT_LINKING: "false" });
    expect(disabled.KOVA_OIDC_ALLOW_IMPLICIT_LINKING).toBe(false);

    const dbHandle = createDatabase(disabled);
    handles.push(dbHandle);
    const auth = createAuth(dbHandle.db, disabled);
    expect(auth.options.account?.accountLinking?.disableImplicitLinking).toBe(true);
  });

  it("locks an account after repeated failed sign-ins without affecting other accounts", async () => {
    const h = await bootHarness();
    const { adminCookie, connectionId } = await setupAdmin(h);

    await createMember(h, adminCookie, "target@example.com", [
      { connectionId, permissions: ["objects:read"] },
    ]);

    const signIn = (email: string, password: string) =>
      h.app.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://kova.example.com" },
        body: JSON.stringify({ email, password }),
      });

    for (let i = 0; i < 10; i++) {
      expect((await signIn("target@example.com", "WrongPassword#1!")).status).toBe(401);
    }

    const locked = await signIn("Target@Example.com", "MemberPass#2026!");
    expect(locked.status).toBe(429);
    expect(locked.headers.get("retry-after")).toBeTruthy();

    expect((await signIn("admin@example.com", "KovaAdmin#2026!")).status).toBe(200);
  });

  it("keys heavy-endpoint limits by the caller identity when provided", async () => {
    const limited = new Hono();

    limited.use(
      "*",
      createRateLimiter({
        windowMs: 60_000,
        max: 2,
        keyPrefix: "zip",
        ipResolver: createClientIpResolver(undefined),
        keyFn: (c) => c.req.header("x-user"),
      }),
    );
    limited.get("/", (c) => c.text("ok"));

    const hit = (user: string) => limited.request("/", { headers: { "x-user": user } });

    expect((await hit("alice")).status).toBe(200);
    expect((await hit("alice")).status).toBe(200);
    expect((await hit("alice")).status).toBe(429);
    expect((await hit("bob")).status).toBe(200);
  });
});

describe("Phase 8 SEC: CSP hashes and request-time SSRF checks", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  it("allows the SPA's inline scripts by hash instead of 'unsafe-inline'", async () => {
    const inline = "(function(){document.documentElement.classList.add('dark')})();";

    expect(
      inlineScriptHashes(`<script>${inline}</script><script type="module" src="/a.js"></script>`),
    ).toEqual([`'sha256-${createHash("sha256").update(inline).digest("base64")}'`]);

    const staticDir = mkdtempSync(join(tmpdir(), "kova-csp-"));
    tempDirs.push(staticDir);
    writeFileSync(
      join(staticDir, "index.html"),
      `<html><head><script>${inline}</script></head></html>`,
    );

    const env = makeEnv();
    const dbHandle = createDatabase(env);
    handles.push(dbHandle);
    await runAutoMigrations(dbHandle);

    const app = createApp({ env, dbHandle, auth: createAuth(dbHandle.db, env), staticDir });
    const csp = (await app.request("/")).headers.get("content-security-policy") ?? "";
    const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src")) ?? "";

    expect(scriptSrc).not.toContain("unsafe-inline");
    expect(scriptSrc).toContain(inlineScriptHashes(`<script>${inline}</script>`)[0]!);
  });

  it("re-resolves endpoint hosts per request and caches the verdict briefly", async () => {
    const lookups: string[] = [];

    const guard = createEndpointGuard({
      allowPrivateEndpoints: false,
      lookupHost: async (host) => {
        lookups.push(host);

        return host === "rebind.example"
          ? { allowed: false, reason: "private" }
          : { allowed: true };
      },
    });

    await guard.assertHostAllowed("s3.example.com");
    await guard.assertHostAllowed("s3.example.com");
    expect(lookups).toEqual(["s3.example.com"]);
    await expect(guard.assertHostAllowed("rebind.example")).rejects.toMatchObject({
      Code: "ENDPOINT_BLOCKED",
    });

    const open = createEndpointGuard({
      allowPrivateEndpoints: true,
      lookupHost: async () => {
        throw new Error("must not resolve");
      },
    });

    await open.assertHostAllowed("10.0.0.5");
  });

  it("blocks S3 requests whose endpoint now resolves to a private address", async () => {
    const crypto = createSecretCrypto(TEST_KEY);

    const guard = createEndpointGuard({
      allowPrivateEndpoints: false,
      lookupHost: async () => ({ allowed: false, reason: "resolves to 127.0.0.1" }),
    });

    const pool = new S3ClientPool(crypto, undefined, guard);

    const client = pool.getClient({
      id: "c1",
      provider: "minio",
      endpoint: "https://rebind.example",
      region: "us-east-1",
      forcePathStyle: true,
      accessKeyEnc: crypto.encrypt("AKIA"),
      secretKeyEnc: crypto.encrypt("SECRET"),
      updatedAt: 1,
    });

    await expect(client.send(new ListBucketsCommand({}))).rejects.toMatchObject({
      Code: "ENDPOINT_BLOCKED",
    });

    pool.destroyAll();
  });
});
