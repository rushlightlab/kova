import { and, asc, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { ulid } from "ulidx";
import type { z } from "zod";
import { JOB_TYPE_LABELS, type JobSortKey } from "@kova/shared/jobs";
import type { KovaDb } from "../db/client";
import { jobs, user as userTable } from "../db/schema";

export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "cancelled"] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export type JobJsonValue =
  | string
  | number
  | boolean
  | null
  | JobJsonValue[]
  | { [key: string]: JobJsonValue };

export interface JobJsonObject {
  [key: string]: JobJsonValue;
}

export interface JobActor {
  id: string;
  name: string;
  email: string;
  ipAddress?: string | null;
}

export interface JobContext<P> {
  jobId: string;
  params: P;
  actor: JobActor | null;
  signal: AbortSignal;
  /**
   * Records progress; persisted at most every `progressIntervalMs` plus once at the end.
   * `detail` (e.g. running deleted/failed counts) is stored as the job's interim result and
   * kept as the result when the job is cancelled or fails.
   */
  reportProgress: (current: number, total?: number | null, detail?: JobJsonObject) => void;
}

/**
 * One background job type. Add new types (prefix delete/move, cross-provider
 * copy, bulk rename) by writing a handler and calling `JobRunner.register`.
 */
export interface JobHandler<P extends JobJsonObject> {
  type: string;
  paramsSchema: z.ZodType<P>;
  /** Jobs sharing a lock key never run concurrently (e.g. one reindex per bucket). */
  lockKey: (params: P) => string | null;
  run: (ctx: JobContext<P>) => Promise<JobJsonObject>;
}

export interface JobRecord {
  id: string;
  type: string;
  status: JobStatus;
  lockKey: string | null;
  progressCurrent: number;
  progressTotal: number | null;
  params: JobJsonObject;
  result: JobJsonObject | null;
  error: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  updatedAt: number;
  cancelRequested: boolean;
}

export class JobConflictError extends Error {
  readonly code = "JOB_CONFLICT";

  constructor(readonly existingJobId: string) {
    super("A job for the same target is already queued or running");
    this.name = "JobConflictError";
  }
}

export class UnknownJobTypeError extends Error {
  readonly code = "UNKNOWN_JOB_TYPE";

  constructor(type: string) {
    super(`Unknown job type: ${type}`);
    this.name = "UnknownJobTypeError";
  }
}

interface PreparedJob {
  params: JobJsonObject;
  lockKey: string | null;
  run: (ctx: Omit<JobContext<JobJsonObject>, "params">) => Promise<JobJsonObject>;
}

interface RegisteredHandler {
  prepare: (raw: JobJsonObject) => PreparedJob;
}

interface PendingJob {
  id: string;
  prepared: PreparedJob;
  actor: JobActor | null;
}

interface RunningJob {
  controller: AbortController;
  done: Promise<void>;
}

export interface JobListFilter {
  createdBy?: string;
  statuses?: JobStatus[];
  /** One exact type (kept for older callers); combined with `types` when both are set. */
  type?: string;
  types?: string[];
  /** Case-insensitive match on type and its label, target params, backup name and creator. */
  search?: string;
}

export interface JobPageOptions {
  limit?: number;
  offset?: number;
  sortBy?: JobSortKey;
  sortDir?: "asc" | "desc";
}

/** `CASE type WHEN 'prefix-delete' THEN 'folder delete' ... END`: searchable, sortable labels. */
const JOB_TYPE_LABEL_SQL = sql`CASE ${jobs.type} ${sql.join(
  Object.entries(JOB_TYPE_LABELS).map(
    ([type, label]) => sql`WHEN ${type} THEN ${label.toLowerCase()}`,
  ),
  sql` `,
)} ELSE lower(${jobs.type}) END`;

const JOB_SORT_COLUMNS = {
  createdAt: jobs.createdAt,
  status: jobs.status,
  type: JOB_TYPE_LABEL_SQL,
} as const;

function jobConditions(filter: JobListFilter & { ids?: string[] }): SQL[] {
  const conditions: SQL[] = [];

  if (filter.ids) conditions.push(inArray(jobs.id, filter.ids));

  if (filter.createdBy) conditions.push(eq(jobs.createdBy, filter.createdBy));

  if (filter.statuses && filter.statuses.length > 0) {
    conditions.push(inArray(jobs.status, filter.statuses));
  }

  if (filter.type) conditions.push(eq(jobs.type, filter.type));

  if (filter.types && filter.types.length > 0) conditions.push(inArray(jobs.type, filter.types));

  const search = filter.search?.trim().toLowerCase();

  if (search) {
    conditions.push(
      sql`instr(lower(${jobs.type} || ' ' || ${JOB_TYPE_LABEL_SQL} || ' ' || ${jobs.paramsJson} || ' ' || coalesce(json_extract(${jobs.resultJson}, '$.name'), '') || ' ' || coalesce(${userTable.name}, 'scheduled') || ' ' || coalesce(${userTable.email}, '')), ${search}) > 0`,
    );
  }

  return conditions;
}

export interface JobRunnerOptions {
  concurrency?: number;
  progressIntervalMs?: number;
}

const INTERRUPTED_MESSAGE = "Interrupted by a server restart";

function parseJsonObject(raw: string | null): JobJsonObject | null {
  if (!raw) return null;

  try {
    // SAFETY: jobs.params_json / result_json are only written from JobJsonObject values.
    return JSON.parse(raw) as JobJsonObject;
  } catch {
    return null;
  }
}

function isJobStatus(value: string): value is JobStatus {
  return JOB_STATUSES.some((status) => status === value);
}

/**
 * Single-process background job runner backed by the `jobs` table:
 * bounded concurrency, per-key locks, cooperative cancellation through
 * AbortSignal, and throttled progress writes.
 */
export class JobRunner {
  private readonly handlers = new Map<string, RegisteredHandler>();
  private readonly pending: PendingJob[] = [];
  private readonly running = new Map<string, RunningJob>();
  private readonly locks = new Map<string, string>();
  private readonly concurrency: number;
  private readonly progressIntervalMs: number;
  private stopped = false;

  constructor(
    private readonly db: KovaDb,
    options: JobRunnerOptions = {},
  ) {
    this.concurrency = Math.max(1, options.concurrency ?? 2);
    this.progressIntervalMs = options.progressIntervalMs ?? 500;
  }

  register<P extends JobJsonObject>(handler: JobHandler<P>): void {
    this.handlers.set(handler.type, {
      prepare: (raw) => {
        const params = handler.paramsSchema.parse(raw);

        return {
          params,
          lockKey: handler.lockKey(params),
          run: (ctx) => handler.run({ ...ctx, params }),
        };
      },
    });
  }

  hasHandler(type: string): boolean {
    return this.handlers.has(type);
  }

  activeCount(): number {
    return this.running.size;
  }

  queuedCount(): number {
    return this.pending.length;
  }

  /** Marks rows left queued/running by a previous process as failed. */
  async recoverInterrupted(): Promise<number> {
    const now = Date.now();

    const rows = await this.db
      .update(jobs)
      .set({ status: "failed", error: INTERRUPTED_MESSAGE, finishedAt: now, updatedAt: now })
      .where(inArray(jobs.status, ["queued", "running"]))
      .returning({ id: jobs.id });

    return rows.length;
  }

  async enqueue(input: {
    type: string;
    params: JobJsonObject;
    actor: JobActor | null;
  }): Promise<JobRecord> {
    if (this.stopped) {
      throw new Error("Job runner is shutting down");
    }

    const handler = this.handlers.get(input.type);

    if (!handler) throw new UnknownJobTypeError(input.type);

    const prepared = handler.prepare(input.params);
    const id = ulid();

    if (prepared.lockKey) {
      const holder = this.locks.get(prepared.lockKey);

      if (holder) throw new JobConflictError(holder);

      this.locks.set(prepared.lockKey, id);
    }

    const now = Date.now();

    try {
      await this.db.insert(jobs).values({
        id,
        type: input.type,
        status: "queued",
        lockKey: prepared.lockKey,
        progressCurrent: 0,
        progressTotal: null,
        paramsJson: JSON.stringify(prepared.params),
        createdBy: input.actor?.id ?? null,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      this.releaseLock(prepared.lockKey, id);
      throw err;
    }

    this.pending.push({ id, prepared, actor: input.actor });
    this.pump();

    return (await this.get(id))!;
  }

  async get(id: string): Promise<JobRecord | null> {
    const [row] = await this.list({ ids: [id], limit: 1 });

    return row ?? null;
  }

  /** Matching jobs, newest first unless `sortBy` is set (ties break on id in the same direction). */
  async list(
    filter: JobListFilter & JobPageOptions & { ids?: string[] } = {},
  ): Promise<JobRecord[]> {
    const conditions = jobConditions(filter);
    const direction = filter.sortDir === "asc" ? asc : desc;
    const sortColumn = filter.sortBy ? JOB_SORT_COLUMNS[filter.sortBy] : null;

    const rows = await this.db
      .select({ job: jobs, createdByName: userTable.name })
      .from(jobs)
      .leftJoin(userTable, eq(userTable.id, jobs.createdBy))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(...(sortColumn ? [direction(sortColumn), direction(jobs.id)] : [desc(jobs.id)]))
      .limit(Math.min(Math.max(filter.limit ?? 50, 1), 200))
      .offset(Math.max(0, filter.offset ?? 0));

    return rows.map(({ job, createdByName }) => ({
      id: job.id,
      type: job.type,
      status: isJobStatus(job.status) ? job.status : "failed",
      lockKey: job.lockKey,
      progressCurrent: job.progressCurrent,
      progressTotal: job.progressTotal,
      params: parseJsonObject(job.paramsJson) ?? {},
      result: parseJsonObject(job.resultJson),
      error: job.error,
      createdBy: job.createdBy,
      createdByName,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      updatedAt: job.updatedAt,
      cancelRequested: this.running.get(job.id)?.controller.signal.aborted ?? false,
    }));
  }

  /** Number of jobs matching `filter` (for table pagination). */
  async count(filter: JobListFilter = {}): Promise<number> {
    const conditions = jobConditions(filter);

    const [row] = await this.db
      .select({ total: count() })
      .from(jobs)
      .leftJoin(userTable, eq(userTable.id, jobs.createdBy))
      .where(conditions.length > 0 ? and(...conditions) : undefined);

    return row?.total ?? 0;
  }

  /** Cancels a queued job immediately or signals a running one to stop. */
  async cancel(id: string): Promise<JobRecord | null> {
    const queuedIndex = this.pending.findIndex((job) => job.id === id);

    if (queuedIndex >= 0) {
      const [job] = this.pending.splice(queuedIndex, 1);
      this.releaseLock(job!.prepared.lockKey, id);
      await this.finish(id, "cancelled", { error: "Cancelled before it started" });
    } else {
      this.running.get(id)?.controller.abort(new Error("Cancelled by user"));
    }

    return this.get(id);
  }

  /** Resolves once the job leaves the queue/running set (or after `timeoutMs`). */
  async waitFor(id: string, timeoutMs = 30_000): Promise<JobRecord | null> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const runningJob = this.running.get(id);

      if (runningJob) {
        await Promise.race([runningJob.done, Bun.sleep(Math.max(1, deadline - Date.now()))]);
      } else if (this.pending.some((job) => job.id === id)) {
        await Bun.sleep(10);
      } else {
        break;
      }
    }

    return this.get(id);
  }

  /** Waits until nothing is queued or running (used by tests and shutdown). */
  async waitForIdle(timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;

    while ((this.running.size > 0 || this.pending.length > 0) && Date.now() < deadline) {
      await Promise.race([
        Promise.all([...this.running.values()].map((job) => job.done)),
        Bun.sleep(10),
      ]);
    }
  }

  /** Stops accepting work, aborts running jobs and waits briefly for them to settle. */
  async stop(timeoutMs = 5000): Promise<void> {
    this.stopped = true;

    for (const job of this.pending.splice(0)) {
      this.releaseLock(job.prepared.lockKey, job.id);
      await this.finish(job.id, "failed", { error: "Server shut down before the job started" });
    }

    for (const job of this.running.values()) {
      job.controller.abort(new Error("Server shutting down"));
    }

    await this.waitForIdle(timeoutMs);
  }

  private pump(): void {
    while (!this.stopped && this.running.size < this.concurrency && this.pending.length > 0) {
      const next = this.pending.shift()!;
      const controller = new AbortController();

      const done = this.execute(next, controller).catch((err) => {
        console.error(`[kova] Job ${next.id} crashed:`, err);
      });

      this.running.set(next.id, { controller, done });
    }
  }

  private async execute(job: PendingJob, controller: AbortController): Promise<void> {
    const startedAt = Date.now();
    let latestCurrent = 0;
    let latestTotal: number | null = null;
    let latestDetail: JobJsonObject | undefined;
    let lastWriteAt = 0;
    let progressWrite: Promise<void> = Promise.resolve();

    const writeProgress = () => {
      lastWriteAt = Date.now();
      const current = latestCurrent;
      const total = latestTotal;
      const detailJson = latestDetail ? JSON.stringify(latestDetail) : undefined;

      progressWrite = progressWrite
        .then(async () => {
          const values: Partial<typeof jobs.$inferInsert> = {
            progressCurrent: current,
            progressTotal: total,
            updatedAt: Date.now(),
          };

          if (detailJson !== undefined) values.resultJson = detailJson;

          await this.db.update(jobs).set(values).where(eq(jobs.id, job.id));
        })
        .catch((err) => {
          console.error(`[kova] Job ${job.id} progress write failed:`, err);
        });
    };

    try {
      await this.db
        .update(jobs)
        .set({ status: "running", startedAt, updatedAt: startedAt })
        .where(eq(jobs.id, job.id));

      const result = await job.prepared.run({
        jobId: job.id,
        actor: job.actor,
        signal: controller.signal,
        reportProgress: (current, total, detail) => {
          latestCurrent = current;

          if (total !== undefined) latestTotal = total;

          if (detail !== undefined) latestDetail = detail;

          if (Date.now() - lastWriteAt >= this.progressIntervalMs) writeProgress();
        },
      });

      await progressWrite;

      if (controller.signal.aborted) {
        await this.finish(job.id, this.abortStatus(), {
          error: this.abortReason(controller),
          result: latestDetail,
          progress: [latestCurrent, latestTotal],
        });
      } else {
        await this.finish(job.id, "succeeded", { result, progress: [latestCurrent, latestTotal] });
      }
    } catch (err) {
      await progressWrite;

      const message = controller.signal.aborted
        ? this.abortReason(controller)
        : err instanceof Error
          ? err.message
          : String(err);

      await this.finish(job.id, controller.signal.aborted ? this.abortStatus() : "failed", {
        error: message,
        result: latestDetail,
        progress: [latestCurrent, latestTotal],
      });
    } finally {
      this.releaseLock(job.prepared.lockKey, job.id);
      this.running.delete(job.id);
      this.pump();
    }
  }

  private abortStatus(): JobStatus {
    return this.stopped ? "failed" : "cancelled";
  }

  private abortReason(controller: AbortController): string {
    const reason: Error | string | null = controller.signal.reason ?? null;

    return reason instanceof Error ? reason.message : String(reason ?? "Cancelled");
  }

  private async finish(
    id: string,
    status: JobStatus,
    outcome: {
      result?: JobJsonObject;
      error?: string;
      progress?: [number, number | null];
    },
  ): Promise<void> {
    const now = Date.now();

    const values: Partial<typeof jobs.$inferInsert> = {
      status,
      resultJson: outcome.result ? JSON.stringify(outcome.result) : null,
      error: outcome.error ?? null,
      finishedAt: now,
      updatedAt: now,
    };

    if (outcome.progress) {
      values.progressCurrent = outcome.progress[0];
      values.progressTotal = outcome.progress[1];
    }

    await this.db.update(jobs).set(values).where(eq(jobs.id, id));
  }

  private releaseLock(lockKey: string | null, id: string): void {
    if (lockKey && this.locks.get(lockKey) === id) {
      this.locks.delete(lockKey);
    }
  }
}
