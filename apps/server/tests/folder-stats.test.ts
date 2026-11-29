import { describe, expect, it } from "bun:test";
import { objectIndex } from "../src/db/schema";
import { FakeS3, fakeS3World } from "./fake-s3";
import { createOpsHarness } from "./ops-harness";
import { readJson } from "./test-helpers";

const KEY = "AKIA-TEST-1234";

interface ListBody {
  prefixes: string[];
  prefixStats: Record<string, { count: number; size: number }>;
}

describe("folder item counts", () => {
  it("does not count a folder's own placeholder object as one of its items", async () => {
    const s3 = new FakeS3();
    const keys = ["made/", "made/a.txt", "made/b.txt", "made/sub/", "empty/", "plain/c.txt"];

    for (const key of keys) s3.put("media", key, { body: key.endsWith("/") ? "" : "x" });

    const h = await createOpsHarness({ s3Handler: fakeS3World({ [KEY]: s3 }) });
    const connectionId = await h.createConnection("primary", KEY);

    await h.dbHandle.db.insert(objectIndex).values(
      keys.map((key) => ({
        connectionId,
        bucket: "media",
        key,
        size: key.endsWith("/") ? 0 : 1,
        lastModified: 1,
        indexedAt: 1,
      })),
    );

    const res = await h.app.request(`/api/objects?connectionId=${connectionId}&bucket=media`, {
      headers: { cookie: h.adminCookie },
    });

    const body = await readJson<ListBody>(res);

    expect(body.prefixes.sort()).toEqual(["empty/", "made/", "plain/"]);
    // Two files plus the nested `sub/` folder; `made/` itself is not an item
    expect(body.prefixStats["made/"]).toEqual(expect.objectContaining({ count: 3, size: 2 }));
    expect(body.prefixStats["empty/"]).toEqual(expect.objectContaining({ count: 0, size: 0 }));
    expect(body.prefixStats["plain/"]).toEqual(expect.objectContaining({ count: 1 }));
  });
});
