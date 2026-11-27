import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulidx";
import {
  createConnectionSchema,
  type ConnectionCapabilities,
  type ProviderKind,
} from "@kova/shared";
import { requireAdmin, requireAuth, type AppVariables } from "../auth/middleware";
import type { StorageCache } from "../cache/storage-cache";
import { maskSecret, type SecretCrypto } from "../crypto/aes";
import type { KovaDb } from "../db/client";
import { connectionIcons, connectionPermissions, connections } from "../db/schema";
import type { KovaEnv } from "../env";
import { validateEndpointUrl } from "../security/ssrf";
import type { S3ClientPool } from "../storage/client-pool";
import { validateConnectionIcon } from "../storage/icons";
import { probeConnectionCapabilities } from "../storage/probe";

const updateConnectionSchema = createConnectionSchema.partial();

function serializeConnection(row: typeof connections.$inferSelect, crypto: SecretCrypto) {
  let accessKeyPreview = "••••";
  try {
    accessKeyPreview = maskSecret(crypto.decrypt(row.accessKeyEnc).plaintext);
  } catch {
    accessKeyPreview = "••••";
  }

  return {
    id: row.id,
    name: row.name,
    provider: row.provider as ProviderKind,
    iconKind: row.iconKind,
    iconValue: row.iconValue,
    iconColor: row.iconColor,
    endpoint: row.endpoint,
    region: row.region,
    forcePathStyle: row.forcePathStyle,
    proxyMode: row.proxyMode,
    publicBaseUrl: row.publicBaseUrl,
    allowedBuckets: row.allowedBuckets ? (JSON.parse(row.allowedBuckets) as string[]) : null,
    capabilities: row.capabilitiesJson
      ? (JSON.parse(row.capabilitiesJson) as ConnectionCapabilities)
      : null,
    lastTestedAt: row.lastTestedAt,
    accessKeyPreview,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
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
        return c.json({ connections: [] });
      }
      rows = await db.select().from(connections).where(inArray(connections.id, allowedIds));
    }

    return c.json({
      connections: rows.map((row) => serializeConnection(row, crypto)),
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

    return c.json({ connection: serializeConnection(created!, crypto) }, 201);
  });

  // Update connection (Admin only)
  app.patch("/:id", requireAdmin(), async (c) => {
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

    const data = parsed.data;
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

    return c.json({ connection: serializeConnection(updated!, crypto) });
  });

  // Delete connection (Admin only)
  app.delete("/:id", requireAdmin(), async (c) => {
    const id = c.req.param("id");
    const [existing] = await db
      .select({ id: connections.id })
      .from(connections)
      .where(eq(connections.id, id))
      .limit(1);

    if (!existing) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    await db.delete(connections).where(eq(connections.id, id));
    clientPool.invalidate(id);
    cache.invalidateConnection(id);

    return c.json({ ok: true });
  });

  // Test & detect capabilities on an existing connection (Admin only)
  // Accepts optional unsaved form overrides (allowedBuckets, endpoint, region, forcePathStyle)
  // so testing inside the Edit modal works before clicking Save changes.
  app.post("/:id/test", requireAdmin(), async (c) => {
    const id = c.req.param("id");
    const [conn] = await db.select().from(connections).where(eq(connections.id, id)).limit(1);

    if (!conn) {
      return c.json({ error: "Connection not found", code: "NOT_FOUND" }, 404);
    }

    const body = (await c.req.json().catch(() => null)) as {
      endpoint?: string | null;
      region?: string;
      forcePathStyle?: boolean;
      allowedBuckets?: string[] | null;
    } | null;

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

    const client = body
      ? clientPool.createEphemeral({
          provider: effectiveConn.provider as ProviderKind,
          endpoint: effectiveConn.endpoint,
          region: effectiveConn.region,
          forcePathStyle: effectiveConn.forcePathStyle,
          accessKeyId: crypto.decrypt(conn.accessKeyEnc).plaintext,
          secretAccessKey: crypto.decrypt(conn.secretKeyEnc).plaintext,
        })
      : clientPool.getClient(conn);

    const allowedBuckets =
      body?.allowedBuckets !== undefined
        ? body.allowedBuckets
        : conn.allowedBuckets
          ? (JSON.parse(conn.allowedBuckets) as string[])
          : null;

    try {
      const probe = await probeConnectionCapabilities(client, {
        provider: conn.provider as ProviderKind,
        allowedBuckets,
      });

      const testedAt = Date.now();
      await db
        .update(connections)
        .set({
          capabilitiesJson: JSON.stringify(probe.capabilities),
          lastTestedAt: testedAt,
          updatedAt: testedAt,
        })
        .where(eq(connections.id, id));

      cache.invalidateBuckets(id);

      return c.json({ ...probe, lastTestedAt: testedAt });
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
      return c.json(probe);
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
      version === icon.hash ? "public, max-age=31536000, immutable" : "private, max-age=300";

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
