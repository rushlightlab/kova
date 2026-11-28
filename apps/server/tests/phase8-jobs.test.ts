import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { runAutoMigrations } from "../src/db/migrate";
import { jobs, objectIndex } from "../src/db/schema";
import { JobConflictError, JobRunner, type JobRecord } from "../src/jobs/runner";
import { createOpsHarness, openDatabase } from "./ops-harness";
import { readJson, type MockS3Record } from "./test-helpers";

const sleepParams = z.object({ target: z.string(), fail: z.boolean().optional() });

function deferred() {
  let release: () => void = () => undefined;

  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, release };
}

async function makeRunner(concurrency = 2) {
  const handle = openDatabase();
  await runAutoMigrations(handle);
  const runner = new JobRunner(handle.db, { concurrency, progressIntervalMs: 0 });
  const gate = deferred();

  runner.register({
    type: "test.sleep",
    paramsSchema: sleepParams,
    lockKey: (params) => `sleep:${params.target}`,
    run: async ({ params, signal, reportProgress }) => {
      reportProgress(1, 2);

      await Promise.race([
        gate.promise,
        new Promise<void>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
      ]);

      if (params.fail) throw new Error("Boom");

      reportProgress(2, 2);

      return { target: params.target };
    },
  });

  return { handle, runner, gate };
}

describe("background job runner", () => {
  it("runs a job to completion with persisted progress and result", async () => {
    const { runner, gate } = await makeRunner();

    const job = await runner.enqueue({ type: "test.sleep", params: { target: "a" }, actor: null });
    expect(["queued", "running"]).toContain(job.status);

    gate.release();
    const done = await runner.waitFor(job.id);

    expect(done).toMatchObject({
      status: "succeeded",
      progressCurrent: 2,
      progressTotal: 2,
      result: { target: "a" },
    });
    expect(done?.finishedAt).not.toBeNull();
  });

  it("refuses a second job with the same lock key while the first is active", async () => {
    const { runner, gate } = await makeRunner();

    const first = await runner.enqueue({
      type: "test.sleep",
      params: { target: "x" },
      actor: null,
    });

    const second = runner.enqueue({ type: "test.sleep", params: { target: "x" }, actor: null });
    await expect(second).rejects.toBeInstanceOf(JobConflictError);

    const other = await runner.enqueue({
      type: "test.sleep",
      params: { target: "y" },
      actor: null,
    });

    expect(other.id).not.toBe(first.id);

    gate.release();
    await runner.waitForIdle();

    const again = await runner.enqueue({
      type: "test.sleep",
      params: { target: "x" },
      actor: null,
    });

    await runner.waitFor(again.id);
    expect((await runner.get(again.id))?.status).toBe("succeeded");
  });

  it("cancels running and queued jobs", async () => {
    const { runner } = await makeRunner(1);

    const running = await runner.enqueue({
      type: "test.sleep",
      params: { target: "r" },
      actor: null,
    });

    const queued = await runner.enqueue({
      type: "test.sleep",
      params: { target: "q" },
      actor: null,
    });

    expect((await runner.cancel(queued.id))?.status).toBe("cancelled");

    await runner.cancel(running.id);
    const stopped = await runner.waitFor(running.id);

    expect(stopped?.status).toBe("cancelled");
    expect(stopped?.error).toBe("Cancelled by user");
  });

  it("records handler errors as failed jobs", async () => {
    const { runner, gate } = await makeRunner();

    const job = await runner.enqueue({
      type: "test.sleep",
      params: { target: "f", fail: true },
      actor: null,
    });

    gate.release();

    expect(await runner.waitFor(job.id)).toMatchObject({ status: "failed", error: "Boom" });
  });

  it("marks jobs left running by a previous process as failed on startup", async () => {
    const handle = openDatabase();
    await runAutoMigrations(handle);
    const now = Date.now();

    await handle.db.insert(jobs).values([
      {
        id: "01OLD-RUN",
        type: "bucket.reindex",
        status: "running",
        createdAt: now,
        updatedAt: now,
      },
      { id: "01OLD-Q", type: "bucket.reindex", status: "queued", createdAt: now, updatedAt: now },
      {
        id: "01OLD-OK",
        type: "bucket.reindex",
        status: "succeeded",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const runner = new JobRunner(handle.db);

    expect(await runner.recoverInterrupted()).toBe(2);
    expect((await runner.get("01OLD-RUN"))?.status).toBe("failed");
    expect((await runner.get("01OLD-OK"))?.status).toBe("succeeded");
  });
});

function pagedListing(pages: string[][], gate?: Promise<void>) {
  return async (name: string, input: MockS3Record): Promise<MockS3Record> => {
    if (name !== "ListObjectsV2Command") return {};

    if (gate) await gate;

    const index = input["ContinuationToken"] ? Number(input["ContinuationToken"]) : 0;
    const keys = pages[index] ?? [];

    return {
      Contents: keys.map((key) => ({ Key: key, Size: 10, LastModified: new Date() })),
      IsTruncated: index < pages.length - 1,
      NextContinuationToken: index < pages.length - 1 ? String(index + 1) : undefined,
    };
  };
}

describe("bucket reindex as a background job", () => {
  it("streams listing pages into the index, drops stale rows and reports progress", async () => {
    const h = await createOpsHarness({
      s3Handler: pagedListing([["a/1.txt", "a/2.txt"], ["b/3.txt"], ["c/4.txt", "c/5.txt"]]),
    });

    const connectionId = await h.createConnection();

    await h.dbHandle.db.insert(objectIndex).values({
      connectionId,
      bucket: "assets",
      key: "deleted/old.txt",
      size: 1,
      lastModified: 1,
      indexedAt: 1,
    });

    const res = await h.jsonRequest(
      `/api/buckets/${connectionId}/assets/reindex`,
      "POST",
      h.adminCookie,
    );

    expect(res.status).toBe(202);
    const { job } = await readJson<{ job: JobRecord }>(res);
    expect(job.type).toBe("bucket.reindex");

    let finished: JobRecord | null = null;

    for (let i = 0; i < 100 && finished?.status !== "succeeded"; i++) {
      const poll = await h.app.request(`/api/jobs/${job.id}`, {
        headers: { cookie: h.adminCookie },
      });

      finished = (await readJson<{ job: JobRecord }>(poll)).job;
      await Bun.sleep(5);
    }

    expect(finished).toMatchObject({
      status: "succeeded",
      progressCurrent: 5,
      result: { indexedCount: 5, removedCount: 1 },
    });

    const keys = await h.dbHandle.db
      .select({ key: objectIndex.key })
      .from(objectIndex)
      .where(and(eq(objectIndex.connectionId, connectionId), eq(objectIndex.bucket, "assets")));

    expect(keys.map((row) => row.key).sort()).toEqual([
      "a/1.txt",
      "a/2.txt",
      "b/3.txt",
      "c/4.txt",
      "c/5.txt",
    ]);

    expect((await h.activity("bucket.reindex"))[0]?.actorId).toBe(h.adminId);
  });

  it("allows one reindex per bucket at a time and returns the running job on conflict", async () => {
    const gate = deferred();
    const h = await createOpsHarness({ s3Handler: pagedListing([["k.txt"]], gate.promise) });
    const connectionId = await h.createConnection();
    const path = `/api/buckets/${connectionId}/assets/reindex`;

    const first = await h.jsonRequest(path, "POST", h.adminCookie);
    const second = await h.jsonRequest(path, "POST", h.adminCookie);

    expect(first.status).toBe(202);
    expect(second.status).toBe(409);

    const firstJob = (await readJson<{ job: JobRecord }>(first)).job;
    const conflict = await readJson<{ code: string; job: JobRecord }>(second);

    expect(conflict.code).toBe("JOB_CONFLICT");
    expect(conflict.job.id).toBe(firstJob.id);

    const cancel = await h.jsonRequest(`/api/jobs/${firstJob.id}/cancel`, "POST", h.adminCookie);
    expect(cancel.status).toBe(200);
    gate.release();
  });

  it("requires bucket-wide edit access and scopes the jobs API to the job owner", async () => {
    const h = await createOpsHarness({ s3Handler: pagedListing([["k.txt"]]) });
    const connectionId = await h.createConnection();

    const viewer = await h.createMember("vic@example.com", [
      { connectionId, bucket: "assets", prefix: null, permissions: ["objects:read"] },
    ]);

    const scopedEditor = await h.createMember("sue@example.com", [
      {
        connectionId,
        bucket: "assets",
        prefix: "team/",
        permissions: ["objects:read", "objects:edit"],
      },
    ]);

    const editor = await h.createMember("eve@example.com", [
      {
        connectionId,
        bucket: "assets",
        prefix: null,
        permissions: ["objects:read", "objects:edit"],
      },
    ]);

    const path = `/api/buckets/${connectionId}/assets/reindex`;

    expect((await h.jsonRequest(path, "POST", viewer.cookie)).status).toBe(403);
    expect((await h.jsonRequest(path, "POST", scopedEditor.cookie)).status).toBe(403);

    const started = await h.jsonRequest(path, "POST", editor.cookie);
    expect(started.status).toBe(202);
    const editorJob = (await readJson<{ job: JobRecord }>(started)).job;

    const viewerList = await h.app.request("/api/jobs", { headers: { cookie: viewer.cookie } });
    expect((await readJson<{ jobs: JobRecord[] }>(viewerList)).jobs).toHaveLength(0);

    const viewerGet = await h.app.request(`/api/jobs/${editorJob.id}`, {
      headers: { cookie: viewer.cookie },
    });

    expect(viewerGet.status).toBe(404);

    const viewerCancel = await h.jsonRequest(
      `/api/jobs/${editorJob.id}/cancel`,
      "POST",
      viewer.cookie,
    );

    expect(viewerCancel.status).toBe(404);

    const editorList = await h.app.request("/api/jobs", { headers: { cookie: editor.cookie } });
    expect((await readJson<{ jobs: JobRecord[] }>(editorList)).jobs[0]?.id).toBe(editorJob.id);

    const adminList = await h.app.request("/api/jobs", { headers: { cookie: h.adminCookie } });
    expect((await readJson<{ jobs: JobRecord[] }>(adminList)).jobs.map((j) => j.id)).toContain(
      editorJob.id,
    );
  });
});
