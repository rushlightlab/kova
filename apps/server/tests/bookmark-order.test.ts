import { describe, expect, it } from "bun:test";
import { createOpsHarness } from "./ops-harness";
import { readJson } from "./test-helpers";

interface PinRow {
  id: string;
  label: string;
  position: number;
}

async function setup() {
  const h = await createOpsHarness();
  const connectionId = await h.createConnection("primary", "AKIA-PINS-0001");

  const pin = async (cookie: string, label: string) => {
    const res = await h.jsonRequest("/api/bookmarks", "POST", cookie, {
      connectionId,
      bucket: "kova",
      prefix: `examples/${label}/`,
      label,
    });

    return (await readJson<{ bookmark: PinRow }>(res)).bookmark;
  };

  const labels = async (cookie: string) => {
    const res = await h.jsonRequest("/api/bookmarks", "GET", cookie);

    return (await readJson<{ bookmarks: PinRow[] }>(res)).bookmarks.map((b) => b.label);
  };

  return { h, connectionId, pin, labels };
}

describe("pin order", () => {
  it("lists new pins in the order they were added", async () => {
    const { h, pin, labels } = await setup();

    await pin(h.adminCookie, "3d");
    await pin(h.adminCookie, "binary");
    await pin(h.adminCookie, "audio");

    expect(await labels(h.adminCookie)).toEqual(["3d", "binary", "audio"]);
  });

  it("saves the order sent to PUT /api/bookmarks/order", async () => {
    const { h, pin, labels } = await setup();
    const a = await pin(h.adminCookie, "3d");
    const b = await pin(h.adminCookie, "binary");
    const c = await pin(h.adminCookie, "audio");

    const res = await h.jsonRequest("/api/bookmarks/order", "PUT", h.adminCookie, {
      ids: [c.id, a.id, b.id],
    });

    expect(res.status).toBe(200);
    expect((await readJson<{ bookmarks: PinRow[] }>(res)).bookmarks.map((p) => p.label)).toEqual([
      "audio",
      "3d",
      "binary",
    ]);
    expect(await labels(h.adminCookie)).toEqual(["audio", "3d", "binary"]);

    // A pin added afterwards goes to the bottom.
    await pin(h.adminCookie, "docs");
    expect(await labels(h.adminCookie)).toEqual(["audio", "3d", "binary", "docs"]);
  });

  it("ignores pins that belong to someone else", async () => {
    const { h, connectionId, pin, labels } = await setup();
    const mine = await pin(h.adminCookie, "3d");

    const member = await h.createMember("member@example.com", [
      { connectionId, bucket: "kova", prefix: null, permissions: ["objects:read"] },
    ]);

    const theirs = await pin(member.cookie, "binary");

    const res = await h.jsonRequest("/api/bookmarks/order", "PUT", member.cookie, {
      ids: [mine.id, theirs.id],
    });

    expect(res.status).toBe(200);
    expect(await labels(member.cookie)).toEqual(["binary"]);
    expect(await labels(h.adminCookie)).toEqual(["3d"]);
  });

  it("rejects an empty order", async () => {
    const { h } = await setup();

    const res = await h.jsonRequest("/api/bookmarks/order", "PUT", h.adminCookie, { ids: [] });

    expect(res.status).toBe(400);
  });
});
