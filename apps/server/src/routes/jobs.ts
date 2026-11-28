import { Hono } from "hono";
import { requireAuth, type AppVariables } from "../auth/middleware";
import { parseCsvFilter } from "../http/table-query";
import { JOB_STATUSES, type JobRecord, type JobRunner, type JobStatus } from "../jobs/runner";

function canSeeJob(user: { id: string; role: string }, job: JobRecord): boolean {
  return user.role === "admin" || job.createdBy === user.id;
}

/**
 * Background job progress API. Admins see every job; other users see only
 * the jobs they started.
 */
export function createJobsRoutes(runner: JobRunner) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const statusFilter = parseCsvFilter(c.req.query("status"));
    const limitRaw = Number.parseInt(c.req.query("limit") ?? "50", 10);
    const statuses: JobStatus[] = JOB_STATUSES.filter((status) => statusFilter.has(status));

    const jobs = await runner.list({
      createdBy: currentUser.role === "admin" ? undefined : currentUser.id,
      statuses: statusFilter.size > 0 ? statuses : undefined,
      type: c.req.query("type") || undefined,
      limit: Number.isNaN(limitRaw) ? 50 : limitRaw,
    });

    return c.json({
      jobs,
      active: runner.activeCount(),
      queued: runner.queuedCount(),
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
