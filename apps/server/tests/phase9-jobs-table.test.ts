import { describe, expect, it } from "bun:test";
import { jobs } from "../src/db/schema";
import type { JobRecord } from "../src/jobs/runner";
import { createOpsHarness } from "./ops-harness";
import { readJson } from "./test-helpers";

interface JobsPage {
  jobs: JobRecord[];
  active: number;
  queued: number;
  pagination?: { page: number; pageSize: number; total: number; pageCount: number };
}

const BASE_TIME = Date.UTC(2026, 10, 1);

/** Seeds finished/queued rows directly so the table query is tested without running handlers. */
async function seedJobs() {
  const h = await createOpsHarness();
  const member = await h.createMember("mo@example.com", []);

  const rows: Array<{
    id: string;
    type: string;
    status: JobRecord["status"];
    createdBy: string | null;
    params?: Record<string, string | string[]>;
    result?: Record<string, string>;
  }> = [
    {
      id: "01J0000000000000000000000A",
      type: "bucket.reindex",
      status: "succeeded",
      createdBy: h.adminId,
      params: { connectionName: "prod-r2", bucket: "media" },
    },
    {
      id: "01J0000000000000000000000B",
      type: "system.backup",
      status: "failed",
      createdBy: null,
      params: { trigger: "scheduled" },
      result: { name: "kova-2026-11-01.db" },
    },
    {
      id: "01J0000000000000000000000C",
      type: "prefix-delete",
      status: "succeeded",
      createdBy: member.id,
      params: { bucket: "media", prefixes: ["photos/2019/"] },
    },
    {
      id: "01J0000000000000000000000D",
      type: "cross-copy",
      status: "cancelled",
      createdBy: member.id,
      params: { sourceBucket: "media", destBucket: "archive", destPrefix: "" },
    },
    {
      id: "01J0000000000000000000000E",
      type: "prefix-move",
      status: "queued",
      createdBy: h.adminId,
      params: { sourceBucket: "media", destBucket: "media" },
    },
  ];

  await h.dbHandle.db.insert(jobs).values(
    rows.map((row, index) => ({
      id: row.id,
      type: row.type,
      status: row.status,
      paramsJson: JSON.stringify(row.params ?? {}),
      resultJson: row.result ? JSON.stringify(row.result) : null,
      createdBy: row.createdBy,
      createdAt: BASE_TIME + index * 60_000,
      updatedAt: BASE_TIME + index * 60_000,
    })),
  );

  const list = async (query: string, cookie = h.adminCookie) => {
    const res = await h.app.request(`/api/jobs${query}`, { headers: { cookie } });

    expect(res.status).toBe(200);

    return readJson<JobsPage>(res);
  };

  return { h, member, list };
}

const ids = (page: JobsPage) => page.jobs.map((job) => job.id.slice(-1));

describe("GET /api/jobs table query", () => {
  it("pages newest first and reports the total", async () => {
    const { list } = await seedJobs();

    const first = await list("?page=1&pageSize=2");

    expect(ids(first)).toEqual(["E", "D"]);
    expect(first.pagination).toEqual({ page: 1, pageSize: 2, total: 5, pageCount: 3 });

    const last = await list("?page=3&pageSize=2");

    expect(ids(last)).toEqual(["A"]);
  });

  it("clamps a page past the end to the last page", async () => {
    const { list } = await seedJobs();

    const page = await list("?page=9&pageSize=2");

    expect(page.pagination?.page).toBe(3);
    expect(ids(page)).toEqual(["A"]);
  });

  it("filters by status and type lists", async () => {
    const { list } = await seedJobs();

    const finished = await list("?page=1&pageSize=10&status=failed,cancelled");

    expect(ids(finished)).toEqual(["D", "B"]);
    expect(finished.pagination?.total).toBe(2);

    const folderJobs = await list("?page=1&pageSize=10&type=prefix-delete,prefix-move");

    expect(ids(folderJobs)).toEqual(["E", "C"]);
  });

  it("returns nothing for a status filter with no known statuses", async () => {
    const { list } = await seedJobs();

    const page = await list("?page=1&pageSize=10&status=exploded");

    expect(page.jobs).toHaveLength(0);
    expect(page.pagination?.total).toBe(0);
  });

  it("searches type labels, targets, backup names and creators", async () => {
    const { list } = await seedJobs();

    expect(ids(await list("?page=1&pageSize=10&q=folder delete"))).toEqual(["C"]);
    expect(ids(await list("?page=1&pageSize=10&q=archive"))).toEqual(["D"]);
    expect(ids(await list("?page=1&pageSize=10&q=kova-2026-11-01"))).toEqual(["B"]);
    expect(ids(await list("?page=1&pageSize=10&q=mo@example.com"))).toEqual(["D", "C"]);
    expect(ids(await list("?page=1&pageSize=10&q=scheduled"))).toEqual(["B"]);
  });

  it("sorts by created time, status and readable type", async () => {
    const { list } = await seedJobs();

    expect(ids(await list("?page=1&pageSize=10&sortBy=createdAt&sortDir=asc"))).toEqual([
      "A",
      "B",
      "C",
      "D",
      "E",
    ]);

    const byStatus = await list("?page=1&pageSize=10&sortBy=status&sortDir=asc");

    expect(byStatus.jobs.map((job) => job.status)).toEqual([
      "cancelled",
      "failed",
      "queued",
      "succeeded",
      "succeeded",
    ]);

    // Backup, Copy, Folder delete, Folder move, Reindex
    expect(ids(await list("?page=1&pageSize=10&sortBy=type&sortDir=asc"))).toEqual([
      "B",
      "D",
      "C",
      "E",
      "A",
    ]);
  });

  it("limits members to their own jobs, also when paging and searching", async () => {
    const { list, member } = await seedJobs();

    const own = await list("?page=1&pageSize=10", member.cookie);

    expect(ids(own)).toEqual(["D", "C"]);
    expect(own.pagination?.total).toBe(2);

    const search = await list("?page=1&pageSize=10&q=media", member.cookie);

    expect(ids(search)).toEqual(["D", "C"]);
  });

  it("keeps the legacy response without table params", async () => {
    const { list } = await seedJobs();

    const legacy = await list("?status=queued,running&limit=5");

    expect(ids(legacy)).toEqual(["E"]);
    expect(legacy.pagination).toBeUndefined();
    expect(legacy).toMatchObject({ active: expect.any(Number), queued: expect.any(Number) });
  });
});
