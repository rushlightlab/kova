import { describe, expect, it } from "bun:test";
import { ulid } from "ulidx";
import type { DatabaseHandle } from "../src/db/client";
import { activityLogs } from "../src/db/schema";
import { createOpsHarness } from "./ops-harness";
import { readJson } from "./test-helpers";

type ActivityInsert = typeof activityLogs.$inferInsert;

interface ActivityPage {
  items: Array<{ id: string; key: string | null; action: string; actorId: string | null }>;
  nextCursor: string | null;
  pagination: { total: number; pageCount: number };
}

async function insertRows(handle: DatabaseHandle, rows: ActivityInsert[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 200) {
    await handle.db.insert(activityLogs).values(rows.slice(i, i + 200));
  }
}

function objectRow(
  seedTime: number,
  connectionId: string,
  bucket: string,
  key: string,
): ActivityInsert {
  return {
    id: ulid(seedTime),
    createdAt: seedTime,
    category: "object",
    action: "object.upload",
    actorType: "system",
    actorName: "Kova",
    connectionId,
    bucket,
    key,
    metadata: "{}",
  };
}

describe("activity log queries in SQL", () => {
  it("shows members their scoped rows even when thousands of newer rows are out of scope", async () => {
    const h = await createOpsHarness();
    const connectionId = await h.createConnection();
    const base = Date.now() - 3600_000;

    const member = await h.createMember("mia@example.com", [
      { connectionId, bucket: "assets", prefix: "client-a/", permissions: ["activity:read"] },
    ]);

    const rows: ActivityInsert[] = [
      objectRow(base + 1, connectionId, "assets", "client-a/one.pdf"),
      objectRow(base + 2, connectionId, "assets", "client-a/two.pdf"),
      objectRow(base + 3, connectionId, "assets", "client-a/three.pdf"),
      objectRow(base + 4, connectionId, "assets", "client-a"),
      objectRow(base + 5, connectionId, "other", "client-a/elsewhere.pdf"),
    ];

    for (let i = 0; i < 2500; i++) {
      rows.push(objectRow(base + 10 + i, connectionId, "assets", `client-b/${i}.bin`));
    }

    await insertRows(h.dbHandle, rows);

    const res = await h.app.request("/api/activity?category=object&page=1&pageSize=10", {
      headers: { cookie: member.cookie },
    });

    const page = await readJson<ActivityPage>(res);

    expect(page.pagination.total).toBe(3);

    expect(page.items.map((item) => item.key)).toEqual([
      "client-a/three.pdf",
      "client-a/two.pdf",
      "client-a/one.pdf",
    ]);
  });

  it("pages members through cursors without gaps or duplicates", async () => {
    const h = await createOpsHarness();
    const connectionId = await h.createConnection();
    const base = Date.now() - 3600_000;

    const member = await h.createMember("max@example.com", [
      { connectionId, bucket: "assets", prefix: null, permissions: ["activity:read"] },
    ]);

    const rows: ActivityInsert[] = [];

    for (let i = 0; i < 5; i++) {
      rows.push(objectRow(base + i * 2, connectionId, "assets", `mine-${i}.txt`));
      rows.push(objectRow(base + i * 2 + 1, connectionId, "private", `hidden-${i}.txt`));
    }

    await insertRows(h.dbHandle, rows);

    const seen: string[] = [];
    let cursor: string | null = null;

    do {
      const query = `/api/activity?category=object&limit=2${cursor ? `&cursor=${cursor}` : ""}`;
      const res = await h.app.request(query, { headers: { cookie: member.cookie } });
      const page: ActivityPage = await readJson<ActivityPage>(res);

      seen.push(...page.items.map((item) => item.key ?? ""));
      cursor = page.nextCursor;
    } while (cursor);

    expect(seen).toEqual(["mine-4.txt", "mine-3.txt", "mine-2.txt", "mine-1.txt", "mine-0.txt"]);
  });

  it("limits members to their own sign-in events", async () => {
    const h = await createOpsHarness();
    const member = await h.createMember("moe@example.com", []);

    await h.signIn("ada@example.com", "not-the-password");

    const res = await h.app.request("/api/activity?category=auth", {
      headers: { cookie: member.cookie },
    });

    const page = await readJson<ActivityPage>(res);

    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((item) => item.actorId === member.id)).toBe(true);
  });

  it("streams every matching row in CSV and JSON exports, past the old 500-row cap", async () => {
    const h = await createOpsHarness();
    const connectionId = await h.createConnection();
    const base = Date.now() - 3600_000;
    const rows: ActivityInsert[] = [];

    for (let i = 0; i < 1234; i++) {
      rows.push(objectRow(base + i, connectionId, "assets", `file-${i}.txt`));
    }

    await insertRows(h.dbHandle, rows);

    const csvRes = await h.app.request("/api/activity/export?format=csv&category=object", {
      headers: { cookie: h.adminCookie },
    });

    const csvLines = (await csvRes.text()).trim().split("\n");

    expect(csvLines[0]).toStartWith("id,created_at,category");
    expect(csvLines).toHaveLength(1235);

    const jsonRes = await h.app.request("/api/activity/export?format=json&category=object", {
      headers: { cookie: h.adminCookie },
    });

    const exported = await readJson<Array<{ key: string; metadata: object }>>(jsonRes);

    expect(exported).toHaveLength(1234);
    expect(exported[0]?.key).toBe("file-1233.txt");
    expect(exported[1233]?.key).toBe("file-0.txt");

    const emptyRes = await h.app.request("/api/activity/export?format=json&category=bogus", {
      headers: { cookie: h.adminCookie },
    });

    expect(await readJson<Array<object>>(emptyRes)).toEqual([]);
  });
});
