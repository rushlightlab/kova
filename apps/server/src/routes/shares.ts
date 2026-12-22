import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type GetObjectCommandOutput,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { LRUCache } from "lru-cache";
import { ulid } from "ulidx";
import { z } from "zod";
import {
  buildContentDisposition,
  isSafeObjectKey,
  sanitizeDispositionFilename,
  shareModeSchema,
  shareTargetKindSchema,
  type ScopePermission,
} from "@kova/shared";
import { recordActivity } from "../audit/writer";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { deriveShareCookieKey, shareCookieVerifyKeys } from "../auth/secrets";
import { hashLegacyShareTokens, hashShareToken, revealShareToken } from "../auth/share-tokens";
import type { SecretCrypto } from "../crypto/aes";
import { eq as eqShare } from "drizzle-orm";
import {
  ruleMatchesScope as shareRuleMatchesScope,
  type ScopePermission as ShareScopePermission,
} from "@kova/shared";
import { hasScopePermission } from "../auth/rbac-check";
import { connectionPermissions as shareConnPermissions } from "../db/schema";
import type { KovaDb } from "../db/client";
import { connections, shareLinks, user as userTable } from "../db/schema";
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
import { objectExists } from "../storage/object-exists";
import { createZipStream, MAX_ZIP_TOTAL_BYTES } from "../storage/zip-stream";
import {
  fileExtension,
  MAX_SINGLE_PUT_BYTES,
  normalizeAllowedExtensions,
  numberedKeyVariant,
  parseAllowedExtensions,
  resolveUploadContentType,
} from "../storage/upload-policy";

const UNLOCK_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 12;
const MAX_FAILED_UNLOCKS_PER_SHARE = 10;

const passcodeSchema = z
  .string()
  .min(4, "Passcode must be at least 4 characters")
  .max(128, "Passcode must be 128 characters or fewer");

const maxFileSizeSchema = z.number().int().min(1).max(MAX_SINGLE_PUT_BYTES).nullable().optional();

const allowedExtensionsSchema = z.array(z.string().max(20)).max(50).nullable().optional();

const createShareSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  prefix: z.string().default(""),
  targetKind: shareTargetKindSchema.optional(),
  mode: shareModeSchema.default("download"),
  password: passcodeSchema.nullable().optional(),
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .nullable()
    .optional(),
  maxDownloads: z.number().int().min(1).max(1_000_000).nullable().optional(),
  maxFileSize: maxFileSizeSchema,
  allowedExtensions: allowedExtensionsSchema,
});

const updateShareSchema = z.object({
  mode: shareModeSchema.optional(),
  password: passcodeSchema.nullable().optional(),
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .nullable()
    .optional(),
  maxDownloads: z.number().int().min(1).max(1_000_000).nullable().optional(),
  maxFileSize: maxFileSizeSchema,
  allowedExtensions: allowedExtensionsSchema,
});

function toShareDto(row: typeof shareLinks.$inferSelect, baseUrl: string, crypto: SecretCrypto) {
  // An undecryptable copy (lost KOVA_ENCRYPTION_KEY) keeps the link working but not re-copyable
  const token = revealShareToken(crypto, row.tokenEnc) ?? "";

  return {
    id: row.id,
    token,
    url: token ? `${baseUrl}/s/${token}` : "",
    connectionId: row.connectionId,
    bucket: row.bucket,
    prefix: row.prefix,
    targetKind: row.targetKind,
    mode: row.mode,
    passwordProtected: Boolean(row.passwordHash),
    expiresAt: row.expiresAt,
    maxDownloads: row.maxDownloads,
    downloadCount: row.downloadCount,
    maxFileSize: row.maxFileSize,
    allowedExtensions: parseAllowedExtensions(row.allowedExtensions),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

const unlockShareSchema = z.object({
  password: z.string().min(1).max(128),
});

const publicUploadSchema = z.object({
  filename: z.string().min(1).max(255),
  size: z.number().int().min(0),
  // Ignored: Kova chooses the stored Content-Type from the file extension
  contentType: z.string().optional(),
});

const MAX_UNIQUE_NAME_ATTEMPTS = 20;
const PUBLIC_LIST_PAGE_SIZE = 500;
const MAX_PUBLIC_ZIP_FILES = 1000;

type ShareRow = typeof shareLinks.$inferSelect;

interface ShareUnavailable {
  status: 404 | 410;
  code: "NOT_FOUND" | "SHARE_EXPIRED" | "DOWNLOAD_LIMIT_REACHED";
  error: string;
}

type ShareLookup =
  | { share: ShareRow; unavailable: null }
  | { share: null; unavailable: ShareUnavailable };

const SHARE_REVOKED: ShareUnavailable = {
  status: 404,
  code: "NOT_FOUND",
  error: "This share link does not exist or was revoked.",
};

const SHARE_EXPIRED: ShareUnavailable = {
  status: 410,
  code: "SHARE_EXPIRED",
  error: "This share link has expired.",
};

const SHARE_LIMIT_REACHED: ShareUnavailable = {
  status: 410,
  code: "DOWNLOAD_LIMIT_REACHED",
  error: "This share link has reached its download limit.",
};

/**
 * Strict prefix jail sanitizer: blocks `.` and `..`, leading `/`, backslashes,
 * ASCII control bytes, Windows drive-letter prefixes, and excessive lengths.
 */
export function sanitizeShareSubPath(subPath: string): string | null {
  if (subPath.length > 512) return null;

  if (subPath.includes("\0") || subPath.includes("\\") || subPath.startsWith("/")) return null;

  for (let i = 0; i < subPath.length; i++) {
    const code = subPath.charCodeAt(i);

    if (code <= 0x1f || code === 0x7f) return null;
  }

  const trimmed = subPath.replace(/^\/+/, "");
  const segments = trimmed.split("/");

  if (/^[A-Za-z]:/.test(segments[0] ?? "")) return null;

  if (segments.some((s) => s === "." || s === "..")) return null;

  return trimmed;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();

  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

function parseHttpOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;

  try {
    const parsed = new URL(raw);

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves the public origin for `/s/:token` share links.
 * In non-production setups where `KOVA_BASE_URL` is a loopback address, allows matching
 * local dev origins (such as Vite on `:5173`) from `Origin` / `Referer`.
 */
export function resolveShareBaseUrl(headers: Headers, env: KovaEnv): string {
  const configuredBase = env.KOVA_BASE_URL.replace(/\/+$/, "");
  const configuredUrl = new URL(env.KOVA_BASE_URL);

  if (!isLoopbackHostname(configuredUrl.hostname) || env.NODE_ENV === "production") {
    return configuredBase;
  }

  const devOrigins = new Set<string>([
    configuredUrl.origin,
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    `http://localhost:${env.KOVA_PORT}`,
    `http://127.0.0.1:${env.KOVA_PORT}`,
  ]);

  const reqOrigin =
    parseHttpOrigin(headers.get("origin")) ?? parseHttpOrigin(headers.get("referer"));

  if (reqOrigin && devOrigins.has(reqOrigin)) {
    return reqOrigin;
  }

  return configuredBase;
}

function passwordFingerprint(passwordHash: string | null): string {
  return createHash("sha256")
    .update(passwordHash ?? "")
    .digest("hex")
    .slice(0, 16);
}

function signUnlockCookie(
  share: { token: string; passwordHash: string | null },
  secret: Buffer | string,
  issuedAtSec = Math.floor(Date.now() / 1000),
): string {
  const sig = createHmac("sha256", secret)
    .update(
      `kova:share-unlock:${share.token}:${issuedAtSec}:${passwordFingerprint(share.passwordHash)}`,
    )
    .digest("hex");

  return `${issuedAtSec}.${sig}`;
}

function verifyUnlockCookie(
  cookieVal: string | undefined,
  share: { token: string; passwordHash: string | null },
  secrets: ReadonlyArray<Buffer | string>,
): boolean {
  if (!cookieVal) return false;
  const dotIdx = cookieVal.indexOf(".");

  if (dotIdx <= 0) return false;
  const iatStr = cookieVal.slice(0, dotIdx);

  if (!/^\d+$/.test(iatStr)) return false;
  const issuedAtSec = Number.parseInt(iatStr, 10);
  const nowSec = Math.floor(Date.now() / 1000);

  if (issuedAtSec > nowSec + 60 || nowSec - issuedAtSec > UNLOCK_COOKIE_MAX_AGE_SECONDS) {
    return false;
  }

  const a = Buffer.from(cookieVal);

  return secrets.some((secret) => {
    const b = Buffer.from(signUnlockCookie(share, secret, issuedAtSec));

    return a.length === b.length && timingSafeEqual(a, b);
  });
}

export function createSharesRoutes(deps: {
  db: KovaDb;
  env: KovaEnv;
  clientPool: S3ClientPool;
  crypto: SecretCrypto;
}) {
  const { db, env, crypto } = deps;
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
    const baseUrl = resolveShareBaseUrl(c.req.raw.headers, env);

    interface ParsedShareRule {
      connectionId: string;
      bucket: string | null;
      prefix: string | null;
      permissions: ShareScopePermission[];
    }

    const rulesByConnection = new Map<string, ParsedShareRule[]>();

    if (currentUser.role !== "admin" && rows.length > 0) {
      const permRows = await db
        .select()
        .from(shareConnPermissions)
        .where(eqShare(shareConnPermissions.userId, currentUser.id));

      for (const permRow of permRows) {
        // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
        const permissions = JSON.parse(permRow.permissions) as ShareScopePermission[];
        const list = rulesByConnection.get(permRow.connectionId) ?? [];
        list.push({
          connectionId: permRow.connectionId,
          bucket: permRow.bucket,
          prefix: permRow.prefix,
          permissions,
        });
        rulesByConnection.set(permRow.connectionId, list);
      }
    }

    const visible = [];

    for (const row of rows) {
      if (currentUser.role !== "admin") {
        const rules = rulesByConnection.get(row.connectionId) ?? [];

        const canManage = rules.some((rule) =>
          shareRuleMatchesScope(rule, {
            connectionId: row.connectionId,
            bucket: row.bucket,
            key: row.prefix,
            permission: "shares:manage",
          }),
        );

        if (!canManage) continue;

        if (row.createdBy !== currentUser.id) {
          const canDeleteScope = rules.some((rule) =>
            shareRuleMatchesScope(rule, {
              connectionId: row.connectionId,
              bucket: row.bucket,
              key: row.prefix,
              permission: "objects:delete",
            }),
          );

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

      const dto = toShareDto(row, baseUrl, crypto);

      if (tq.q) {
        const haystack = `${row.bucket}/${row.prefix} ${dto.token} ${row.mode}`.toLowerCase();

        if (!haystack.includes(tq.q)) continue;
      }

      visible.push(dto);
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
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid share link payload",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const data = parsed.data;
    const rawPrefix = data.prefix.trim();
    const allowedExtensions = normalizeAllowedExtensions(data.allowedExtensions);

    if (allowedExtensions === undefined) {
      return c.json(
        {
          error: "Allowed file types must be plain extensions like pdf or png",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const targetKind =
      data.targetKind ?? (rawPrefix === "" || rawPrefix.endsWith("/") ? "folder" : "object");

    let effectivePrefix = rawPrefix;

    if (targetKind === "object") {
      if (data.mode !== "download") {
        return c.json(
          { error: "Single-file shares support download mode only", code: "VALIDATION_ERROR" },
          400,
        );
      }

      if (!rawPrefix || rawPrefix.endsWith("/") || !isSafeObjectKey(rawPrefix)) {
        return c.json({ error: "Invalid object key for file share", code: "INVALID_PATH" }, 400);
      }

      effectivePrefix = rawPrefix;
    } else if (rawPrefix !== "") {
      effectivePrefix = rawPrefix.endsWith("/") ? rawPrefix : `${rawPrefix}/`;

      if (!isSafeObjectKey(effectivePrefix)) {
        return c.json({ error: "Invalid folder prefix", code: "INVALID_PATH" }, 400);
      }
    } else {
      effectivePrefix = "";
    }

    // Require shares:manage PLUS the object permissions delegated by the requested mode
    const requiredPermissions: ScopePermission[] = ["shares:manage"];

    if (data.mode !== "upload") requiredPermissions.push("objects:read");

    if (data.mode !== "download") requiredPermissions.push("objects:upload");

    for (const permission of requiredPermissions) {
      const allowed = await hasScopePermission(db, currentUser, {
        connectionId: data.connectionId,
        bucket: data.bucket,
        key: effectivePrefix,
        permission,
      });

      if (!allowed) {
        return c.json(
          { error: "Insufficient permission for this share mode", code: "FORBIDDEN" },
          403,
        );
      }
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, data.connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    // 128-bit token; only its SHA-256 hash (lookup) and an encrypted copy are stored
    const token = randomBytes(16).toString("base64url");

    const passwordHash = data.password
      ? await Bun.password.hash(data.password, { algorithm: "argon2id" })
      : null;

    const now = Date.now();
    const expiresAt = data.expiresInHours ? now + data.expiresInHours * 3600_000 : null;

    const [created] = await db
      .insert(shareLinks)
      .values({
        id: ulid(),
        token: hashShareToken(token),
        tokenEnc: crypto.encrypt(token),
        connectionId: data.connectionId,
        bucket: data.bucket,
        prefix: effectivePrefix,
        targetKind,
        mode: data.mode,
        passwordHash,
        expiresAt,
        maxDownloads: data.maxDownloads ?? null,
        maxFileSize: data.maxFileSize ?? null,
        allowedExtensions: allowedExtensions ? JSON.stringify(allowedExtensions) : null,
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
      key: effectivePrefix || null,
      ipAddress: c.get("clientIp"),
      metadata: {
        token_id: created!.id,
        mode: data.mode,
        target_kind: targetKind,
        expires_at: expiresAt,
        password_protected: Boolean(passwordHash),
        max_file_size: data.maxFileSize ?? null,
        allowed_extensions: allowedExtensions,
      },
    });

    const baseUrl = resolveShareBaseUrl(c.req.raw.headers, env);

    return c.json(
      {
        share: {
          id: created!.id,
          token,
          url: `${baseUrl}/s/${token}`,
          targetKind: created!.targetKind,
          mode: created!.mode,
          passwordProtected: Boolean(passwordHash),
          expiresAt,
          maxDownloads: created!.maxDownloads,
          maxFileSize: created!.maxFileSize,
          allowedExtensions,
        },
      },
      201,
    );
  });

  // Update share link settings (mode, passcode, expiry, download cap)
  app.patch("/:id", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const id = c.req.param("id");
    const [existing] = await db.select().from(shareLinks).where(eq(shareLinks.id, id)).limit(1);

    if (!existing) {
      return c.json({ error: "Share link not found", code: "NOT_FOUND" }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateShareSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid share update payload",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const data = parsed.data;

    const canManage = await hasScopePermission(db, currentUser, {
      connectionId: existing.connectionId,
      bucket: existing.bucket,
      key: existing.prefix,
      permission: "shares:manage",
    });

    if (!canManage) {
      return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
    }

    if (currentUser.role !== "admin" && existing.createdBy !== currentUser.id) {
      const canModifyOthers = await hasScopePermission(db, currentUser, {
        connectionId: existing.connectionId,
        bucket: existing.bucket,
        key: existing.prefix,
        permission: "objects:delete",
      });

      if (!canModifyOthers) {
        return c.json({ error: "Permission denied", code: "FORBIDDEN" }, 403);
      }
    }

    const nextMode = data.mode ?? existing.mode;

    if (existing.targetKind === "object" && nextMode !== "download") {
      return c.json(
        { error: "Single-file shares support download mode only", code: "VALIDATION_ERROR" },
        400,
      );
    }

    if (data.mode !== undefined && data.mode !== existing.mode) {
      const modePerms: ScopePermission[] = [];

      if (nextMode !== "upload") modePerms.push("objects:read");

      if (nextMode !== "download") modePerms.push("objects:upload");

      for (const permission of modePerms) {
        const allowed = await hasScopePermission(db, currentUser, {
          connectionId: existing.connectionId,
          bucket: existing.bucket,
          key: existing.prefix,
          permission,
        });

        if (!allowed) {
          return c.json(
            { error: "Insufficient permission for this share mode", code: "FORBIDDEN" },
            403,
          );
        }
      }
    }

    const passwordHash =
      data.password === undefined
        ? existing.passwordHash
        : data.password === null
          ? null
          : await Bun.password.hash(data.password, { algorithm: "argon2id" });

    const expiresAt =
      data.expiresInHours === undefined
        ? existing.expiresAt
        : data.expiresInHours === null
          ? null
          : Date.now() + data.expiresInHours * 3600_000;

    const maxDownloads =
      data.maxDownloads === undefined ? existing.maxDownloads : data.maxDownloads;

    const maxFileSize = data.maxFileSize === undefined ? existing.maxFileSize : data.maxFileSize;
    const nextExtensions = normalizeAllowedExtensions(data.allowedExtensions);

    if (nextExtensions === undefined) {
      return c.json(
        {
          error: "Allowed file types must be plain extensions like pdf or png",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const allowedExtensions =
      data.allowedExtensions === undefined
        ? existing.allowedExtensions
        : nextExtensions
          ? JSON.stringify(nextExtensions)
          : null;

    const [updated] = await db
      .update(shareLinks)
      .set({
        mode: nextMode,
        passwordHash,
        expiresAt,
        maxDownloads,
        maxFileSize,
        allowedExtensions,
      })
      .where(eq(shareLinks.id, id))
      .returning();

    if (!updated) {
      return c.json({ error: "Share link not found", code: "NOT_FOUND" }, 404);
    }

    await recordActivity(db, {
      category: "share",
      action: "share.update",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      connectionId: existing.connectionId,
      bucket: existing.bucket,
      key: existing.prefix || null,
      ipAddress: c.get("clientIp"),
      metadata: {
        token_id: existing.id,
        mode: updated.mode,
        password_changed: data.password !== undefined,
        password_protected: Boolean(updated.passwordHash),
        expires_at: updated.expiresAt,
        max_downloads: updated.maxDownloads,
        max_file_size: updated.maxFileSize,
        allowed_extensions: parseAllowedExtensions(updated.allowedExtensions),
      },
    });

    const baseUrl = resolveShareBaseUrl(c.req.raw.headers, env);

    return c.json({ share: toShareDto(updated, baseUrl, crypto) });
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
  crypto: SecretCrypto;
}) {
  const { db, env, clientPool, crypto } = deps;
  const app = new Hono<{ Variables: AppVariables }>();
  const isHttps = env.KOVA_BASE_URL.startsWith("https://");

  const cookieSigningKey = deriveShareCookieKey(env);
  const cookieVerifyKeys = shareCookieVerifyKeys(env);

  const failedUnlocks = new LRUCache<string, { count: number; resetAt: number }>({
    max: 10_000,
    ttl: 15 * 60_000,
  });

  /**
   * Loads an active share or explains why it is unavailable. Orphaned links (creator
   * deleted, `created_by` NULL) are treated as revoked; member-created links are
   * re-checked against the creator's current scope rules on every request.
   */
  async function resolveActiveShare(
    token: string,
    requiredPermission?: "list" | "objects:read" | "objects:upload",
  ): Promise<ShareLookup> {
    let [stored] = await db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.token, hashShareToken(token)))
      .limit(1);

    // A row the startup migration has not converted yet still holds the plaintext token
    if (!stored && token.length < 64) {
      const [legacy] = await db
        .select({ id: shareLinks.id })
        .from(shareLinks)
        .where(and(eq(shareLinks.token, token), isNull(shareLinks.tokenEnc)))
        .limit(1);

      if (legacy) {
        await hashLegacyShareTokens(db, crypto);
        [stored] = await db.select().from(shareLinks).where(eq(shareLinks.id, legacy.id)).limit(1);
      }
    }

    if (!stored || !stored.createdBy) return { share: null, unavailable: SHARE_REVOKED };

    // Downstream code (unlock cookie name and HMAC) works with the presented plaintext token
    const share: ShareRow = { ...stored, token };

    if (share.expiresAt && share.expiresAt < Date.now()) {
      return { share: null, unavailable: SHARE_EXPIRED };
    }

    if (share.maxDownloads !== null && share.downloadCount >= share.maxDownloads) {
      return { share: null, unavailable: SHARE_LIMIT_REACHED };
    }

    const [creator] = await db
      .select()
      .from(userTable)
      .where(eq(userTable.id, stored.createdBy))
      .limit(1);

    if (!creator) return { share: null, unavailable: SHARE_REVOKED };

    if (creator.role !== "admin") {
      const memberUser = { id: creator.id, role: "member" as const };

      const canManage = await hasScopePermission(db, memberUser, {
        connectionId: share.connectionId,
        bucket: share.bucket,
        key: share.prefix,
        permission: "shares:manage",
      });

      if (!canManage) return { share: null, unavailable: SHARE_REVOKED };

      const effectivePerm: ScopePermission =
        requiredPermission === "list"
          ? share.mode === "upload"
            ? "objects:upload"
            : "objects:read"
          : (requiredPermission ?? (share.mode === "upload" ? "objects:upload" : "objects:read"));

      const hasObjPerm = await hasScopePermission(db, memberUser, {
        connectionId: share.connectionId,
        bucket: share.bucket,
        key: share.prefix,
        permission: effectivePerm,
      });

      if (!hasObjPerm) return { share: null, unavailable: SHARE_REVOKED };
    }

    return { share, unavailable: null };
  }

  function isUnlocked(c: Context, share: typeof shareLinks.$inferSelect) {
    if (!share.passwordHash) return true;
    const cookieVal = getCookie(c, `kova_share_${share.token}`);

    return verifyUnlockCookie(cookieVal, share, cookieVerifyKeys);
  }

  function folderBasePrefix(share: typeof shareLinks.$inferSelect): string {
    if (!share.prefix) return "";

    return share.prefix.endsWith("/") ? share.prefix : `${share.prefix}/`;
  }

  /** Atomically counts one download; false when a concurrent request used the last slot. */
  async function reserveDownloadSlot(shareId: string): Promise<boolean> {
    const reserved = await db
      .update(shareLinks)
      .set({ downloadCount: sql`${shareLinks.downloadCount} + 1` })
      .where(
        and(
          eq(shareLinks.id, shareId),
          or(
            isNull(shareLinks.maxDownloads),
            lt(shareLinks.downloadCount, shareLinks.maxDownloads),
          ),
        ),
      )
      .returning({ id: shareLinks.id });

    return reserved.length > 0;
  }

  async function recordShareDownload(
    c: Context,
    share: ShareRow,
    conn: { id: string; name: string },
    key: string,
    kind: "file" | "zip",
    extra: Record<string, number> = {},
  ) {
    await recordActivity(db, {
      category: "share",
      action: "share.download",
      actorType: "share_link",
      actorId: share.id,
      actorName: `share:${share.id.slice(0, 8)}`,
      connectionId: conn.id,
      connectionName: conn.name,
      bucket: share.bucket,
      key,
      ipAddress: c.get("clientIp"),
      metadata: { token_id: share.id, downloaded_key: key, download_kind: kind, ...extra },
    });
  }

  // Public share metadata & prefix-jailed object listing
  app.get("/:token", async (c) => {
    const token = c.req.param("token");
    const { share, unavailable } = await resolveActiveShare(token, "list");

    if (!share) return c.json(unavailable, unavailable.status);

    // Zero filename or bucket leakage before password unlock
    if (!isUnlocked(c, share)) {
      return c.json({
        locked: true,
        mode: share.mode,
        targetKind: share.targetKind,
      });
    }

    const uploadLimits =
      share.mode === "download"
        ? null
        : {
            maxFileSize: share.maxFileSize,
            allowedExtensions: parseAllowedExtensions(share.allowedExtensions),
          };

    // Blind dropzone: upload-only links do not list existing filenames in the bucket/prefix
    if (share.mode === "upload") {
      return c.json({
        locked: false,
        mode: share.mode,
        targetKind: share.targetKind,
        expiresAt: share.expiresAt,
        upload: uploadLimits,
        subPath: "",
        prefixes: [],
        objects: [],
      });
    }

    const subPathRaw = c.req.query("subPath") ?? "";
    const safeSub = sanitizeShareSubPath(subPathRaw);

    if (safeSub === null) {
      return c.json({ error: "Invalid path", code: "INVALID_PATH" }, 400);
    }

    if (share.targetKind === "object" && safeSub !== "") {
      return c.json({ error: "Invalid path for file share", code: "INVALID_PATH" }, 400);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, share.connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Share target unavailable", code: "NOT_FOUND" }, 404);
    }

    try {
      const client = clientPool.getClient(conn);

      if (share.targetKind === "object") {
        const res = await client.send(
          new ListObjectsV2Command({
            Bucket: share.bucket,
            Prefix: share.prefix,
            Delimiter: "/",
            MaxKeys: 50,
          }),
        );

        const exactMatch = (res.Contents ?? []).find((o) => o.Key === share.prefix);

        return c.json({
          locked: false,
          mode: share.mode,
          targetKind: share.targetKind,
          expiresAt: share.expiresAt,
          subPath: "",
          prefixes: [],
          objects: exactMatch
            ? [
                {
                  subPath: "",
                  name: share.prefix.split("/").pop() ?? share.prefix,
                  size: exactMatch.Size ?? 0,
                  lastModified: exactMatch.LastModified?.toISOString() ?? null,
                },
              ]
            : [],
        });
      }

      const basePrefix = folderBasePrefix(share);
      const fullPrefix = `${basePrefix}${safeSub}`;

      const continuationToken = c.req.query("continuationToken")?.slice(0, 2048) || undefined;

      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: share.bucket,
          Prefix: fullPrefix || undefined,
          Delimiter: "/",
          MaxKeys: PUBLIC_LIST_PAGE_SIZE,
          ContinuationToken: continuationToken,
        }),
      );

      const stripBase = (k: string) => k.slice(basePrefix.length);

      return c.json({
        locked: false,
        mode: share.mode,
        targetKind: share.targetKind,
        expiresAt: share.expiresAt,
        upload: uploadLimits,
        subPath: safeSub,
        nextContinuationToken: res.IsTruncated ? (res.NextContinuationToken ?? null) : null,
        prefixes: (res.CommonPrefixes ?? [])
          .map((p) => p.Prefix)
          .filter((p): p is string => Boolean(p?.startsWith(basePrefix)))
          .map(stripBase),
        objects: (res.Contents ?? [])
          .filter((o): o is NonNullable<typeof o> & { Key: string } =>
            Boolean(o.Key && o.Key !== fullPrefix && o.Key.startsWith(basePrefix)),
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
    const { share, unavailable } = await resolveActiveShare(token, "list");

    if (!share) return c.json(unavailable, unavailable.status);

    const now = Date.now();
    const failEntry = failedUnlocks.get(share.id);

    if (failEntry && failEntry.resetAt > now && failEntry.count >= MAX_FAILED_UNLOCKS_PER_SHARE) {
      const retryAfterSec = Math.max(1, Math.ceil((failEntry.resetAt - now) / 1000));
      c.header("Retry-After", String(retryAfterSec));

      return c.json(
        {
          error: "Too many incorrect passcode attempts. Try again later.",
          code: "RATE_LIMITED",
          retryAfterSec,
        },
        429,
      );
    }

    const body = await c.req.json().catch(() => null);
    const parsed = unlockShareSchema.safeParse(body);

    if (!parsed.success || !share.passwordHash) {
      return c.json({ error: "Passcode required" }, 400);
    }

    const valid = await Bun.password.verify(parsed.data.password, share.passwordHash);

    if (!valid) {
      const nextCount = failEntry && failEntry.resetAt > now ? failEntry.count + 1 : 1;
      const resetAt = failEntry && failEntry.resetAt > now ? failEntry.resetAt : now + 15 * 60_000;

      failedUnlocks.set(share.id, { count: nextCount, resetAt }, { ttl: resetAt - now });

      await recordActivity(db, {
        category: "share",
        action: "share.unlock_failed",
        status: "failed",
        actorType: "share_link",
        actorId: share.id,
        actorName: `share:${share.id.slice(0, 8)}`,
        connectionId: share.connectionId,
        bucket: share.bucket,
        key: share.prefix || null,
        ipAddress: c.get("clientIp"),
        metadata: { token_id: share.id },
      });

      return c.json({ error: "Incorrect passcode", code: "INVALID_PASSCODE" }, 401);
    }

    failedUnlocks.delete(share.id);

    setCookie(c, `kova_share_${share.token}`, signUnlockCookie(share, cookieSigningKey), {
      httpOnly: true,
      sameSite: "Lax",
      secure: isHttps,
      path: "/",
      maxAge: UNLOCK_COOKIE_MAX_AGE_SECONDS,
    });

    return c.json({ ok: true });
  });

  // Prefix-jailed download (atomic reservation; single-use proxy stream when capped, else 302 presign)
  app.get("/:token/download", async (c) => {
    const token = c.req.param("token");
    const { share, unavailable } = await resolveActiveShare(token, "objects:read");

    if (!share) return c.json(unavailable, unavailable.status);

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

    let fullKey: string;

    if (share.targetKind === "object") {
      if (safeSub !== "") {
        return c.json({ error: "Invalid path", code: "INVALID_PATH" }, 400);
      }

      fullKey = share.prefix;
    } else {
      if (!safeSub) {
        return c.json({ error: "Object path is required" }, 400);
      }

      fullKey = `${folderBasePrefix(share)}${safeSub}`;
    }

    if (!fullKey || !isSafeObjectKey(fullKey)) {
      return c.json({ error: "Invalid path", code: "INVALID_PATH" }, 400);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, share.connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Share target unavailable" }, 404);
    }

    const client = clientPool.getClient(conn);
    const filename = sanitizeDispositionFilename(fullKey.split("/").pop() || "download");

    // For download-capped shares, stream directly through Kova so one counted download equals one
    // fetch. The slot is reserved only once GetObject succeeded, so missing files never use it up.
    if (share.maxDownloads !== null) {
      let obj: GetObjectCommandOutput;

      try {
        obj = await client.send(new GetObjectCommand({ Bucket: share.bucket, Key: fullKey }));
      } catch (err) {
        const normalized = normalizeS3Error(err);

        return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
      }

      const bodyStream = obj.Body ? obj.Body.transformToWebStream() : null;

      if (!(await reserveDownloadSlot(share.id))) {
        await bodyStream?.cancel().catch(() => {});

        return c.json(SHARE_LIMIT_REACHED, SHARE_LIMIT_REACHED.status);
      }

      await recordShareDownload(c, share, conn, fullKey, "file");

      const headers = new Headers();
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", buildContentDisposition("attachment", filename));
      headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Cache-Control", "no-store");

      if (obj.ContentLength !== undefined) {
        headers.set("Content-Length", String(obj.ContentLength));
      }

      return new Response(bodyStream, { status: 200, headers });
    }

    try {
      if (!(await objectExists(client, share.bucket, fullKey))) {
        return c.json({ error: "File not found", code: "NOT_FOUND" }, 404);
      }
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }

    if (!(await reserveDownloadSlot(share.id))) {
      return c.json(SHARE_LIMIT_REACHED, SHARE_LIMIT_REACHED.status);
    }

    await recordShareDownload(c, share, conn, fullKey, "file");

    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: share.bucket,
        Key: fullKey,
        ResponseContentDisposition: buildContentDisposition("attachment", filename),
      }),
      { expiresIn: 300 },
    );

    return c.redirect(url, 302);
  });

  // Streamed ZIP of a shared folder (or one of its sub-folders); counts as one download
  app.get("/:token/zip", async (c) => {
    const token = c.req.param("token");
    const { share, unavailable } = await resolveActiveShare(token, "objects:read");

    if (!share) return c.json(unavailable, unavailable.status);

    if (share.mode === "upload" || share.targetKind === "object") {
      return c.json({ error: "ZIP downloads are not available on this link" }, 403);
    }

    if (!isUnlocked(c, share)) {
      return c.json({ error: "Passcode required", code: "LOCKED" }, 401);
    }

    const safeSub = sanitizeShareSubPath(c.req.query("subPath") ?? "");

    if (safeSub === null || (safeSub !== "" && !safeSub.endsWith("/"))) {
      return c.json({ error: "Invalid path", code: "INVALID_PATH" }, 400);
    }

    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, share.connectionId))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Share target unavailable" }, 404);
    }

    const client = clientPool.getClient(conn);
    const zipRoot = `${folderBasePrefix(share)}${safeSub}`;
    const entries: Array<{ key: string; name: string; size?: number; lastModified?: Date }> = [];
    let totalBytes = 0;

    try {
      let continuationToken: string | undefined;

      do {
        const res = await client.send(
          new ListObjectsV2Command({
            Bucket: share.bucket,
            Prefix: zipRoot || undefined,
            MaxKeys: 1000,
            ContinuationToken: continuationToken,
          }),
        );

        for (const obj of res.Contents ?? []) {
          if (!obj.Key || obj.Key.endsWith("/") || !obj.Key.startsWith(zipRoot)) continue;

          entries.push({
            key: obj.Key,
            name: obj.Key.slice(zipRoot.length),
            size: obj.Size,
            lastModified: obj.LastModified,
          });
          totalBytes += obj.Size ?? 0;
        }

        if (entries.length > MAX_PUBLIC_ZIP_FILES || totalBytes > MAX_ZIP_TOTAL_BYTES) {
          return c.json(
            {
              error: `This folder is too large to download as one ZIP (limit ${MAX_PUBLIC_ZIP_FILES} files / 512 MiB).`,
              code: "PAYLOAD_TOO_LARGE",
            },
            413,
          );
        }

        continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (continuationToken);
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }

    if (entries.length === 0) {
      return c.json({ error: "This folder is empty", code: "NOT_FOUND" }, 404);
    }

    if (!(await reserveDownloadSlot(share.id))) {
      return c.json(SHARE_LIMIT_REACHED, SHARE_LIMIT_REACHED.status);
    }

    await recordShareDownload(c, share, conn, zipRoot, "zip", {
      files_count: entries.length,
      size_bytes: totalBytes,
    });

    const folderName = zipRoot.replace(/\/+$/, "").split("/").pop() || share.bucket;

    const filename = sanitizeDispositionFilename(
      `${folderName}.zip`.replace(/[^A-Za-z0-9._ -]/g, "_"),
    );

    return new Response(createZipStream({ client, bucket: share.bucket, entries }), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Accel-Buffering": "no",
      },
    });
  });

  // Prefix-jailed public upload presign (for mode: upload | both on folder shares)
  app.post("/:token/upload-url", async (c) => {
    const token = c.req.param("token");
    const { share, unavailable } = await resolveActiveShare(token, "objects:upload");

    if (!share) return c.json(unavailable, unavailable.status);

    if (share.mode === "download" || share.targetKind === "object") {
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

    if (!safeName || safeName.endsWith("/")) {
      return c.json({ error: "Invalid filename", code: "INVALID_PATH" }, 400);
    }

    const allowedExtensions = parseAllowedExtensions(share.allowedExtensions);

    if (allowedExtensions && !allowedExtensions.includes(fileExtension(safeName))) {
      return c.json(
        {
          error: `This link only accepts: ${allowedExtensions.map((e) => `.${e}`).join(", ")}`,
          code: "FILE_TYPE_NOT_ALLOWED",
        },
        415,
      );
    }

    const sizeCap = Math.min(share.maxFileSize ?? MAX_SINGLE_PUT_BYTES, MAX_SINGLE_PUT_BYTES);

    if (parsed.data.size > sizeCap) {
      return c.json(
        {
          error: "File exceeds this link's size limit",
          code: "FILE_TOO_LARGE",
          maxFileSize: sizeCap,
        },
        413,
      );
    }

    const basePrefix = folderBasePrefix(share);
    const requestedKey = `${basePrefix}${safeName}`;

    if (!isSafeObjectKey(requestedKey)) {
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

    const client = clientPool.getClient(conn);
    let fullKey: string | null = null;

    // Never overwrite: pick the first free "name (n).ext" variant. The signed If-None-Match
    // header below closes the remaining race on providers that honor conditional writes.
    try {
      for (let attempt = 0; attempt < MAX_UNIQUE_NAME_ATTEMPTS && !fullKey; attempt++) {
        const candidate =
          attempt === 0 ? requestedKey : numberedKeyVariant(requestedKey, attempt + 1);

        if (!(await objectExists(client, share.bucket, candidate))) {
          fullKey = candidate;
        }
      }
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }

    if (!fullKey || !isSafeObjectKey(fullKey)) {
      return c.json(
        {
          error: "A file with this name already exists. Rename it and try again.",
          code: "CONFLICT",
        },
        409,
      );
    }

    const contentType = resolveUploadContentType(fullKey);

    // Signed headers: the browser must send exactly this Content-Type, Content-Length and
    // If-None-Match, so the uploader cannot change the type, the size, or replace an object.
    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: share.bucket,
        Key: fullKey,
        ContentType: contentType,
        ContentLength: parsed.data.size,
        IfNoneMatch: "*",
      }),
      {
        expiresIn: 600,
        signableHeaders: new Set(["content-type", "content-length", "if-none-match"]),
      },
    );

    await recordActivity(db, {
      category: "share",
      action: "share.upload",
      actorType: "share_link",
      actorId: share.id,
      actorName: `share:${share.id.slice(0, 8)}`,
      connectionId: conn.id,
      connectionName: conn.name,
      bucket: share.bucket,
      key: fullKey,
      ipAddress: c.get("clientIp"),
      metadata: {
        token_id: share.id,
        size_bytes: parsed.data.size,
        content_type: contentType,
        renamed: fullKey !== requestedKey,
      },
    });

    const storedName = fullKey.slice(basePrefix.length);

    return c.json({
      url,
      key: storedName,
      renamed: fullKey !== requestedKey,
      headers: {
        "Content-Type": contentType,
        "If-None-Match": "*",
      },
    });
  });

  return app;
}
