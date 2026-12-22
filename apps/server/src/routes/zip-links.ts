import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { getAuditPolicy } from "../audit/policy";
import { recordActivity, type AuditMetadata } from "../audit/writer";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { loadScopeEvaluator } from "../auth/rbac-check";
import type { KovaDb } from "../db/client";
import { connections } from "../db/schema";
import type { S3ClientPool } from "../storage/client-pool";
import { normalizeS3Error } from "../storage/errors";
import {
  ActiveZipLimiter,
  checkZipSelection,
  iterateZipEntries,
  preflightZipSelection,
  zipActivityKey,
  zipAttachmentResponse,
  zipDownloadSchema,
  zipSelectionKind,
  type ZipLimits,
  type ZipSelectionKind,
} from "../storage/zip-download";

export const ZIP_LINK_TTL_MS = 60_000;
export const DEFAULT_ZIP_LINK_MAX_TOTAL_KEYS = 50_000;
export const DEFAULT_ZIP_LINK_MAX_PER_USER = 10;

export interface ZipLinkGrant {
  userId: string;
  sessionId: string;
  connectionId: string;
  bucket: string;
  /** Explicit user-selected keys (never expanded folder keys). */
  keys: string[];
  /** Folder prefixes to stream recursively (`""` = whole bucket). */
  prefixes?: string[];
  /** Prefix stripped from entry paths inside the archive. */
  basePrefix?: string;
  filename: string;
  expiresAt: number;
  /** What the user picked in the browser (for the activity log). */
  source?: ZipSelectionKind;
  estimatedFiles?: number;
  estimatedBytes?: number;
  truncated?: boolean;
}

export interface ZipLinkStoreOptions {
  ttlMs?: number;
  /** Outstanding links kept at most; issuing beyond it fails until links expire. */
  maxEntries?: number;
  /** Total explicit key strings stored across all outstanding grants. */
  maxTotalKeys?: number;
  /** Outstanding grants kept per user; issuing beyond it evicts the oldest one. */
  maxPerUser?: number;
  now?: () => number;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Short-lived, single-use download grants held in memory. Only token hashes and
 * normalized selections (never expanded folder key lists) are stored; a grant is
 * bound to the user and session that requested it.
 */
export class ZipLinkStore {
  private readonly grants = new Map<string, ZipLinkGrant>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxTotalKeys: number;
  private readonly maxPerUser: number;
  private readonly now: () => number;
  private totalKeys = 0;

  constructor(options: ZipLinkStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? ZIP_LINK_TTL_MS;
    this.maxEntries = options.maxEntries ?? 1000;
    this.maxTotalKeys = options.maxTotalKeys ?? DEFAULT_ZIP_LINK_MAX_TOTAL_KEYS;
    this.maxPerUser = options.maxPerUser ?? DEFAULT_ZIP_LINK_MAX_PER_USER;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.grants.size;
  }

  get storedKeyCount(): number {
    return this.totalKeys;
  }

  /** Returns a new unguessable token, or `null` when too many links or keys are outstanding. */
  issue(grant: Omit<ZipLinkGrant, "expiresAt">): string | null {
    this.sweep();

    if (grant.keys.length > this.maxTotalKeys) return null;

    const userEntries: Array<[string, ZipLinkGrant]> = [];

    for (const [hash, existing] of this.grants) {
      if (existing.userId === grant.userId) {
        userEntries.push([hash, existing]);
      }
    }

    // Only evict this user's oldest link when the new grant will actually fit.
    const toEvict = Math.max(0, userEntries.length - (this.maxPerUser - 1));
    const evicted = userEntries.slice(0, toEvict);
    const freedKeys = evicted.reduce((sum, [, entry]) => sum + entry.keys.length, 0);

    if (this.grants.size - evicted.length >= this.maxEntries) return null;

    if (this.totalKeys - freedKeys + grant.keys.length > this.maxTotalKeys) return null;

    for (const [hash, entry] of evicted) {
      this.deleteGrant(hash, entry);
    }

    const token = randomBytes(32).toString("base64url");

    this.grants.set(hashToken(token), { ...grant, expiresAt: this.now() + this.ttlMs });
    this.totalKeys += grant.keys.length;

    return token;
  }

  /**
   * Redeems a token for the user/session it was issued to. A redeemed or expired
   * token is gone for good; a token presented by someone else is left untouched.
   */
  redeem(
    token: string,
    holder: { userId: string; sessionId: string },
  ): ZipLinkGrant | "expired" | "forbidden" {
    const hash = hashToken(token);
    const grant = this.grants.get(hash);

    if (!grant) return "expired";

    if (grant.expiresAt <= this.now()) {
      this.deleteGrant(hash, grant);

      return "expired";
    }

    if (grant.userId !== holder.userId || grant.sessionId !== holder.sessionId) {
      return "forbidden";
    }

    this.deleteGrant(hash, grant);

    return grant;
  }

  private deleteGrant(hash: string, grant: ZipLinkGrant): void {
    this.grants.delete(hash);
    this.totalKeys = Math.max(0, this.totalKeys - grant.keys.length);
  }

  private sweep(): void {
    const now = this.now();

    for (const [hash, grant] of this.grants) {
      if (grant.expiresAt <= now) {
        this.deleteGrant(hash, grant);
      }
    }
  }
}

/**
 * Native multi-file ZIP downloads: `POST /` validates access and returns a
 * one-time URL; a plain `GET` on it (link or iframe navigation) streams the ZIP64
 * archive lazily as an attachment, so every browser saves it straight to disk.
 */
export function createZipLinkRoutes(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  store?: ZipLinkStore;
  limits?: ZipLimits;
  activeLimiter?: ActiveZipLimiter;
}) {
  const { db, clientPool } = deps;
  const store = deps.store ?? new ZipLinkStore();
  const activeLimiter = deps.activeLimiter ?? new ActiveZipLimiter();
  const app = new Hono<{ Variables: AppVariables }>();

  async function loadConnection(connectionId: string) {
    const [conn] = await db
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .limit(1);

    return conn ?? null;
  }

  app.post("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const session = c.get("session");
    const parsed = zipDownloadSchema.safeParse(await c.req.json().catch(() => null));

    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid zip request",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    if (!session) return c.json({ error: "Unauthorized", code: "UNAUTHORIZED" }, 401);

    if (!activeLimiter.hasCapacity(currentUser.id)) {
      return c.json(
        {
          error: "Too many active ZIP downloads. Wait for one to finish and try again.",
          code: "TOO_MANY_DOWNLOADS",
        },
        429,
      );
    }

    const { connectionId, bucket, filename, basePrefix } = parsed.data;
    const scope = await loadScopeEvaluator(db, currentUser, connectionId);
    const conn = await loadConnection(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    let preflight;

    try {
      preflight = await preflightZipSelection(
        clientPool.getClient(conn),
        bucket,
        { keys: parsed.data.keys, prefixes: parsed.data.prefixes },
        {
          scope,
          connectionId,
          limits: deps.limits,
          signal: c.req.raw.signal,
        },
      );
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }

    if (!preflight.ok) {
      return c.json(
        { error: preflight.denial.error, code: preflight.denial.code },
        preflight.denial.status,
      );
    }

    const token = store.issue({
      userId: currentUser.id,
      sessionId: session.id,
      connectionId,
      bucket,
      keys: preflight.selection.keys,
      prefixes: preflight.selection.prefixes,
      basePrefix,
      filename,
      source: zipSelectionKind(preflight.selection),
      estimatedFiles: preflight.truncated ? undefined : preflight.files,
      estimatedBytes: preflight.truncated ? undefined : preflight.bytes,
      truncated: preflight.truncated,
    });

    if (!token) {
      return c.json(
        { error: "Too many pending downloads. Try again in a minute.", code: "RATE_LIMITED" },
        429,
      );
    }

    return c.json({
      url: `/api/objects/zip-link/${token}`,
      expiresIn: Math.floor(ZIP_LINK_TTL_MS / 1000),
    });
  });

  app.get("/:token", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const session = c.get("session");
    const release = activeLimiter.acquire(currentUser.id);

    if (!release) {
      return c.json(
        {
          error: "Too many active ZIP downloads. Wait for one to finish and try again.",
          code: "TOO_MANY_DOWNLOADS",
        },
        429,
      );
    }

    try {
      const grant = store.redeem(c.req.param("token"), {
        userId: currentUser.id,
        sessionId: session?.id ?? "",
      });

      if (grant === "expired") {
        release();

        return c.json(
          {
            error: "This download link has expired or was already used.",
            code: "ZIP_LINK_EXPIRED",
          },
          410,
        );
      }

      if (grant === "forbidden") {
        release();

        return c.json(
          { error: "This download link belongs to another session.", code: "FORBIDDEN" },
          403,
        );
      }

      const selection = { keys: grant.keys, prefixes: grant.prefixes ?? [] };

      // Access may have changed since the link was issued
      const scope = await loadScopeEvaluator(db, currentUser, grant.connectionId);
      const selectionDenial = checkZipSelection(scope, grant, selection);

      if (selectionDenial) {
        release();

        return c.json(
          { error: selectionDenial.error, code: selectionDenial.code },
          selectionDenial.status,
        );
      }

      const conn = await loadConnection(grant.connectionId);

      if (!conn) {
        release();

        return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
      }

      const policy = await getAuditPolicy(db);

      if (policy.trackDirectDownloads) {
        const metadata: AuditMetadata = {
          mode: "zip",
          selection: grant.source ?? zipSelectionKind(selection),
        };

        if (grant.estimatedFiles !== undefined) {
          metadata.keys_count = grant.estimatedFiles;
        }

        if (grant.estimatedBytes !== undefined) {
          metadata.size_bytes = grant.estimatedBytes;
        }

        if (selection.prefixes.length > 0) {
          metadata.prefixes_count = selection.prefixes.length;
        }

        if (grant.truncated) {
          metadata.truncated = true;
        }

        await recordActivity(db, {
          category: "object",
          action: "object.download",
          actorType: "user",
          actorId: currentUser.id,
          actorName: currentUser.name,
          actorEmail: currentUser.email,
          connectionId: grant.connectionId,
          connectionName: conn.name,
          bucket: grant.bucket,
          key: zipActivityKey(selection),
          ipAddress: c.get("clientIp"),
          metadata,
        });
      }

      const client = clientPool.getClient(conn);

      return zipAttachmentResponse(
        client,
        grant.bucket,
        iterateZipEntries(client, grant.bucket, selection, {
          scope,
          connectionId: grant.connectionId,
          basePrefix: grant.basePrefix,
          limits: deps.limits,
          signal: c.req.raw.signal,
        }),
        grant.filename,
        { onFinish: release },
      );
    } catch (err) {
      release();
      throw err;
    }
  });

  return app;
}
