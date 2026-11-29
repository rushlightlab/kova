import { describe, expect, it } from "bun:test";
import { z } from "zod";
import { shareLinks } from "../src/db/schema";
import type { JobRecord } from "../src/jobs/runner";
import { FakeS3, fakeS3World } from "./fake-s3";
import { createOpsHarness, type JsonBody } from "./ops-harness";
import { readJson } from "./test-helpers";

const KEY = "AKIA-TEST-1234";

const auditSchema = z.object({ updated_shares: z.number() });

async function setup(s3: FakeS3) {
  const h = await createOpsHarness({ s3Handler: fakeS3World({ [KEY]: s3 }) });
  const connectionId = await h.createConnection("primary", KEY);

  const share = async (id: string, bucket: string, prefix: string) => {
    await h.dbHandle.db.insert(shareLinks).values({
      id,
      token: `token-${id}`,
      connectionId,
      bucket,
      prefix,
      targetKind: prefix === "" || prefix.endsWith("/") ? "folder" : "object",
      createdAt: Date.now(),
    });
  };

  const targets = async () =>
    Object.fromEntries(
      (await h.dbHandle.db.select().from(shareLinks)).map((row) => [
        row.id,
        `${row.bucket}/${row.prefix}`,
      ]),
    );

  const runJob = async (path: string, body: JsonBody) => {
    const res = await h.jsonRequest(`/api/object-jobs/${path}`, "POST", h.adminCookie, body);
    expect(res.status).toBe(202);

    const { job } = await readJson<{ job: JobRecord }>(res);

    return (await h.jobRunner.waitFor(job.id, 10_000))!;
  };

  const updatedShares = async (action: string) =>
    auditSchema.parse(JSON.parse((await h.activity(action))[0]!.metadata)).updated_shares;

  return { h, connectionId, share, targets, runJob, updatedShares };
}

describe("share links follow moved objects", () => {
  it("points a file share at the new key after a single rename", async () => {
    const s3 = new FakeS3();
    s3.put("media", "docs/report.pdf");
    s3.put("media", "docs/other.pdf");
    const t = await setup(s3);
    await t.share("file", "media", "docs/report.pdf");
    await t.share("unrelated", "media", "docs/other.pdf");

    const res = await t.h.jsonRequest("/api/objects/rename", "POST", t.h.adminCookie, {
      connectionId: t.connectionId,
      bucket: "media",
      sourceKey: "docs/report.pdf",
      destKey: "docs/report-final.pdf",
    });

    expect(res.status).toBe(200);
    expect(await t.targets()).toEqual({
      file: "media/docs/report-final.pdf",
      unrelated: "media/docs/other.pdf",
    });
    expect(await t.updatedShares("object.rename")).toBe(1);
  });

  it("re-roots folder shares and nested file shares after a folder move", async () => {
    const s3 = new FakeS3();
    s3.put("media", "photos/");
    s3.put("media", "photos/cover.png");
    s3.put("media", "photos/2026/beach.jpg");
    s3.put("media", "photos-old/keep.jpg");
    const t = await setup(s3);
    await t.share("folder", "media", "photos/");
    await t.share("nested-folder", "media", "photos/2026/");
    await t.share("nested-file", "media", "photos/2026/beach.jpg");
    await t.share("sibling", "media", "photos-old/");
    await t.share("root", "media", "");

    const done = await t.runJob("move", {
      connectionId: t.connectionId,
      sourceBucket: "media",
      destBucket: "archive",
      moves: [{ from: "photos/", to: "2026/photos/" }],
    });

    expect(done.status).toBe("succeeded");
    expect(await t.targets()).toEqual({
      folder: "archive/2026/photos/",
      "nested-folder": "archive/2026/photos/2026/",
      "nested-file": "archive/2026/photos/2026/beach.jpg",
      sibling: "media/photos-old/",
      root: "media/",
    });
    expect(await t.updatedShares("object.move")).toBe(3);
  });

  it("leaves a folder share in place when the destination folder already had files", async () => {
    const s3 = new FakeS3();
    s3.put("media", "a/one.txt");
    s3.put("media", "b/existing.txt");
    const t = await setup(s3);
    await t.share("folder", "media", "a/");
    await t.share("file", "media", "a/one.txt");

    await t.runJob("move", {
      connectionId: t.connectionId,
      sourceBucket: "media",
      destBucket: "media",
      moves: [{ from: "a/", to: "b/" }],
    });

    expect(await t.targets()).toEqual({ folder: "media/a/", file: "media/b/one.txt" });
  });

  it("updates file shares for every file a bulk rename renamed", async () => {
    const s3 = new FakeS3();
    s3.put("media", "pics/IMG_1.JPG");
    s3.put("media", "pics/IMG_2.JPG");
    s3.put("media", "pics/IMG_3.JPG");
    const t = await setup(s3);
    await t.share("one", "media", "pics/IMG_1.JPG");
    await t.share("two", "media", "pics/IMG_2.JPG");
    await t.share("untouched", "media", "pics/IMG_3.JPG");

    const done = await t.runJob("rename", {
      connectionId: t.connectionId,
      bucket: "media",
      items: [
        { sourceKey: "pics/IMG_1.JPG", destKey: "pics/img_1.jpg" },
        { sourceKey: "pics/IMG_2.JPG", destKey: "pics/img_2.jpg" },
      ],
    });

    expect(done.status).toBe("succeeded");
    expect(await t.targets()).toEqual({
      one: "media/pics/img_1.jpg",
      two: "media/pics/img_2.jpg",
      untouched: "media/pics/IMG_3.JPG",
    });
    expect(await t.updatedShares("object.rename")).toBe(2);
  });
});
