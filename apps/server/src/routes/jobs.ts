import { Hono } from "hono";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { isJobSortKey } from "@kova/shared/jobs";
import { parseCsvFilter, parseTableQuery } from "../http/table-query";
import {
  JOB_STATUSES,
  type JobListFilter,
  type JobRecord,
  type JobRunner,
  type JobStatus,
} from "../jobs/runner";

function canSeeJob(user: { id: string; role: string }, job: JobRecord): boolean {
  return user.role === "admin" || job.createdBy === user.id;
}

/**
 * Background job progress API. Admins see every job; other users see only
 * the jobs they started.
 */
export function createJobsRoutes(runner: JobRunner) {
  const app = new Hono<{ Variables: AppVariables }>();

  /**
   * Without `page`/`pageSize`: the newest `limit` jobs (jobs tray, older callers).
   * With them: one table page plus `pagination`, filtered by `status`/`type` (CSV) and `q`,
   * sorted by `sortBy` (createdAt | status | type) and `sortDir`.
   */
  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const tq = parseTableQuery((k) => c.req.query(k), 10);
    const statusFilter = parseCsvFilter(c.req.query("status"));
    const typeFilter = parseCsvFilter(c.req.query("type"));
    const limitRaw = Number.parseInt(c.req.query("limit") ?? "50", 10);
    const statuses: JobStatus[] = JOB_STATUSES.filter((status) => statusFilter.has(status));
    const counters = { active: runner.activeCount(), queued: runner.queuedCount() };

    const filter: JobListFilter = {
      createdBy: currentUser.role === "admin" ? undefined : currentUser.id,
      statuses: statusFilter.size > 0 ? statuses : undefined,
      types: typeFilter.size > 0 ? [...typeFilter] : undefined,
      search: tq.q || undefined,
    };

    // A status filter naming no known status matches nothing
    const satisfiable = statusFilter.size === 0 || statuses.length > 0;

    if (!tq.hasPaginationParams) {
      const jobs = satisfiable
        ? await runner.list({ ...filter, limit: Number.isNaN(limitRaw) ? 50 : limitRaw })
        : [];

      return c.json({ jobs, ...counters });
    }

    const total = satisfiable ? await runner.count(filter) : 0;
    const pageCount = Math.max(1, Math.ceil(total / tq.pageSize));
    const page = Math.min(tq.page, pageCount);

    const jobs = satisfiable
      ? await runner.list({
          ...filter,
          sortBy: isJobSortKey(tq.sortBy) ? tq.sortBy : undefined,
          sortDir: tq.sortDir,
          limit: tq.pageSize,
          offset: (page - 1) * tq.pageSize,
        })
      : [];

    return c.json({
      jobs,
      ...counters,
      pagination: { page, pageSize: tq.pageSize, total, pageCount },
    });
  });

  app.get("/:id", requireAuth(), async (c) => {
    const job = await runner.get(c.req.param("id"));

    if (!job || !canSeeJob(c.get("user")!, job)) {
      return c.json({ error: "Job not found", code: "NOT_FOUND" }, 404);
    }

    return c.json({ job });
  });

  app.post("/:id/cancel", requireAuth(), async (c) => {
    const id = c.req.param("id");
    const existing = await runner.get(id);

    if (!existing || !canSeeJob(c.get("user")!, existing)) {
      return c.json({ error: "Job not found", code: "NOT_FOUND" }, 404);
    }

    const job = await runner.cancel(id);

    return c.json({ job });
  });

  return app;
}
