import { and, asc, count, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  auditPolicySchema,
  normalizeScopePrefix,
  ruleMatchesScope,
  type ScopePermission,
} from "@kova/shared";
import { getAuditPolicy, invalidateAuditPolicyCache } from "../audit/policy";
import type { ActivityWebhookDispatcher } from "../audit/webhook";
import { recordActivity, type AuditMetadata } from "../audit/writer";
import { requireAdmin, requireAuth, type AppVariables } from "../auth/middleware";
import type { KovaDb } from "../db/client";
import { activityLogs, appSettings, connectionPermissions } from "../db/schema";
import { parseCsvFilter, parseTableQuery } from "../http/table-query";
import { validateEndpointUrl } from "../security/ssrf";

export { getAuditPolicy };

type ActivityCategoryValue = "object" | "share" | "connection" | "user" | "auth" | "system";

type ActivityStatusValue = "ok" | "failed";

function toValidActivityCategory(v: string): ActivityCategoryValue | null {
  switch (v) {
    case "object":
    case "share":
    case "connection":
    case "user":
    case "auth":
    case "system":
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

type ActivityRowValue = typeof activityLogs.$inferSelect;

interface MemberActivityRule {
  connectionId: string;
  bucket: string | null;
  prefix: string | null;
  permissions: ScopePermission[];
}

interface ActivityFilterParams {
  action?: string;
  category?: string;
  status?: string;
  window?: string;
  q?: string;
}

interface ActivityQueryPlan {
  /** False when a filter can never match (e.g. unknown category). */
  satisfiable: boolean;
  scope: SQL | undefined;
  filters: SQL[];
  /** Filters except `action` and `q`, used to list the selectable actions. */
  facetFilters: SQL[];
  memberRules: MemberActivityRule[] | null;
}

const EXPORT_BATCH_SIZE = 500;

const ACTIVITY_SORT_COLUMNS = {
  action: activityLogs.action,
  category: activityLogs.category,
  status: activityLogs.status,
  actorName: activityLogs.actorName,
  createdAt: activityLogs.createdAt,
} as const;

function isActivitySortKey(key: string): key is keyof typeof ACTIVITY_SORT_COLUMNS {
  return Object.hasOwn(ACTIVITY_SORT_COLUMNS, key);
}

/**
 * Members see their own auth/share events plus rows inside scopes that grant
 * `activity:read`; the same rule `ruleMatchesScope` applies, expressed in SQL.
 */
function memberScopeCondition(userId: string, rules: MemberActivityRule[]): SQL | undefined {
  const own = and(
    inArray(activityLogs.category, ["auth", "share"]),
    eq(activityLogs.actorId, userId),
  );

  const scoped: SQL[] = [];

  for (const rule of rules) {
    if (!rule.permissions.includes("activity:read")) continue;

    const parts: SQL[] = [eq(activityLogs.connectionId, rule.connectionId)];

    if (rule.bucket !== null) {
      parts.push(eq(activityLogs.bucket, rule.bucket));
    }

    const prefix = normalizeScopePrefix(rule.prefix);

    if (prefix) {
      parts.push(sql`substr(${activityLogs.key}, 1, ${prefix.length}) = ${prefix}`);
    }

    const clause = and(...parts);

    if (clause) scoped.push(clause);
  }

  return or(own, ...scoped);
}

function buildFilterConditions(params: ActivityFilterParams) {
  const facetFilters: SQL[] = [];
  const categorySet = parseCsvFilter(params.category);
  const statusSet = parseCsvFilter(params.status);
  const validCategories: ActivityCategoryValue[] = [];
  const validStatuses: ActivityStatusValue[] = [];

  for (const entry of categorySet) {
    const cat = toValidActivityCategory(entry);

    if (cat) validCategories.push(cat);
  }

  for (const entry of statusSet) {
    const st = toValidActivityStatus(entry);

    if (st) validStatuses.push(st);
  }

  const satisfiable =
    !(categorySet.size > 0 && validCategories.length === 0) &&
    !(statusSet.size > 0 && validStatuses.length === 0);

  if (validCategories.length > 0) {
    facetFilters.push(inArray(activityLogs.category, validCategories));
  }

  if (validStatuses.length > 0) {
    facetFilters.push(inArray(activityLogs.status, validStatuses));
  }

  if (params.window === "24h") {
    facetFilters.push(gte(activityLogs.createdAt, Date.now() - 24 * 3600_000));
  } else if (params.window === "7d") {
    facetFilters.push(gte(activityLogs.createdAt, Date.now() - 7 * 24 * 3600_000));
  }

  const filters = [...facetFilters];
  const actionSet = parseCsvFilter(params.action);

  if (actionSet.size > 0) {
    filters.push(inArray(sql`lower(${activityLogs.action})`, [...actionSet]));
  }

  const q = params.q?.trim().toLowerCase() ?? "";

  if (q) {
    filters.push(
      sql`instr(lower(${activityLogs.action} || ' ' || ${activityLogs.actorName} || ' ' || coalesce(${activityLogs.actorEmail}, '') || ' ' || coalesce(${activityLogs.connectionName}, '') || ' ' || coalesce(${activityLogs.bucket}, '') || ' ' || coalesce(${activityLogs.key}, '')), ${q}) > 0`,
    );
  }

  return { satisfiable, filters, facetFilters };
}

function parseMetadata(raw: string): AuditMetadata {
  // SAFETY: activity_logs.metadata is written via recordActivity as AuditMetadata JSON.
  return JSON.parse(raw) as AuditMetadata;
}

const moveMetadataSchema = z.object({ dest_key: z.string().optional() }).passthrough();

/** Hides move/rename destinations that fall outside the member's readable scopes. */
function maskOutOfScopeDestination(
  row: ActivityRowValue,
  memberRules: MemberActivityRule[] | null,
): ActivityRowValue {
  if (!memberRules || !row.connectionId) return row;

  const mdParsed = moveMetadataSchema.safeParse(JSON.parse(row.metadata));
  const destKey = mdParsed.success ? (mdParsed.data.dest_key ?? null) : null;

  if (!mdParsed.success || !destKey) return row;

  const visible = memberRules.some((r) =>
    ruleMatchesScope(r, {
      connectionId: row.connectionId!,
      bucket: row.bucket,
      key: destKey,
      permission: "activity:read",
    }),
  );

  if (visible) return row;

  return {
    ...row,
    metadata: JSON.stringify({ ...mdParsed.data, dest_key: "[outside your scope]" }),
  };
}

function toActivityJson(row: ActivityRowValue) {
  return { ...row, metadata: parseMetadata(row.metadata) };
}

function toActivityCsvLine(row: ActivityRowValue): string {
  return [
    csvEscape(row.id),
    csvEscape(new Date(row.createdAt).toISOString()),
    csvEscape(row.category),
    csvEscape(row.action),
    csvEscape(row.status),
    csvEscape(row.actorName),
    csvEscape(row.actorEmail),
    csvEscape(row.connectionName),
    csvEscape(row.bucket),
    csvEscape(row.key),
    csvEscape(row.ipAddress),
  ].join(",");
}

const ACTIVITY_CSV_HEADER =
  "id,created_at,category,action,status,actor_name,actor_email,connection_name,bucket,key,ip_address";

export function createActivityRoutes(db: KovaDb) {
  const app = new Hono<{ Variables: AppVariables }>();

  async function planQuery(
    currentUser: { id: string; role: string },
    params: ActivityFilterParams,
  ): Promise<ActivityQueryPlan> {
    const { satisfiable, filters, facetFilters } = buildFilterConditions(params);

    if (currentUser.role === "admin") {
      return { satisfiable, scope: undefined, filters, facetFilters, memberRules: null };
    }

    const perms = await db
      .select()
      .from(connectionPermissions)
      .where(eq(connectionPermissions.userId, currentUser.id));

    const memberRules = perms.map((p) => ({
      connectionId: p.connectionId,
      bucket: p.bucket,
      prefix: p.prefix,
      // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
      permissions: JSON.parse(p.permissions) as ScopePermission[],
    }));

    return {
      satisfiable,
      scope: memberScopeCondition(currentUser.id, memberRules),
      filters,
      facetFilters,
      memberRules,
    };
  }

  async function queryScopedLogs(
    currentUser: { id: string; role: string },
    params: ActivityFilterParams & {
      cursor?: string;
      sortBy?: string;
      sortDir?: "asc" | "desc";
      page?: number;
      pageSize?: number;
      limit: number;
    },
  ) {
    const plan = await planQuery(currentUser, params);
    const pageSize = params.pageSize ?? params.limit;

    if (!plan.satisfiable) {
      return {
        items: [],
        nextCursor: null,
        availableActions: [],
        pagination: { page: params.page ?? 1, pageSize, total: 0, pageCount: 1 },
      };
    }

    const where = and(plan.scope, ...plan.filters);

    const facetRows = await db
      .selectDistinct({ action: activityLogs.action })
      .from(activityLogs)
      .where(and(plan.scope, ...plan.facetFilters))
      .orderBy(asc(activityLogs.action))
      .limit(500);

    const availableActions = facetRows.map((r) => r.action);
    const [countRow] = await db.select({ total: count() }).from(activityLogs).where(where);
    const total = countRow?.total ?? 0;

    if (params.page !== undefined && params.pageSize !== undefined) {
      const pageCount = Math.max(1, Math.ceil(total / params.pageSize));
      const page = Math.min(params.page, pageCount);
      const direction = params.sortDir === "asc" ? asc : desc;

      const sortColumn =
        params.sortBy && isActivitySortKey(params.sortBy)
          ? ACTIVITY_SORT_COLUMNS[params.sortBy]
          : null;

      const rows = await db
        .select()
        .from(activityLogs)
        .where(where)
        .orderBy(
          ...(sortColumn
            ? [direction(sortColumn), direction(activityLogs.id)]
            : [desc(activityLogs.id)]),
        )
        .limit(params.pageSize)
        .offset((page - 1) * params.pageSize);

      const items = rows.map((row) => maskOutOfScopeDestination(row, plan.memberRules));
      const nextCursor = page < pageCount ? (items[items.length - 1]?.id ?? null) : null;

      return {
        items,
        nextCursor,
        availableActions,
        pagination: { page, pageSize: params.pageSize, total, pageCount },
      };
    }

    const rows = await db
      .select()
      .from(activityLogs)
      .where(and(where, params.cursor ? lt(activityLogs.id, params.cursor) : undefined))
      .orderBy(desc(activityLogs.id))
      .limit(params.limit + 1);

    const hasMore = rows.length > params.limit;

    const items = rows
      .slice(0, params.limit)
      .map((row) => maskOutOfScopeDestination(row, plan.memberRules));

    return {
      items,
      nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null,
      availableActions,
      pagination: {
        page: 1,
        pageSize: params.limit,
        total,
        pageCount: Math.max(1, Math.ceil(total / params.limit)),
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
      items: items.map(toActivityJson),
      nextCursor,
      pagination,
      availableActions,
    });
  });

  // Export every matching row as streamed CSV or JSON (cursor-batched through SQLite)
  app.get("/export", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const format = c.req.query("format") === "csv" ? "csv" : "json";

    const plan = await planQuery(currentUser, {
      action: c.req.query("action") || undefined,
      category: c.req.query("category") || undefined,
      status: c.req.query("status") || undefined,
      window: c.req.query("window") || undefined,
      q: c.req.query("q") || undefined,
    });

    const where = and(plan.scope, ...plan.filters);
    const encoder = new TextEncoder();
    let cursor: string | null = null;
    let written = 0;
    let finished = !plan.satisfiable;

    const encodeRow = (row: ActivityRowValue) =>
      format === "csv"
        ? `\n${toActivityCsvLine(row)}`
        : `${written === 0 ? "\n" : ",\n"}${JSON.stringify(toActivityJson(row))}`;

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(format === "csv" ? ACTIVITY_CSV_HEADER : "["));
      },
      async pull(controller) {
        if (finished) {
          if (format === "json") controller.enqueue(encoder.encode(written > 0 ? "\n]\n" : "]\n"));
          controller.close();

          return;
        }

        const batch = await db
          .select()
          .from(activityLogs)
          .where(and(where, cursor ? lt(activityLogs.id, cursor) : undefined))
          .orderBy(desc(activityLogs.id))
          .limit(EXPORT_BATCH_SIZE);

        let chunk = "";

        for (const row of batch) {
          chunk += encodeRow(maskOutOfScopeDestination(row, plan.memberRules));
          written++;
        }

        if (chunk) controller.enqueue(encoder.encode(chunk));

        cursor = batch[batch.length - 1]?.id ?? cursor;
        finished = batch.length < EXPORT_BATCH_SIZE;
      },
    });

    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type":
          format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="kova-activity.${format}"`,
        "Cache-Control": "no-store",
      },
    });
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
      category: "system",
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
