import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { getAuditPolicy } from "../audit/policy";
import { recordActivity } from "../audit/writer";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { loadScopeEvaluator } from "../auth/rbac-check";
import type { KovaDb } from "../db/client";
import { connections } from "../db/schema";
import type { S3ClientPool } from "../storage/client-pool";
import { normalizeS3Error } from "../storage/errors";
import {
  checkZipKeys,
  checkZipSelection,
  normalizeZipSelection,
  resolveZipEntries,
  zipAttachmentResponse,
  zipDownloadSchema,
  zipSelectionKind,
  type ZipLimits,
  type ZipSelectionKind,
} from "../storage/zip-download";

export const ZIP_LINK_TTL_MS = 60_000;

export interface ZipLinkGrant {
  userId: string;
  sessionId: string;
  connectionId: string;
  bucket: string;
  keys: string[];
  filename: string;
  expiresAt: number;
  /** What the user picked in the browser (for the activity log). */
  source?: ZipSelectionKind;
}

export interface ZipLinkStoreOptions {
  ttlMs?: number;
  /** Outstanding links kept at most; issuing beyond it fails until links expire. */
  maxEntries?: number;
  now?: () => number;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Short-lived, single-use download grants held in memory. Only token hashes are
 * stored; a grant is bound to the user and session that requested it.
 */
export class ZipLinkStore {
  private readonly grants = new Map<string, ZipLinkGrant>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: ZipLinkStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? ZIP_LINK_TTL_MS;
    this.maxEntries = options.maxEntries ?? 1000;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.grants.size;
  }

  /** Returns a new unguessable token, or `null` when too many links are outstanding. */
  issue(grant: Omit<ZipLinkGrant, "expiresAt">): string | null {
    this.sweep();

    if (this.grants.size >= this.maxEntries) return null;

    const token = randomBytes(32).toString("base64url");

    this.grants.set(hashToken(token), { ...grant, expiresAt: this.now() + this.ttlMs });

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
      this.grants.delete(hash);

      return "expired";
    }

    if (grant.userId !== holder.userId || grant.sessionId !== holder.sessionId) {
      return "forbidden";
    }

    this.grants.delete(hash);

    return grant;
  }

  private sweep(): void {
    const now = this.now();

    for (const [hash, grant] of this.grants) {
      if (grant.expiresAt <= now) this.grants.delete(hash);
    }
  }
}

/**
 * Native multi-file ZIP downloads: `POST /` checks access and size and returns a
 * one-time URL; a plain `GET` on it (link or iframe navigation) streams the ZIP as an
 * attachment, so every browser saves it straight to disk.
 */
export function createZipLinkRoutes(deps: {
  db: KovaDb;
  clientPool: S3ClientPool;
  store?: ZipLinkStore;
  limits?: ZipLimits;
}) {
  const { db, clientPool } = deps;
  const store = deps.store ?? new ZipLinkStore();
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
      return c.json({ error: "Invalid zip request", code: "VALIDATION_ERROR" }, 400);
    }

    if (!session) return c.json({ error: "Unauthorized", code: "UNAUTHORIZED" }, 401);

    const { connectionId, bucket, filename } = parsed.data;
    const selection = normalizeZipSelection(parsed.data.keys, parsed.data.prefixes);
    const scope = await loadScopeEvaluator(db, currentUser, connectionId);
    const selectionDenial = checkZipSelection(scope, parsed.data, selection);

    if (selectionDenial) {
      return c.json(
        { error: selectionDenial.error, code: selectionDenial.code },
        selectionDenial.status,
      );
    }

    const conn = await loadConnection(connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    // Folders expand to their files now, so size/file limits and access are
    // settled before the single-use link is issued.
    let resolved;

    try {
      resolved = await resolveZipEntries(clientPool.getClient(conn), bucket, selection, {
        scope,
        connectionId,
        limits: deps.limits,
        signal: c.req.raw.signal,
      });
    } catch (err) {
      const normalized = normalizeS3Error(err);

      return c.json({ error: normalized.message, code: normalized.code }, normalized.status);
    }

    if (!resolved.ok) {
      return c.json(
        { error: resolved.denial.error, code: resolved.denial.code },
        resolved.denial.status,
      );
    }

    const token = store.issue({
      userId: currentUser.id,
      sessionId: session.id,
      connectionId,
      bucket,
      keys: resolved.keys,
      filename,
      source: zipSelectionKind(selection),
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

    const grant = store.redeem(c.req.param("token"), {
      userId: currentUser.id,
      sessionId: session?.id ?? "",
    });

    if (grant === "expired") {
      return c.json(
        { error: "This download link has expired or was already used.", code: "ZIP_LINK_EXPIRED" },
        410,
      );
    }

    if (grant === "forbidden") {
      return c.json(
        { error: "This download link belongs to another session.", code: "FORBIDDEN" },
        403,
      );
    }

    // Access may have changed since the link was issued
    const scope = await loadScopeEvaluator(db, currentUser, grant.connectionId);
    const keyDenial = checkZipKeys(scope, grant, grant.keys);

    if (keyDenial) {
      return c.json({ error: keyDenial.error, code: keyDenial.code }, keyDenial.status);
    }

    const conn = await loadConnection(grant.connectionId);

    if (!conn) return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);

    const policy = await getAuditPolicy(db);

    if (policy.trackDirectDownloads) {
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
        key: grant.keys[0] ?? null,
        ipAddress: c.get("clientIp"),
        metadata: {
          mode: "zip",
          keys_count: grant.keys.length,
          selection: grant.source ?? "files",
        },
      });
    }

    return zipAttachmentResponse(
      clientPool.getClient(conn),
      grant.bucket,
      grant.keys,
      grant.filename,
    );
  });

  return app;
}
