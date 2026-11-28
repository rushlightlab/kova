import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { auditPolicySchema, ruleMatchesScope, type ScopePermission } from "@kova/shared";
import { getAuditPolicy, invalidateAuditPolicyCache } from "../audit/policy";
import type { ActivityWebhookDispatcher } from "../audit/webhook";
import { recordActivity, type AuditMetadata } from "../audit/writer";
import { requireAdmin, requireAuth, type AppVariables } from "../auth/middleware";
import type { KovaDb } from "../db/client";
import { activityLogs, appSettings, connectionPermissions } from "../db/schema";
import {
  compareNullableNumbers,
  compareNullableStrings,
  paginateRows,
  parseCsvFilter,
  parseTableQuery,
} from "../http/table-query";
import { validateEndpointUrl } from "../security/ssrf";

export { getAuditPolicy };

type ActivityCategoryValue = "object" | "share" | "connection" | "user" | "auth";

type ActivityStatusValue = "ok" | "failed";

function toValidActivityCategory(v: string): ActivityCategoryValue | null {
  switch (v) {
    case "object":
    case "share":
    case "connection":
    case "user":
    case "auth":
      return v;
    default:
      return null;
  }
}

function toValidActivityStatus(v: string): ActivityStatusValue | null {
  if (v === "ok" || v === "failed") return v;

  return null;
}

/**
 * Escapes CSV cells per RFC 4180 while neutralizing spreadsheet formula prefixes
 * (`=`, `+`, `-`, `@`, tab, CR) and quoting bare CRs.
 */
export function csvEscape(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);

  if (/^[\t ]*[=+\-@]|^[\t\r]/.test(s)) {
    s = `'${s}`;
  }

  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }

  return s;
}

export function createActivityRoutes(db: KovaDb) {
  const app = new Hono<{ Variables: AppVariables }>();

  async function queryScopedLogs(
    currentUser: { id: string; role: string },
    params: {
      cursor?: string;
      action?: string;
      category?: string;
      status?: string;
      window?: string;
      q?: string;
      sortBy?: string;
      sortDir?: "asc" | "desc";
      page?: number;
      pageSize?: number;
      limit: number;
    },
  ) {
    const conditions = [];

    if (params.cursor) {
      conditions.push(lt(activityLogs.id, params.cursor));
    }

    const actionSet = parseCsvFilter(params.action);
    const categorySet = parseCsvFilter(params.category);
    const statusSet = parseCsvFilter(params.status);

    const validCategories: ActivityCategoryValue[] = [];

    for (const entry of categorySet) {
      const cat = toValidActivityCategory(entry);

      if (cat) validCategories.push(cat);
    }

    const validStatuses: ActivityStatusValue[] = [];

    for (const entry of statusSet) {
      const st = toValidActivityStatus(entry);

      if (st) validStatuses.push(st);
    }

    if (
      (categorySet.size > 0 && validCategories.length === 0) ||
      (statusSet.size > 0 && validStatuses.length === 0)
    ) {
      return {
        items: [],
        nextCursor: null,
        availableActions: [],
        pagination: {
          page: params.page ?? 1,
          pageSize: params.pageSize ?? params.limit,
          total: 0,
          pageCount: 1,
        },
      };
    }

    if (validCategories.length > 0) {
      conditions.push(inArray(activityLogs.category, validCategories));
    }

    if (validStatuses.length > 0) {
      conditions.push(inArray(activityLogs.status, validStatuses));
    }

    if (params.window === "24h") {
      conditions.push(gte(activityLogs.createdAt, Date.now() - 24 * 3600_000));
    } else if (params.window === "7d") {
      conditions.push(gte(activityLogs.createdAt, Date.now() - 7 * 24 * 3600_000));
    }

    const rawRows = await db
      .select()
      .from(activityLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(activityLogs.id))
      .limit(2000);

    let memberRules: Array<{
      connectionId: string;
      bucket: string | null;
      prefix: string | null;
      permissions: ScopePermission[];
    }> = [];

    if (currentUser.role !== "admin") {
      const perms = await db
        .select()
        .from(connectionPermissions)
        .where(eq(connectionPermissions.userId, currentUser.id));

      memberRules = perms.map((p) => {
        // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
        const permissions = JSON.parse(p.permissions) as ScopePermission[];

        return {
          connectionId: p.connectionId,
          bucket: p.bucket,
          prefix: p.prefix,
          permissions,
        };
      });
    }

    const qLower = params.q?.trim().toLowerCase() ?? "";
    const availableActionSet = new Set<string>();

    const filtered = rawRows.filter((row) => {
      if (currentUser.role !== "admin") {
        // Members see own auth/share events or scoped activity:read events
        const isOwnAuthOrShare =
          (row.category === "auth" || row.category === "share") && row.actorId === currentUser.id;

        const matchesScope =
          Boolean(row.connectionId) &&
          memberRules.some((r) =>
            ruleMatchesScope(r, {
              connectionId: row.connectionId!,
              bucket: row.bucket,
              key: row.key,
              permission: "activity:read",
            }),
          );

        if (!isOwnAuthOrShare && !matchesScope) return false;
      }

      if (categorySet.size > 0 && !categorySet.has(row.category.toLowerCase())) {
        return false;
      }

      if (statusSet.size > 0 && !statusSet.has(row.status.toLowerCase())) {
        return false;
      }

      availableActionSet.add(row.action);

      if (actionSet.size > 0 && !actionSet.has(row.action.toLowerCase())) {
        return false;
      }

      if (qLower) {
        const haystack = [
          row.action,
          row.actorName,
          row.actorEmail,
          row.connectionName,
          row.bucket,
          row.key,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();

        if (!haystack.includes(qLower)) return false;
      }

      return true;
    });

    const availableActions = Array.from(availableActionSet).sort();

    const moveMetadataSchema = z.object({ dest_key: z.string().optional() }).passthrough();

    const visible = filtered.map((row) => {
      if (currentUser.role === "admin" || !row.connectionId) return row;

      const mdParsed = moveMetadataSchema.safeParse(JSON.parse(row.metadata));
      const destKey = mdParsed.success ? (mdParsed.data.dest_key ?? null) : null;

      if (
        mdParsed.success &&
        destKey &&
        !memberRules.some((r) =>
          ruleMatchesScope(r, {
            connectionId: row.connectionId!,
            bucket: row.bucket,
            key: destKey,
            permission: "activity:read",
          }),
        )
      ) {
        return {
          ...row,
          metadata: JSON.stringify({ ...mdParsed.data, dest_key: "[outside your scope]" }),
        };
      }

      return row;
    });

    const dir = params.sortDir === "asc" ? 1 : -1;

    if (params.sortBy) {
      visible.sort((a, b) => {
        if (params.sortBy === "action") return compareNullableStrings(a.action, b.action) * dir;

        if (params.sortBy === "category") {
          return compareNullableStrings(a.category, b.category) * dir;
        }

        if (params.sortBy === "status") return compareNullableStrings(a.status, b.status) * dir;

        if (params.sortBy === "actorName") {
          return compareNullableStrings(a.actorName, b.actorName) * dir;
        }

        return compareNullableNumbers(a.createdAt, b.createdAt) * dir;
      });
    }

    if (params.page !== undefined && params.pageSize !== undefined) {
      const { items, pagination } = paginateRows(visible, params.page, params.pageSize);

      const nextCursor =
        pagination.page < pagination.pageCount ? (items[items.length - 1]?.id ?? null) : null;

      return { items, nextCursor, pagination, availableActions };
    }

    const page = visible.slice(0, params.limit);
    const nextCursor = visible.length > params.limit ? (page[page.length - 1]?.id ?? null) : null;

    return {
      items: page,
      nextCursor,
      availableActions,
      pagination: {
        page: 1,
        pageSize: params.limit,
        total: visible.length,
        pageCount: Math.max(1, Math.ceil(visible.length / params.limit)),
      },
    };
  }

  // Paginated activity log (append-only, role-scoped; supports both page/pageSize and cursor)
  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const tq = parseTableQuery((k) => c.req.query(k), 20);
    const limitRaw = Number.parseInt(c.req.query("limit") ?? "50", 10);
    const limit = Number.isNaN(limitRaw) ? 50 : Math.min(Math.max(limitRaw, 1), 200);

    const { items, nextCursor, pagination, availableActions } = await queryScopedLogs(currentUser, {
      cursor: c.req.query("cursor") || undefined,
      action: c.req.query("action") || undefined,
      category: c.req.query("category") || undefined,
      status: c.req.query("status") || undefined,
      window: c.req.query("window") || undefined,
      q: tq.q || undefined,
      sortBy: tq.sortBy || undefined,
      sortDir: tq.sortDir,
      page: tq.hasPaginationParams ? tq.page : undefined,
      pageSize: tq.hasPaginationParams ? tq.pageSize : undefined,
      limit,
    });

    return c.json({
      items: items.map((r) => {
        // SAFETY: activity_logs.metadata is written via recordActivity as AuditMetadata JSON.
        const metadata = JSON.parse(r.metadata) as AuditMetadata;

        return {
          ...r,
          metadata,
        };
      }),
      nextCursor,
      pagination,
      availableActions,
    });
  });

  // Export filtered activity log as CSV or JSON
  app.get("/export", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const format = c.req.query("format") === "csv" ? "csv" : "json";

    const { items } = await queryScopedLogs(currentUser, {
      action: c.req.query("action") || undefined,
      category: c.req.query("category") || undefined,
      status: c.req.query("status") || undefined,
      window: c.req.query("window") || undefined,
      q: c.req.query("q") || undefined,
      limit: 500,
    });

    if (format === "csv") {
      const header =
        "id,created_at,category,action,status,actor_name,actor_email,connection_name,bucket,key,ip_address";

      const lines = items.map((r) =>
        [
          csvEscape(r.id),
          csvEscape(new Date(r.createdAt).toISOString()),
          csvEscape(r.category),
          csvEscape(r.action),
          csvEscape(r.status),
          csvEscape(r.actorName),
          csvEscape(r.actorEmail),
          csvEscape(r.connectionName),
          csvEscape(r.bucket),
          csvEscape(r.key),
          csvEscape(r.ipAddress),
        ].join(","),
      );

      return new Response([header, ...lines].join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="kova-activity.csv"',
        },
      });
    }

    return new Response(
      JSON.stringify(
        items.map((r) => {
          // SAFETY: activity_logs.metadata is written via recordActivity as AuditMetadata JSON.
          const metadata = JSON.parse(r.metadata) as AuditMetadata;

          return {
            ...r,
            metadata,
          };
        }),
        null,
        2,
      ),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="kova-activity.json"',
        },
      },
    );
  });

  return app;
}

export interface ActivitySettingsRouteOptions {
  webhook?: ActivityWebhookDispatcher;
  allowPrivateEndpoints?: boolean;
}

const webhookTestBodySchema = z.object({ url: z.string().trim().url().optional() });

export function createActivitySettingsRoutes(
  db: KovaDb,
  options: ActivitySettingsRouteOptions = {},
) {
  const app = new Hono<{ Variables: AppVariables }>();
  const allowPrivateEndpoints = options.allowPrivateEndpoints ?? false;

  // Webhook delivery stats since server start (Admin only)
  app.get("/webhook", requireAdmin(), async (c) => {
    const policy = await getAuditPolicy(db);

    return c.json({
      configured: Boolean(policy.webhookUrl),
      url: policy.webhookUrl,
      stats: options.webhook?.stats() ?? null,
    });
  });

  // Send one synthetic event to the configured (or a candidate) webhook URL (Admin only)
  app.post("/webhook/test", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const body = await c.req.json().catch(() => ({}));
    const parsed = webhookTestBodySchema.safeParse(body ?? {});

    if (!parsed.success) {
      return c.json({ error: "Invalid webhook URL", code: "VALIDATION_ERROR" }, 400);
    }

    const url = parsed.data.url ?? (await getAuditPolicy(db)).webhookUrl;

    if (!url) {
      return c.json({ error: "No webhook URL is configured", code: "WEBHOOK_NOT_CONFIGURED" }, 400);
    }

    if (!options.webhook) {
      return c.json({ error: "Webhook delivery is unavailable", code: "WEBHOOK_DISABLED" }, 503);
    }

    const result = await options.webhook.sendTest(url, actor);

    return c.json(result);
  });

  // Read-only policy summary for all authenticated users (admins receive webhookUrl)
  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const policy = await getAuditPolicy(db);

    if (currentUser.role === "admin") {
      return c.json({
        policy: {
          ...policy,
          webhookConfigured: Boolean(policy.webhookUrl),
        },
      });
    }

    return c.json({
      policy: {
        retentionDays: policy.retentionDays,
        trackDirectDownloads: policy.trackDirectDownloads,
        webhookUrl: null,
        webhookConfigured: Boolean(policy.webhookUrl),
      },
    });
  });

  // Update audit policy (Admin-only; prunes older rows when shortening retention)
  app.patch("/", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = auditPolicySchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid audit policy",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const previous = await getAuditPolicy(db);
    const next = parsed.data;

    if (next.webhookUrl) {
      // Static check here (no DNS); delivery re-validates with DNS before every POST.
      const ssrf = await validateEndpointUrl(next.webhookUrl, {
        allowPrivateEndpoints,
        skipDnsLookup: true,
      });

      if (!ssrf.allowed) {
        return c.json({ error: ssrf.reason, code: "WEBHOOK_BLOCKED" }, 400);
      }
    }

    const now = Date.now();

    const entries: Array<[string, unknown]> = [
      ["activity.retention_days", next.retentionDays],
      ["activity.track_direct_downloads", next.trackDirectDownloads],
      ["activity.webhook_url", next.webhookUrl],
    ];

    for (const [key, value] of entries) {
      await db
        .insert(appSettings)
        .values({
          key,
          valueJson: JSON.stringify(value),
          updatedBy: actor.id,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: {
            valueJson: JSON.stringify(value),
            updatedBy: actor.id,
            updatedAt: now,
          },
        });
    }

    invalidateAuditPolicyCache(db);

    if (next.retentionDays < previous.retentionDays) {
      const cutoff = now - next.retentionDays * 24 * 3600_000;
      await db.delete(activityLogs).where(lt(activityLogs.createdAt, cutoff));
    }

    await recordActivity(db, {
      category: "connection",
      action: "settings.audit_policy",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      metadata: {
        old_retention_days: previous.retentionDays,
        new_retention_days: next.retentionDays,
        track_direct_downloads: next.trackDirectDownloads,
        webhook_configured: Boolean(next.webhookUrl),
      },
    });

    return c.json({ ok: true, policy: next });
  });

  return app;
}
