import { describe, expect, it } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { ZipLinkStore } from "../src/routes/zip-links";
import { createOpsHarness, type S3Handler } from "./ops-harness";
import { readJson } from "./test-helpers";

const grant = {
  userId: "u1",
  sessionId: "s1",
  connectionId: "c1",
  bucket: "assets",
  keys: ["a.txt"],
  filename: "a.zip",
};

const holder = { userId: "u1", sessionId: "s1" };

const storage: S3Handler = async (name, input) => {
  if (name === "HeadObjectCommand") return { ContentLength: 5 };

  if (name === "GetObjectCommand") {
    const body = new TextEncoder().encode(`body:${String(input.Key)}`);

    return {
      ContentLength: body.byteLength,
      Body: {
        transformToWebStream: () =>
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(body);
              controller.close();
            },
          }),
      },
    };
  }

  return {};
};

describe("zip link store", () => {
  it("redeems a token once", () => {
    const store = new ZipLinkStore();
    const token = store.issue(grant)!;

    expect(store.redeem(token, holder)).toMatchObject({ keys: ["a.txt"] });
    expect(store.redeem(token, holder)).toBe("expired");
  });

  it("expires unredeemed tokens after the time to live", () => {
    let now = 1_000;
    const store = new ZipLinkStore({ ttlMs: 60_000, now: () => now });
    const token = store.issue(grant)!;

    now += 60_000;

    expect(store.redeem(token, holder)).toBe("expired");
    expect(store.size).toBe(0);
  });

  it("refuses other users and sessions without burning the token", () => {
    const store = new ZipLinkStore();
    const token = store.issue(grant)!;

    expect(store.redeem(token, { userId: "u2", sessionId: "s1" })).toBe("forbidden");
    expect(store.redeem(token, { userId: "u1", sessionId: "s2" })).toBe("forbidden");
    expect(store.redeem(token, holder)).toMatchObject({ bucket: "assets" });
  });

  it("caps outstanding links and frees expired ones", () => {
    let now = 0;
    const store = new ZipLinkStore({ maxEntries: 1, ttlMs: 10, now: () => now });

    expect(store.issue(grant)).not.toBeNull();
    expect(store.issue(grant)).toBeNull();

    now = 10;

    expect(store.issue(grant)).not.toBeNull();
  });
});

describe("POST /api/objects/zip-link", () => {
  it("returns a one-time GET link that streams the ZIP as an attachment", async () => {
    const h = await createOpsHarness({ s3Handler: storage });
    const connectionId = await h.createConnection();

    const res = await h.jsonRequest("/api/objects/zip-link", "POST", h.adminCookie, {
      connectionId,
      bucket: "assets",
      keys: ["docs/a.txt", "docs/b.txt", "docs/a.txt"],
      filename: "assets-selection.zip",
    });

    expect(res.status).toBe(200);

    const { url, expiresIn } = await readJson<{ url: string; expiresIn: number }>(res);

    expect(url).toMatch(/^\/api\/objects\/zip-link\/[\w-]{40,}$/);
    expect(expiresIn).toBe(60);

    const download = await h.app.request(url, { headers: { cookie: h.adminCookie } });

    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toBe(
      'attachment; filename="assets-selection.zip"',
    );

    const files = unzipSync(new Uint8Array(await download.arrayBuffer()));

    expect(Object.keys(files).sort()).toEqual(["docs/a.txt", "docs/b.txt"]);
    expect(strFromU8(files["docs/a.txt"]!)).toBe("body:docs/a.txt");

    const reused = await h.app.request(url, { headers: { cookie: h.adminCookie } });

    expect(reused.status).toBe(410);
  });

  it("checks read access when issuing and binds the link to the requesting session", async () => {
    const h = await createOpsHarness({ s3Handler: storage });
    const connectionId = await h.createConnection();

    const member = await h.createMember("mira@example.com", [
      { connectionId, bucket: "assets", prefix: "public/", permissions: ["objects:read"] },
    ]);

    const denied = await h.jsonRequest("/api/objects/zip-link", "POST", member.cookie, {
      connectionId,
      bucket: "assets",
      keys: ["public/a.txt", "private/b.txt"],
    });

    expect(denied.status).toBe(403);

    const issued = await h.jsonRequest("/api/objects/zip-link", "POST", member.cookie, {
      connectionId,
      bucket: "assets",
      keys: ["public/a.txt"],
    });

    const { url } = await readJson<{ url: string }>(issued);
    const stolen = await h.app.request(url, { headers: { cookie: h.adminCookie } });

    expect(stolen.status).toBe(403);

    const anonymous = await h.app.request(url);

    expect(anonymous.status).toBe(401);

    const own = await h.app.request(url, { headers: { cookie: member.cookie } });

    expect(own.status).toBe(200);
  });

  it("rejects selections over the configured ZIP size limit before issuing a link", async () => {
    const h = await createOpsHarness({
      env: { KOVA_ZIP_MAX_BYTES: String(512 * 1024 * 1024) },
      s3Handler: async (name) =>
        name === "HeadObjectCommand" ? { ContentLength: 400 * 1024 * 1024 } : {},
    });

    const connectionId = await h.createConnection();

    const res = await h.jsonRequest("/api/objects/zip-link", "POST", h.adminCookie, {
      connectionId,
      bucket: "assets",
      keys: ["a.bin", "b.bin"],
    });

    expect(res.status).toBe(413);
  });

  it("refuses form posts like the other JSON endpoints", async () => {
    const h = await createOpsHarness({ s3Handler: storage });

    const res = await h.app.request("/api/objects/zip-link", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: h.adminCookie },
      body: "connectionId=x&bucket=y&keys=z",
    });

    expect(res.status).toBe(415);
  });
});
