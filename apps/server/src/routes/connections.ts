import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulidx";
import { z } from "zod";
import {
  createConnectionSchema,
  type ConnectionCapabilities,
  type ProviderKind,
} from "@kova/shared";
import { recordActivity } from "../audit/writer";
import { requireAdmin, requireAuth, type AppVariables } from "../auth/middleware";
import type { StorageCache } from "../cache/storage-cache";
import { maskSecret, type SecretCrypto } from "../crypto/aes";
import type { KovaDb } from "../db/client";
import { connectionIcons, connectionPermissions, connections } from "../db/schema";
import type { KovaEnv } from "../env";
import {
  compareNullableNumbers,
  compareNullableStrings,
  paginateRows,
  parseCsvFilter,
  parseTableQuery,
} from "../http/table-query";
import { validateEndpointUrl } from "../security/ssrf";
import { buildRecommendedCorsRules } from "../storage/buckets";
import type { S3ClientPool } from "../storage/client-pool";
import { validateConnectionIcon } from "../storage/icons";
import { probeConnectionCapabilities, type ProbeResult } from "../storage/probe";

const updateConnectionSchema = createConnectionSchema.partial();

/** Outcome of the last connection test, shown as the Health column. */
export interface ConnectionHealth {
  ok: boolean;
  corsConfigured: boolean | null;
  errorCode: string | null;
  errorMessage: string | null;
  latencyMs: number;
}

function toConnectionHealth(probe: ProbeResult): ConnectionHealth {
  return {
    ok: probe.ok,
    corsConfigured: probe.corsConfigured,
    errorCode: probe.error?.code ?? null,
    errorMessage: probe.error?.message ?? null,
    latencyMs: probe.latencyMs,
  };
}

function parseConnectionHealth(raw: string | null): ConnectionHealth | null {
  if (!raw) return null;

  try {
    // SAFETY: last_test_json is only written from toConnectionHealth().
    return JSON.parse(raw) as ConnectionHealth;
  } catch {
    return null;
  }
}

function serializeConnection(row: typeof connections.$inferSelect, crypto: SecretCrypto) {
  let accessKeyPreview = "••••";

  try {
    accessKeyPreview = maskSecret(crypto.decrypt(row.accessKeyEnc).plaintext);
  } catch {
    accessKeyPreview = "••••";
  }

  // SAFETY: connections.provider, allowedBuckets, and capabilitiesJson are validated before persistence.
  const provider = row.provider as ProviderKind;
  // SAFETY: allowedBuckets is persisted as a JSON-serialized string[].
  const allowedBuckets = row.allowedBuckets ? (JSON.parse(row.allowedBuckets) as string[]) : null;

  // SAFETY: capabilitiesJson is persisted as a JSON-serialized ConnectionCapabilities object.
  const capabilities = row.capabilitiesJson
    ? (JSON.parse(row.capabilitiesJson) as ConnectionCapabilities)
    : null;

  return {
    id: row.id,
    name: row.name,
    provider,
    iconKind: row.iconKind,
    iconValue: row.iconValue,
    iconColor: row.iconColor,
    endpoint: row.endpoint,
    region: row.region,
    forcePathStyle: row.forcePathStyle,
    proxyMode: row.proxyMode,
    publicBaseUrl: row.publicBaseUrl,
    allowedBuckets,
    capabilities,
    lastTestedAt: row.lastTestedAt,
    health: parseConnectionHealth(row.lastTestJson),
    accessKeyPreview,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseAllowedBucketsForSearch(raw: string | null): string {
  if (!raw) return "";

  try {
    // SAFETY: connections.allowed_buckets stores JSON string[] | null.
    const parsed = JSON.parse(raw) as string[];

    return Array.isArray(parsed) ? parsed.join(" ") : "";
  } catch {
    return "";
  }
}

export function createConnectionsRoutes(deps: {
  db: KovaDb;
  env: KovaEnv;
  crypto: SecretCrypto;
  clientPool: S3ClientPool;
  cache: StorageCache;
}) {
  const { db, env, crypto, clientPool, cache } = deps;
  const app = new Hono<{ Variables: AppVariables }>();

  // List connections: Admins see all; Members see only connections with granted scope rules
  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const tq = parseTableQuery((k) => c.req.query(k), 50);
    const providerFilter = parseCsvFilter(c.req.query("provider"));
    const modeFilter = parseCsvFilter(c.req.query("mode"));

    let rows: (typeof connections.$inferSelect)[];

    if (currentUser.role === "admin") {
      rows = await db.select().from(connections);
    } else {
      const perms = await db
        .select({ connectionId: connectionPermissions.connectionId })
        .from(connectionPermissions)
        .where(eq(connectionPermissions.userId, currentUser.id));

      const allowedIds = [...new Set(perms.map((p) => p.connectionId))];

      if (allowedIds.length === 0) {
        return c.json({
          connections: [],
          pagination: { page: 1, pageSize: tq.pageSize, total: 0, pageCount: 1 },
        });
      }

      rows = await db.select().from(connections).where(inArray(connections.id, allowedIds));
    }

    const filteredRows = [];

    for (const row of rows) {
      if (providerFilter.size > 0 && !providerFilter.has(row.provider.toLowerCase())) {
        continue;
      }

      if (modeFilter.size > 0) {
        const mode = row.proxyMode ? "proxy" : "direct";

        if (!modeFilter.has(mode)) continue;
      }

      if (tq.q) {
        const haystack = [
          row.name,
          row.provider,
          row.endpoint ?? "",
          row.region,
          parseAllowedBucketsForSearch(row.allowedBuckets),
        ]
          .join(" ")
          .toLowerCase();

        if (!haystack.includes(tq.q)) continue;
      }

      filteredRows.push(row);
    }

    const dir = tq.sortDir === "asc" ? 1 : -1;
    filteredRows.sort((a, b) => {
      if (tq.sortBy === "provider") return compareNullableStrings(a.provider, b.provider) * dir;

      if (tq.sortBy === "region") return compareNullableStrings(a.region, b.region) * dir;

      if (tq.sortBy === "lastTestedAt") {
        return compareNullableNumbers(a.lastTestedAt, b.lastTestedAt) * dir;
      }

      if (tq.sortBy === "createdAt") return compareNullableNumbers(a.createdAt, b.createdAt) * dir;

      return compareNullableStrings(a.name, b.name) * (tq.sortBy === "name" ? dir : 1);
    });

    const { items, pagination } = paginateRows(
      filteredRows,
      tq.page,
      tq.hasPaginationParams ? tq.pageSize : Math.max(filteredRows.length, 50),
    );

    const serialized = items.map((row) => serializeConnection(row, crypto));

    return c.json({
      connections: serialized,
      pagination,
    });
  });

  // Create connection (Admin only)
  app.post("/", requireAdmin(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = createConnectionSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid connection details",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const data = parsed.data;

    if (data.endpoint) {
      const ssrf = await validateEndpointUrl(data.endpoint, {
        allowPrivateEndpoints: env.KOVA_ALLOW_PRIVATE_ENDPOINTS,
      });

      if (!ssrf.allowed) {
        return c.json({ error: ssrf.reason, code: "ENDPOINT_BLOCKED" }, 400);
      }
    }

    const now = Date.now();
    const id = ulid();

    const monogram =
      data.iconValue ||
      data.name
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 2)
        .toUpperCase() ||
      "S3";

    const [created] = await db
      .insert(connections)
      .values({
        id,
        name: data.name,
        provider: data.provider,
        iconKind: data.iconKind,
        iconValue: monogram,
        iconColor: data.iconColor,
        endpoint: data.endpoint ?? null,
        region: data.region,
        forcePathStyle: data.forcePathStyle,
        proxyMode: data.proxyMode,
        publicBaseUrl: data.publicBaseUrl ?? null,
        allowedBuckets:
          data.allowedBuckets && data.allowedBuckets.length > 0
            ? JSON.stringify(data.allowedBuckets)
            : null,
        capabilitiesJson: null,
        lastTestedAt: null,
        accessKeyEnc: crypto.encrypt(data.accessKeyId),
        secretKeyEnc: crypto.encrypt(data.secretAccessKey),
        createdBy: currentUser.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await recordActivity(db, {
      category: "connection",
      action: "connection.create",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      connectionId: id,
      connectionName: data.name,
      ipAddress: c.get("clientIp"),
      metadata: {
        provider: data.provider,
        endpoint: data.endpoint ?? null,
        region: data.region,
        proxy_mode: data.proxyMode,
        allowed_buckets: data.allowedBuckets ?? null,
      },
    });

    return c.json({ connection: serializeConnection(created!, crypto) }, 201);
  });

  // Update connection (Admin only)
  app.patch("/:id", requireAdmin(), async (c) => {
    const currentUser = c.get("user")!;
    const id = c.req.param("id");
    const [existing] = await db.select().from(connections).where(eq(connections.id, id)).limit(1);

    if (!existing) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateConnectionSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid connection update",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    // `.partial()` keeps field defaults, so drop keys the client did not send
    // (otherwise a PATCH of one field resets region, icon and path-style).
    const providedKeys = new Set(body && Object(body) === body ? Object.keys(body) : []);

    // SAFETY: filtering entries of the parsed object only removes optional keys.
    const data = Object.fromEntries(
      Object.entries(parsed.data).filter(([key]) => providedKeys.has(key)),
    ) as typeof parsed.data;

    if (data.endpoint) {
      const ssrf = await validateEndpointUrl(data.endpoint, {
        allowPrivateEndpoints: env.KOVA_ALLOW_PRIVATE_ENDPOINTS,
      });

      if (!ssrf.allowed) {
        return c.json({ error: ssrf.reason, code: "ENDPOINT_BLOCKED" }, 400);
      }
    }

    const updates: Partial<typeof connections.$inferInsert> = {
      updatedAt: Date.now(),
    };

    if (data.name !== undefined) updates.name = data.name;

    if (data.provider !== undefined) updates.provider = data.provider;

    if (data.iconKind !== undefined) updates.iconKind = data.iconKind;

    if (data.iconValue !== undefined) updates.iconValue = data.iconValue;

    if (data.iconColor !== undefined) updates.iconColor = data.iconColor;

    if (data.endpoint !== undefined) updates.endpoint = data.endpoint ?? null;

    if (data.region !== undefined) updates.region = data.region;

    if (data.forcePathStyle !== undefined) updates.forcePathStyle = data.forcePathStyle;

    if (data.proxyMode !== undefined) updates.proxyMode = data.proxyMode;

    if (data.publicBaseUrl !== undefined) updates.publicBaseUrl = data.publicBaseUrl ?? null;

    if (data.allowedBuckets !== undefined) {
      updates.allowedBuckets =
        data.allowedBuckets && data.allowedBuckets.length > 0
          ? JSON.stringify(data.allowedBuckets)
          : null;
    }

    if (data.accessKeyId) {
      updates.accessKeyEnc = crypto.encrypt(data.accessKeyId);
    }

    if (data.secretAccessKey) {
      updates.secretKeyEnc = crypto.encrypt(data.secretAccessKey);
    }

    const [updated] = await db
      .update(connections)
      .set(updates)
      .where(eq(connections.id, id))
      .returning();

    clientPool.invalidate(id);
    cache.invalidateConnection(id);

    // SAFETY: Object.keys of the typed partial update yields only its declared column keys.
    const updateKeys = Object.keys(updates) as Array<keyof typeof updates>;

    const changedFields = updateKeys
      .filter(
        (field) =>
          field !== "updatedAt" &&
          field !== "accessKeyEnc" &&
          field !== "secretKeyEnc" &&
          updates[field] !== existing[field],
      )
      .sort();

    await recordActivity(db, {
      category: "connection",
      action: "connection.update",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      connectionId: id,
      connectionName: updated?.name ?? existing.name,
      ipAddress: c.get("clientIp"),
      metadata: {
        changed: changedFields,
        keys_rotated: Boolean(data.accessKeyId || data.secretAccessKey),
        proxy_mode: updates.proxyMode,
      },
    });

    return c.json({ connection: serializeConnection(updated!, crypto) });
  });

  // Delete connection (Admin only)
  app.delete("/:id", requireAdmin(), async (c) => {
    const currentUser = c.get("user")!;
    const id = c.req.param("id");

    const [existing] = await db
      .select({ id: connections.id, name: connections.name, provider: connections.provider })
      .from(connections)
      .where(eq(connections.id, id))
      .limit(1);

    if (!existing) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    await db.delete(connections).where(eq(connections.id, id));
    clientPool.invalidate(id);
    cache.invalidateConnection(id);

    await recordActivity(db, {
      category: "connection",
      action: "connection.delete",
      actorType: "user",
      actorId: currentUser.id,
      actorName: currentUser.name,
      actorEmail: currentUser.email,
      connectionId: id,
      connectionName: existing.name,
      ipAddress: c.get("clientIp"),
      metadata: { provider: existing.provider },
    });

    return c.json({ ok: true });
  });

  // Test & detect capabilities on an existing connection (Admin only)
  // Accepts optional unsaved form overrides (allowedBuckets, endpoint, region, forcePathStyle)
  // so testing inside the Edit modal works before clicking Save changes.
  app.post("/:id/test", requireAdmin(), async (c) => {
    const currentUser = c.get("user")!;
    const id = c.req.param("id");
    const [conn] = await db.select().from(connections).where(eq(connections.id, id)).limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const rawBody = await c.req.json().catch(() => null);

    const bodyParsed = z
      .object({
        endpoint: z.string().nullable().optional(),
        region: z.string().optional(),
        forcePathStyle: z.boolean().optional(),
        allowedBuckets: z.array(z.string()).nullable().optional(),
      })
      .safeParse(rawBody);

    const body = bodyParsed.success ? bodyParsed.data : null;

    if (body?.endpoint) {
      const ssrf = await validateEndpointUrl(body.endpoint, {
        allowPrivateEndpoints: env.KOVA_ALLOW_PRIVATE_ENDPOINTS,
      });

      if (!ssrf.allowed) {
        return c.json({ error: ssrf.reason, code: "ENDPOINT_BLOCKED" }, 400);
      }
    }

    const effectiveConn = body
      ? {
          ...conn,
          endpoint: body.endpoint !== undefined ? body.endpoint : conn.endpoint,
          region: body.region ?? conn.region,
          forcePathStyle: body.forcePathStyle ?? conn.forcePathStyle,
        }
      : conn;

    // SAFETY: connections.provider is validated against ProviderKind on insert/update.
    const effectiveProvider = effectiveConn.provider as ProviderKind;

    const client = body
      ? clientPool.createEphemeral({
          provider: effectiveProvider,
          endpoint: effectiveConn.endpoint,
          region: effectiveConn.region,
          forcePathStyle: effectiveConn.forcePathStyle,
          accessKeyId: crypto.decrypt(conn.accessKeyEnc).plaintext,
          secretAccessKey: crypto.decrypt(conn.secretKeyEnc).plaintext,
        })
      : clientPool.getClient(conn);

    // SAFETY: allowedBuckets is persisted as a JSON-serialized string[].
    const persistedAllowedBuckets = conn.allowedBuckets
      ? (JSON.parse(conn.allowedBuckets) as string[])
      : null;

    const allowedBuckets =
      body?.allowedBuckets !== undefined ? body.allowedBuckets : persistedAllowedBuckets;

    try {
      // SAFETY: connections.provider is validated against ProviderKind on insert/update.
      const connProvider = conn.provider as ProviderKind;

      const probe = await probeConnectionCapabilities(client, {
        provider: connProvider,
        allowedBuckets,
      });

      const testedAt = Date.now();
      await db
        .update(connections)
        .set({
          capabilitiesJson: JSON.stringify(probe.capabilities),
          lastTestedAt: testedAt,
          lastTestJson: JSON.stringify(toConnectionHealth(probe)),
          updatedAt: testedAt,
        })
        .where(eq(connections.id, id));

      cache.invalidateBuckets(id);

      if (!probe.ok) {
        await recordActivity(db, {
          category: "connection",
          action: "connection.test_failed",
          status: "failed",
          actorType: "user",
          actorId: currentUser.id,
          actorName: currentUser.name,
          actorEmail: currentUser.email,
          connectionId: id,
          connectionName: conn.name,
          ipAddress: c.get("clientIp"),
          metadata: {
            error_code: probe.error?.code ?? null,
            error_message: probe.error?.message ?? null,
            latency_ms: probe.latencyMs,
          },
        });
      }

      return c.json({
        ...probe,
        lastTestedAt: testedAt,
        corsOrigin: env.KOVA_BASE_URL,
        recommendedCors: buildRecommendedCorsRules(env.KOVA_BASE_URL),
      });
    } finally {
      if (body) client.destroy();
    }
  });

  // Test unsaved draft connection credentials before saving (Admin only)
  app.post("/test-draft", requireAdmin(), async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createConnectionSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid connection details",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const data = parsed.data;

    if (data.endpoint) {
      const ssrf = await validateEndpointUrl(data.endpoint, {
        allowPrivateEndpoints: env.KOVA_ALLOW_PRIVATE_ENDPOINTS,
      });

      if (!ssrf.allowed) {
        return c.json({ error: ssrf.reason, code: "ENDPOINT_BLOCKED" }, 400);
      }
    }

    const client = clientPool.createEphemeral({
      provider: data.provider,
      endpoint: data.endpoint,
      region: data.region,
      forcePathStyle: data.forcePathStyle,
      accessKeyId: data.accessKeyId,
      secretAccessKey: data.secretAccessKey,
    });

    try {
      const probe = await probeConnectionCapabilities(client, {
        provider: data.provider,
        allowedBuckets: data.allowedBuckets ?? null,
      });

      return c.json({
        ...probe,
        corsOrigin: env.KOVA_BASE_URL,
        recommendedCors: buildRecommendedCorsRules(env.KOVA_BASE_URL),
      });
    } finally {
      client.destroy();
    }
  });

  // Upload connection avatar (Admin only; WebP/PNG <= 64 KB)
  app.put("/:id/icon", requireAdmin(), async (c) => {
    const id = c.req.param("id");

    const [conn] = await db
      .select({ id: connections.id })
      .from(connections)
      .where(eq(connections.id, id))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    let rawBytes: Uint8Array;
    const contentType = c.req.header("content-type") ?? "";

    if (contentType.includes("multipart/form-data")) {
      const form = await c.req.formData();
      const file = form.get("file");

      if (!(file instanceof File)) {
        return c.json({ error: "Missing 'file' field", code: "BAD_REQUEST" }, 400);
      }

      rawBytes = new Uint8Array(await file.arrayBuffer());
    } else {
      rawBytes = new Uint8Array(await c.req.arrayBuffer());
    }

    let validated;

    try {
      validated = validateConnectionIcon(rawBytes);
    } catch (err) {
      return c.json(
        {
          error: err instanceof Error ? err.message : "Invalid icon file",
          code: "INVALID_ICON",
        },
        400,
      );
    }

    const now = Date.now();
    await db
      .insert(connectionIcons)
      .values({
        connectionId: id,
        mimeType: validated.mimeType,
        bytes: validated.bytes,
        hash: validated.hash,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: connectionIcons.connectionId,
        set: {
          mimeType: validated.mimeType,
          bytes: validated.bytes,
          hash: validated.hash,
          updatedAt: now,
        },
      });

    await db
      .update(connections)
      .set({
        iconKind: "image",
        iconValue: validated.hash,
        updatedAt: now,
      })
      .where(eq(connections.id, id));

    return c.json({
      ok: true,
      hash: validated.hash,
      mimeType: validated.mimeType,
      url: `/api/connections/${id}/icon?v=${validated.hash}`,
    });
  });

  // Serve connection avatar (immutable 1-year cache when ?v=<hash> matches)
  app.get("/:id/icon", requireAuth(), async (c) => {
    const id = c.req.param("id");

    const [icon] = await db
      .select()
      .from(connectionIcons)
      .where(eq(connectionIcons.connectionId, id))
      .limit(1);

    if (!icon) {
      return c.json({ error: "Icon not found", code: "NOT_FOUND" }, 404);
    }

    const version = c.req.query("v");

    const cacheControl =
      version === icon.hash ? "private, max-age=31536000, immutable" : "private, max-age=300";

    return new Response(new Uint8Array(icon.bytes), {
      status: 200,
      headers: {
        "Content-Type": icon.mimeType,
        "Cache-Control": cacheControl,
        ETag: `"${icon.hash}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  // Delete connection avatar (Admin only)
  app.delete("/:id/icon", requireAdmin(), async (c) => {
    const id = c.req.param("id");

    const [conn] = await db
      .select({ id: connections.id, name: connections.name })
      .from(connections)
      .where(eq(connections.id, id))
      .limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    await db.delete(connectionIcons).where(eq(connectionIcons.connectionId, id));

    const fallbackMonogram =
      conn.name
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 2)
        .toUpperCase() || "S3";

    await db
      .update(connections)
      .set({
        iconKind: "monogram",
        iconValue: fallbackMonogram,
        updatedAt: Date.now(),
      })
      .where(eq(connections.id, id));

    return c.json({ ok: true });
  });

  return app;
}
