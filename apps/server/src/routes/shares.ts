import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { desc, eq, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { ulid } from "ulidx";
import { z } from "zod";
import { shareModeSchema } from "@kova/shared";
import { recordActivity } from "../audit/writer";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { hasScopePermission } from "../auth/rbac-check";
import type { KovaDb } from "../db/client";
import { connections, shareLinks } from "../db/schema";
import type { KovaEnv } from "../env";
import {
  compareNullableNumbers,
  compareNullableStrings,
  paginateRows,
  parseCsvFilter,
  parseTableQuery,
} from "../http/table-query";
import type { S3ClientPool } from "../storage/client-pool";
import { normalizeS3Error } from "../storage/errors";

const createShareSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  prefix: z.string().default(""),
  mode: shareModeSchema.default("download"),
  password: z.string().min(4).max(128).nullable().optional(),
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .nullable()
    .optional(),
  maxDownloads: z.number().int().min(1).max(1_000_000).nullable().optional(),
});

const unlockShareSchema = z.object({
  password: z.string().min(1),
});

const publicUploadSchema = z.object({
  filename: z.string().min(1).max(255),
  contentType: z.string().default("application/octet-stream"),
});

/**
 * Strict prefix jail sanitizer: blocks `..`, leading `/`, backslashes, and null bytes.
 */
export function sanitizeShareSubPath(subPath: string): string | null {
  if (subPath.includes("\0") || subPath.includes("\\")) return null;
  const trimmed = subPath.replace(/^\/+/, "");

  if (subPath.startsWith("/")) return null;
  const segments = trimmed.split("/");

  if (segments.some((s) => s === "..")) return null;

  return trimmed;
}

function signUnlockCookie(token: string, secret: string): string {
  return createHmac("sha256", secret).update(`kova:share-unlock:${token}`).digest("hex");
}

function verifyUnlockCookie(cookieVal: string | undefined, token: string, secret: string): boolean {
  if (!cookieVal) return false;
  const expected = signUnlockCookie(token, secret);
  const a = Buffer.from(cookieVal);
  const b = Buffer.from(expected);

  return a.length === b.length && timingSafeEqual(a, b);
}

export function createSharesRoutes(deps: { db: KovaDb; env: KovaEnv; clientPool: S3ClientPool }) {
  const { db, env } = deps;
  const app = new Hono<{ Variables: AppVariables }>();

  // List shares: Admins see all; Members see links matching their shares:manage scopes
  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const tq = parseTableQuery((k) => c.req.query(k), 50);
    const modeFilter = parseCsvFilter(c.req.query("mode"));
    const protectionFilter = parseCsvFilter(c.req.query("protection"));
    const statusFilter = parseCsvFilter(c.req.query("status"));

    const rows = await db.select().from(shareLinks).orderBy(desc(shareLinks.createdAt));
    const now = Date.now();
    const baseUrl = env.KOVA_BASE_URL.replace(/\/+$/, "");

    const visible = [];

    for (const row of rows) {
      if (currentUser.role !== "admin") {
        const canManage = await hasScopePermission(db, currentUser, {
          connectionId: row.connectionId,
          bucket: row.bucket,
          key: row.prefix,
          permission: "shares:manage",
        });

        if (!canManage) continue;

        if (row.createdBy !== currentUser.id) {
          const canDeleteScope = await hasScopePermission(db, currentUser, {
            connectionId: row.connectionId,
            bucket: row.bucket,
            key: row.prefix,
            permission: "objects:delete",
          });

          if (!canDeleteScope) continue;
        }
      }

      if (modeFilter.size > 0 && !modeFilter.has(row.mode.toLowerCase())) {
        continue;
      }

      const passwordProtected = Boolean(row.passwordHash);

      if (protectionFilter.size > 0) {
        const prot = passwordProtected ? "password" : "public";

        if (!protectionFilter.has(prot)) continue;
      }

      const isExpired =
        (row.expiresAt !== null && row.expiresAt <= now) ||
        (row.maxDownloads !== null && row.downloadCount >= row.maxDownloads);

      if (statusFilter.size > 0) {
        const st = isExpired ? "expired" : "active";

        if (!statusFilter.has(st)) continue;
      }

      if (tq.q) {
        const haystack = `${row.bucket}/${row.prefix} ${row.token} ${row.mode}`.toLowerCase();

        if (!haystack.includes(tq.q)) continue;
      }

      visible.push({
        id: row.id,
        token: row.token,
        url: `${baseUrl}/s/${row.token}`,
        connectionId: row.connectionId,
        bucket: row.bucket,
        prefix: row.prefix,
        mode: row.mode,
        passwordProtected,
        expiresAt: row.expiresAt,
        maxDownloads: row.maxDownloads,
        downloadCount: row.downloadCount,
        createdBy: row.createdBy,
        createdAt: row.createdAt,
      });
    }

    const dir = tq.sortDir === "asc" ? 1 : -1;
    visible.sort((a, b) => {
      if (tq.sortBy === "bucket") {
        return compareNullableStrings(`${a.bucket}/${a.prefix}`, `${b.bucket}/${b.prefix}`) * dir;
      }

      if (tq.sortBy === "mode") return compareNullableStrings(a.mode, b.mode) * dir;

      if (tq.sortBy === "downloadCount") {
        return compareNullableNumbers(a.downloadCount, b.downloadCount) * dir;
      }

      if (tq.sortBy === "expiresAt") {
        return compareNullableNumbers(a.expiresAt, b.expiresAt) * dir;
      }

      return (
        compareNullableNumbers(a.createdAt, b.createdAt) * (tq.sortBy === "createdAt" ? dir : -1)
      );
    });

    const { items, pagination } = paginateRows(
      visible,
      tq.page,
      tq.hasPaginationParams ? tq.pageSize : Math.max(visible.length, 50),
    );

    return c.json({
      shares: items,
      pagination,
    });
  });

  // Create scoped share link
  app.post("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = createShareSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid share link payload", code: "VALIDATION_ERROR" }, 400);
    }

    const data = parsed.data;

    const allowed = await hasScopePermission(db, currentUser, {
      connectionId: data.connectionId,
      bucket: data.bucket,
      key: data.prefix,
      permission: "shares:manage",
    });

    if (!allowed) {
      return c.json({ error: "Share management permission required", code: "FORBIDDEN" }, 403);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, data.connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const token = randomBytes(12).toString("base64url");

    const passwordHash = data.password
      ? await Bun.password.hash(data.password, { algorithm: "argon2id" })
      : null;

    const now = Date.now();
    const expiresAt = data.expiresInHours ? now + data.expiresInHours * 3600_000 : null;

    const [created] = await db
      .insert(shareLinks)
      .values({
        id: ulid(),
        token,
        connectionId: data.connectionId,
        bucket: data.bucket,
        prefix: data.prefix,
        mode: data.mode,
        passwordHash,
        expiresAt,
        maxDownloads: data.maxDownloads ?? null,
        downloadCount: 0,
        createdBy: currentUser.id,
        createdAt: now,
      })
      .returning();

    await recordActivity(db, {
      category: "share",
      action: "share.create",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      connectionId: conn.id,
      connectionName: conn.name,
      bucket: data.bucket,
      key: data.prefix || null,
      ipAddress: c.get("clientIp"),
      metadata: {
        token_id: created!.id,
        mode: data.mode,
        expires_at: expiresAt,
        password_protected: Boolean(passwordHash),
      },
    });

    return c.json(
      {
        share: {
          id: created!.id,
          token: created!.token,
          url: `${env.KOVA_BASE_URL.replace(/\/+$/, "")}/s/${created!.token}`,
          mode: created!.mode,
          passwordProtected: Boolean(passwordHash),
          expiresAt,
          maxDownloads: created!.maxDownloads,
        },
      },
      201,
    );
  });

  // Revoke share link
  app.delete("/:id", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const id = c.req.param("id");
    const [existing] = await db.select().from(shareLinks).where(eq(shareLinks.id, id)).limit(1);

    if (!existing) {
      return c.json({ error: "Share link not found", code: "NOT_FOUND" }, 404);
    }

    if (currentUser.role !== "admin" && existing.createdBy !== currentUser.id) {
      const canDelete = await hasScopePermission(db, currentUser, {
        connectionId: existing.connectionId,
        bucket: existing.bucket,
        key: existing.prefix,
        permission: "objects:delete",
      });

      if (!canDelete) {
        return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
      }
    }

    await db.delete(shareLinks).where(eq(shareLinks.id, id));

    await recordActivity(db, {
      category: "share",
      action: "share.revoke",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      connectionId: existing.connectionId,
      bucket: existing.bucket,
      key: existing.prefix || null,
      ipAddress: c.get("clientIp"),
      metadata: { token_id: existing.id },
    });

    return c.json({ ok: true });
  });

  return app;
}

export function createPublicSharesRoutes(deps: {
  db: KovaDb;
  env: KovaEnv;
  clientPool: S3ClientPool;
}) {
  const { db, env, clientPool } = deps;
  const app = new Hono<{ Variables: AppVariables }>();
  const isHttps = env.KOVA_BASE_URL.startsWith("https://");

  async function resolveActiveShare(token: string) {
    const [share] = await db.select().from(shareLinks).where(eq(shareLinks.token, token)).limit(1);

    if (!share) return null;

    if (share.expiresAt && share.expiresAt < Date.now()) return null;

    if (share.maxDownloads !== null && share.downloadCount >= share.maxDownloads) {
      return null;
    }

    return share;
  }

  function isUnlocked(c: Context, share: typeof shareLinks.$inferSelect) {
    if (!share.passwordHash) return true;
    const cookieVal = getCookie(c, `kova_share_${share.token}`);

    return verifyUnlockCookie(cookieVal, share.token, env.KOVA_ENCRYPTION_KEY);
  }

  // Public share metadata & prefix-jailed object listing
  app.get("/:token", async (c) => {
    const token = c.req.param("token");
    const share = await resolveActiveShare(token);

    if (!share) {
      return c.json({ error: "Share link not found or expired", code: "NOT_FOUND" }, 404);
    }

    // Zero filename or bucket leakage before password unlock
    if (!isUnlocked(c, share)) {
      return c.json({
        locked: true,
        mode: share.mode,
      });
    }

    const subPathRaw = c.req.query("subPath") ?? "";
    const safeSub = sanitizeShareSubPath(subPathRaw);

    if (safeSub === null) {
      return c.json({ error: "Invalid path", code: "INVALID_PATH" }, 400);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, share.connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Share target unavailable", code: "NOT_FOUND" }, 404);
    }

    const fullPrefix = `${share.prefix}${safeSub}`;

    try {
      const client = clientPool.getClient(conn);

      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: share.bucket,
          Prefix: fullPrefix || undefined,
          Delimiter: "/",
          MaxKeys: 500,
        }),
      );

      const stripBase = (k: string) =>
        k.startsWith(share.prefix) ? k.slice(share.prefix.length) : k;

      return c.json({
        locked: false,
        mode: share.mode,
        expiresAt: share.expiresAt,
        subPath: safeSub,
        prefixes: (res.CommonPrefixes ?? [])
          .map((p) => p.Prefix)
          .filter((p): p is string => Boolean(p))
          .map(stripBase),
        objects: (res.Contents ?? [])
          .filter((o): o is NonNullable<typeof o> & { Key: string } =>
            Boolean(o.Key && o.Key !== fullPrefix),
          )
          .map((o) => ({
            subPath: stripBase(o.Key),
            name: o.Key.split("/").pop() ?? o.Key,
            size: o.Size ?? 0,
            lastModified: o.LastModified?.toISOString() ?? null,
          })),
      });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }
  });

  // Password unlock endpoint -> sets signed HttpOnly cookie
  app.post("/:token/unlock", async (c) => {
    const token = c.req.param("token");
    const share = await resolveActiveShare(token);

    if (!share) {
      return c.json({ error: "Share link not found or expired" }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = unlockShareSchema.safeParse(body);

    if (!parsed.success || !share.passwordHash) {
      return c.json({ error: "Passcode required" }, 400);
    }

    const valid = await Bun.password.verify(parsed.data.password, share.passwordHash);

    if (!valid) {
      await recordActivity(db, {
        category: "share",
        action: "share.unlock_failed",
        status: "failed",
        actorType: "share_link",
        actorId: share.id,
        actorName: `share:${share.token.slice(0, 6)}`,
        connectionId: share.connectionId,
        bucket: share.bucket,
        key: share.prefix || null,
        ipAddress: c.get("clientIp"),
        metadata: { token_id: share.id },
      });

      return c.json({ error: "Incorrect passcode", code: "INVALID_PASSCODE" }, 401);
    }

    setCookie(
      c,
      `kova_share_${share.token}`,
      signUnlockCookie(share.token, env.KOVA_ENCRYPTION_KEY),
      {
        httpOnly: true,
        sameSite: "Lax",
        secure: isHttps,
        path: "/",
        maxAge: 60 * 60 * 12,
      },
    );

    return c.json({ ok: true });
  });

  // Prefix-jailed download redirect (302 presigned GET + atomic download_count)
  app.get("/:token/download", async (c) => {
    const token = c.req.param("token");
    const share = await resolveActiveShare(token);

    if (!share) {
      return c.json({ error: "Share link not found or expired" }, 404);
    }

    if (share.mode === "upload") {
      return c.json({ error: "Downloads are disabled on this link" }, 403);
    }

    if (!isUnlocked(c, share)) {
      return c.json({ error: "Passcode required", code: "LOCKED" }, 401);
    }

    const subPathRaw = c.req.query("subPath") ?? "";
    const safeSub = sanitizeShareSubPath(subPathRaw);

    if (safeSub === null) {
      return c.json({ error: "Invalid path", code: "INVALID_PATH" }, 400);
    }

    const fullKey = `${share.prefix}${safeSub}`;

    if (!fullKey) {
      return c.json({ error: "Object path is required" }, 400);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, share.connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Share target unavailable" }, 404);
    }

    await db
      .update(shareLinks)
      .set({ downloadCount: sql`${shareLinks.downloadCount} + 1` })
      .where(eq(shareLinks.id, share.id));

    await recordActivity(db, {
      category: "share",
      action: "share.download",
      actorType: "share_link",
      actorId: share.id,
      actorName: `share:${share.token.slice(0, 6)}`,
      connectionId: conn.id,
      connectionName: conn.name,
      bucket: share.bucket,
      key: fullKey,
      ipAddress: c.get("clientIp"),
      metadata: { token_id: share.id, downloaded_key: fullKey },
    });

    const client = clientPool.getClient(conn);
    const filename = fullKey.split("/").pop() || "download";

    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: share.bucket,
        Key: fullKey,
        ResponseContentDisposition: `attachment; filename="${filename.replace(/"/g, "")}"`,
      }),
      { expiresIn: 300 },
    );

    return c.redirect(url, 302);
  });

  // Prefix-jailed public upload presign (for mode: upload | both)
  app.post("/:token/upload-url", async (c) => {
    const token = c.req.param("token");
    const share = await resolveActiveShare(token);

    if (!share) {
      return c.json({ error: "Share link not found or expired" }, 404);
    }

    if (share.mode === "download") {
      return c.json({ error: "Uploads are disabled on this link" }, 403);
    }

    if (!isUnlocked(c, share)) {
      return c.json({ error: "Passcode required", code: "LOCKED" }, 401);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = publicUploadSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid upload request" }, 400);
    }

    const safeName = sanitizeShareSubPath(parsed.data.filename);

    if (!safeName) {
      return c.json({ error: "Invalid filename", code: "INVALID_PATH" }, 400);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, share.connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Share target unavailable" }, 404);
    }

    const basePrefix =
      share.prefix && !share.prefix.endsWith("/") ? `${share.prefix}/` : share.prefix;

    const fullKey = `${basePrefix}${safeName}`;

    const client = clientPool.getClient(conn);

    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: share.bucket,
        Key: fullKey,
        ContentType: parsed.data.contentType,
      }),
      { expiresIn: 600 },
    );

    await recordActivity(db, {
      category: "share",
      action: "share.upload",
      actorType: "share_link",
      actorId: share.id,
      actorName: `share:${share.token.slice(0, 6)}`,
      connectionId: conn.id,
      connectionName: conn.name,
      bucket: share.bucket,
      key: fullKey,
      ipAddress: c.get("clientIp"),
      metadata: { token_id: share.id },
    });

    return c.json({ url, key: fullKey });
  });

  return app;
}
