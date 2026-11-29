import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackupSettings } from "@kova/shared";
import { shareLinks } from "../src/db/schema";
import type { JobRecord } from "../src/jobs/runner";
import { backupFileName } from "../src/ops/backups";
import { createMaintenanceScheduler, latestBackupSlot, nextBackupSlot } from "../src/ops/scheduler";
import { createOpsHarness } from "./ops-harness";
import { readJson, type MockS3Record } from "./test-helpers";

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows may still hold WAL handles briefly; the OS temp dir is cleaned later.
    }
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "kova-ops-"));
  tempDirs.push(dir);

  return dir;
}

const daily: BackupSettings = {
  schedule: "daily",
  hourUtc: 3,
  retentionCount: 7,
  copyTarget: null,
};

async function waitForJob(h: Awaited<ReturnType<typeof createOpsHarness>>, id: string) {
  const job = await h.jobRunner.waitFor(id, 10_000);

  return job!;
}

describe("backup schedule slots", () => {
  it("computes the latest and next daily slot in UTC", () => {
    const now = Date.UTC(2026, 10, 28, 10, 15);

    expect(latestBackupSlot(daily, now)).toBe(Date.UTC(2026, 10, 28, 3));
    expect(nextBackupSlot(daily, now)).toBe(Date.UTC(2026, 10, 29, 3));

    const beforeSlot = Date.UTC(2026, 10, 28, 2, 59);
    expect(latestBackupSlot(daily, beforeSlot)).toBe(Date.UTC(2026, 10, 27, 3));
  });

  it("uses Sundays for weekly backups and nothing when off", () => {
    const weekly: BackupSettings = { ...daily, schedule: "weekly" };
    const saturday = Date.UTC(2026, 10, 28, 12);

    expect(new Date(latestBackupSlot(weekly, saturday)!).getUTCDay()).toBe(0);
    expect(latestBackupSlot(weekly, saturday)).toBe(Date.UTC(2026, 10, 22, 3));
    expect(latestBackupSlot({ ...daily, schedule: "off" }, saturday)).toBeNull();
  });
});

describe("database backups", () => {
  it("backs up with VACUUM INTO as a job, lists, downloads (Admin only) and prunes", async () => {
    const dir = makeTempDir();
    const h = await createOpsHarness({ env: { KOVA_DB_PATH: join(dir, "kova.db") } });
    const backupDir = join(dir, "backups");

    await h.jsonRequest("/api/system/backups/settings", "PUT", h.adminCookie, {
      ...daily,
      retentionCount: 2,
    });

    // Two older backups so retention has something to prune
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(join(backupDir, "kova-2026-01-01.db"), "old");
    writeFileSync(join(backupDir, "kova-2026-01-02.db"), "old");

    const started = await h.jsonRequest("/api/system/backups", "POST", h.adminCookie);
    expect(started.status).toBe(202);
    const { job } = await readJson<{ job: JobRecord }>(started);

    const done = await waitForJob(h, job.id);
    const todayName = backupFileName(new Date());

    expect(done.status).toBe("succeeded");
    expect(done.result).toMatchObject({ name: todayName, pruned: ["kova-2026-01-01.db"] });
    expect(readdirSync(backupDir).sort()).toEqual(["kova-2026-01-02.db", todayName]);

    const listRes = await h.app.request("/api/system/backups", {
      headers: { cookie: h.adminCookie },
    });

    const listing = await readJson<{
      supported: boolean;
      latest: { name: string; size: number } | null;
      lastJob: JobRecord | null;
    }>(listRes);

    expect(listing.supported).toBe(true);
    expect(listing.latest?.name).toBe(todayName);
    expect(listing.lastJob?.id).toBe(job.id);

    const download = await h.app.request("/api/system/backups/latest/download", {
      headers: { cookie: h.adminCookie },
    });

    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain(todayName);
    const bytes = new Uint8Array(await download.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 15))).toBe("SQLite format 3");

    const traversal = await h.app.request("/api/system/backups/..%2Fkova.db/download", {
      headers: { cookie: h.adminCookie },
    });

    expect(traversal.status).toBe(404);

    const member = await h.createMember("mo@example.com", []);

    const memberDownload = await h.app.request("/api/system/backups/latest/download", {
      headers: { cookie: member.cookie },
    });

    expect(memberDownload.status).toBe(403);
    expect((await h.activity("system.backup"))[0]).toMatchObject({
      status: "ok",
      category: "system",
    });
    expect(await h.activity("system.backup_download")).toHaveLength(1);
  });

  it("copies the backup to the configured connection, bucket and prefix", async () => {
    const dir = makeTempDir();
    const puts: MockS3Record[] = [];

    const h = await createOpsHarness({
      env: { KOVA_DB_PATH: join(dir, "kova.db") },
      s3Handler: async (name, input) => {
        if (name === "PutObjectCommand") puts.push(input);

        return {};
      },
    });

    const connectionId = await h.createConnection();

    const saved = await h.jsonRequest("/api/system/backups/settings", "PUT", h.adminCookie, {
      ...daily,
      copyTarget: { connectionId, bucket: "ops", prefix: "_kova-backups" },
    });

    expect(saved.status).toBe(200);

    const { job } = await readJson<{ job: JobRecord }>(
      await h.jsonRequest("/api/system/backups", "POST", h.adminCookie),
    );

    const done = await waitForJob(h, job.id);

    expect(done.status).toBe("succeeded");
    expect(puts[0]?.["Bucket"]).toBe("ops");
    expect(puts[0]?.["Key"]).toBe(`_kova-backups/${backupFileName(new Date())}`);
    expect(done.result?.["copiedTo"]).toContain("prod-r2/ops/_kova-backups/");
  });

  it("reports backups as unsupported for in-memory databases", async () => {
    const h = await createOpsHarness();
    const res = await h.jsonRequest("/api/system/backups", "POST", h.adminCookie);

    expect(res.status).toBe(409);
    expect((await readJson<{ code: string }>(res)).code).toBe("BACKUPS_UNSUPPORTED");
  });

  it("enqueues the scheduled backup once per slot", async () => {
    const dir = makeTempDir();
    const h = await createOpsHarness({ env: { KOVA_DB_PATH: join(dir, "kova.db") } });

    const scheduler = createMaintenanceScheduler({
      dbHandle: h.dbHandle,
      env: h.env,
      jobRunner: h.jobRunner,
    });

    const now = Date.UTC(2026, 10, 28, 4);
    await scheduler.tick(now);
    await h.jobRunner.waitForIdle();
    await scheduler.tick(now + 60_000);
    await h.jobRunner.waitForIdle();

    const backupJobs = await h.jobRunner.list({ type: "system.backup" });

    expect(backupJobs).toHaveLength(1);
    expect(backupJobs[0]?.params).toMatchObject({ trigger: "scheduled" });
    expect(existsSync(join(dir, "backups"))).toBe(true);
  });
});

describe("storage cleanup", () => {
  it("counts and purges only expired share links", async () => {
    const h = await createOpsHarness();
    const connectionId = await h.createConnection();
    const now = Date.now();

    const share = (id: string, expiresAt: number | null) => ({
      id,
      token: `token-${id}`,
      connectionId,
      bucket: "assets",
      prefix: "",
      expiresAt,
      createdAt: now,
    });

    await h.dbHandle.db
      .insert(shareLinks)
      .values([
        share("expired-1", now - 1000),
        share("expired-2", now - 5000),
        share("live", now + 3600_000),
        share("forever", null),
      ]);

    const before = await h.app.request("/api/system/storage", {
      headers: { cookie: h.adminCookie },
    });

    expect(await readJson<{ expiredShares: number }>(before)).toMatchObject({ expiredShares: 2 });

    const purge = await h.jsonRequest("/api/system/storage/shares/purge", "POST", h.adminCookie);
    expect(await readJson<{ purged: number }>(purge)).toEqual({ purged: 2 });

    const remaining = await h.dbHandle.db.select({ id: shareLinks.id }).from(shareLinks);
    expect(remaining.map((row) => row.id).sort()).toEqual(["forever", "live"]);
    expect(JSON.parse((await h.activity("share.purge_expired"))[0]!.metadata)).toMatchObject({
      purged: 2,
    });
  });

  it("lists unfinished multipart uploads and cleans up only those older than 24h by default", async () => {
    const aborted: string[] = [];
    const old = new Date(Date.now() - 48 * 3600_000);
    const fresh = new Date(Date.now() - 3600_000);

    const h = await createOpsHarness({
      s3Handler: async (name, input) => {
        if (name === "ListBucketsCommand") return { Buckets: [{ Name: "assets" }] };

        if (name === "ListMultipartUploadsCommand") {
          return {
            Uploads: [
              { Key: "old.iso", UploadId: "u-old", Initiated: old },
              { Key: "fresh.iso", UploadId: "u-fresh", Initiated: fresh },
            ],
            IsTruncated: false,
          };
        }

        if (name === "ListPartsCommand") {
          return {
            Parts: [
              { PartNumber: 1, Size: 5 * 1024 * 1024 },
              { PartNumber: 2, Size: 1024 },
            ],
          };
        }

        if (name === "AbortMultipartUploadCommand") aborted.push(String(input["UploadId"]));

        return {};
      },
    });

    const connectionId = await h.createConnection();

    const listRes = await h.app.request(`/api/buckets/${connectionId}/assets/multipart-uploads`, {
      headers: { cookie: h.adminCookie },
    });

    expect(
      await readJson<{ count: number; olderCount: number; totalSize: number }>(listRes),
    ).toMatchObject({
      count: 2,
      olderCount: 1,
      totalSize: 2 * (5 * 1024 * 1024 + 1024),
      olderThanHours: 24,
    });

    const scan = await h.app.request("/api/system/storage/multipart", {
      headers: { cookie: h.adminCookie },
    });

    const scanJson = await readJson<{
      buckets: Array<{ bucket: string; count: number; olderCount: number }>;
    }>(scan);

    expect(scanJson.buckets).toEqual([
      expect.objectContaining({ bucket: "assets", count: 2, olderCount: 1 }),
    ]);

    await h.jsonRequest(
      `/api/buckets/${connectionId}/assets/cleanup-multipart`,
      "POST",
      h.adminCookie,
      {},
    );

    expect(aborted).toEqual(["u-old"]);
  });
});
