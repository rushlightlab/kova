import { describe, expect, it } from "bun:test";
import { invalidateAuditPolicyCache } from "../src/audit/policy";
import {
  ActivityWebhookDispatcher,
  type ActivityWebhookEvent,
  type ActivityWebhookOptions,
} from "../src/audit/webhook";
import { recordActivity, setActivityListener } from "../src/audit/writer";
import type { DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { appSettings } from "../src/db/schema";
import { createOpsHarness, openDatabase } from "./ops-harness";
import { readJson } from "./test-helpers";

interface CapturedPost {
  url: string;
  contentType: string | null;
  lines: ActivityWebhookEvent[];
}

function makeFakeFetch(statuses: number[]) {
  const posts: CapturedPost[] = [];
  let call = 0;

  const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    const headers = new Headers(init?.headers);

    const lines: ActivityWebhookEvent[] = [];

    for (const line of body.trim().split("\n")) {
      if (!line) continue;

      // SAFETY: the dispatcher writes one JSON-encoded ActivityWebhookEvent per NDJSON line.
      lines.push(JSON.parse(line) as ActivityWebhookEvent);
    }

    posts.push({ url: String(input), contentType: headers.get("content-type"), lines });

    const status = statuses[Math.min(call, statuses.length - 1)] ?? 200;
    call++;

    return new Response(null, { status });
  };

  // SAFETY: the fake implements the call signature the dispatcher uses (url + init).
  return { posts, fetchImpl: fakeFetch as typeof fetch };
}

async function setWebhookUrl(handle: DatabaseHandle, url: string | null): Promise<void> {
  await handle.db
    .insert(appSettings)
    .values({ key: "activity.webhook_url", valueJson: JSON.stringify(url), updatedAt: Date.now() })
    .onConflictDoUpdate({ target: appSettings.key, set: { valueJson: JSON.stringify(url) } });

  invalidateAuditPolicyCache(handle.db);
}

const allowAll = async () => ({ allowed: true });

async function makeDispatcher(statuses: number[], overrides: Partial<ActivityWebhookOptions> = {}) {
  const handle = openDatabase();
  await runAutoMigrations(handle);
  await setWebhookUrl(handle, "https://siem.example.com/kova");
  const fake = makeFakeFetch(statuses);

  const dispatcher = new ActivityWebhookDispatcher({
    db: handle.db,
    allowPrivateEndpoints: false,
    fetchImpl: fake.fetchImpl,
    validateUrl: allowAll,
    flushDelayMs: 60_000,
    baseBackoffMs: 60_000,
    ...overrides,
  });

  const record = (action: string) =>
    recordActivity(handle.db, {
      category: "object",
      action,
      actorType: "system",
      actorName: "Kova",
      metadata: { secret_access_key: "must-not-leak" },
    });

  return { handle, dispatcher, posts: fake.posts, record };
}

function sampleEvent(id: string): ActivityWebhookEvent {
  return {
    type: "kova.activity",
    id,
    createdAt: new Date(0).toISOString(),
    category: "object",
    action: "object.upload",
    status: "ok",
    actor: { type: "system", id: null, name: "Kova", email: null },
    connection: null,
    bucket: null,
    key: null,
    ipAddress: null,
    metadata: {},
  };
}

describe("activity webhook dispatcher", () => {
  it("batches queued events into one NDJSON POST and counts them as sent", async () => {
    const { dispatcher, posts } = await makeDispatcher([200]);

    dispatcher.enqueue(sampleEvent("a"));
    dispatcher.enqueue(sampleEvent("b"));
    dispatcher.enqueue(sampleEvent("c"));
    await dispatcher.flush();

    expect(posts).toHaveLength(1);
    expect(posts[0]?.contentType).toBe("application/x-ndjson");
    expect(posts[0]?.lines.map((event) => event.id)).toEqual(["a", "b", "c"]);
    expect(dispatcher.stats()).toMatchObject({ sent: 3, retried: 0, dropped: 0, queueDepth: 0 });
  });

  it("keeps a failed batch queued for retry and delivers it on the next attempt", async () => {
    const { dispatcher, posts } = await makeDispatcher([503, 200]);

    dispatcher.enqueue(sampleEvent("a"));
    await dispatcher.flush();

    expect(dispatcher.stats()).toMatchObject({ sent: 0, retried: 1, queueDepth: 1 });
    expect(dispatcher.stats().lastError?.status).toBe(503);

    await dispatcher.flush();

    expect(posts).toHaveLength(2);
    expect(dispatcher.stats()).toMatchObject({ sent: 1, retried: 1, queueDepth: 0 });
  });

  it("drops events after the last allowed attempt", async () => {
    const { dispatcher } = await makeDispatcher([500], { maxAttempts: 2 });

    dispatcher.enqueue(sampleEvent("a"));
    await dispatcher.flush();
    await dispatcher.flush();

    expect(dispatcher.stats()).toMatchObject({ sent: 0, dropped: 1, queueDepth: 0 });
  });

  it("bounds memory by dropping the oldest events beyond maxQueue", async () => {
    const { dispatcher, posts } = await makeDispatcher([200], { maxQueue: 2 });

    dispatcher.enqueue(sampleEvent("old"));
    dispatcher.enqueue(sampleEvent("mid"));
    dispatcher.enqueue(sampleEvent("new"));
    await dispatcher.flush();

    expect(posts[0]?.lines.map((event) => event.id)).toEqual(["mid", "new"]);
    expect(dispatcher.stats().dropped).toBe(1);
  });

  it("refuses private webhook targets through the SSRF validator without sending", async () => {
    const handle = openDatabase();
    await runAutoMigrations(handle);
    await setWebhookUrl(handle, "http://169.254.169.254/latest");
    const fake = makeFakeFetch([200]);

    const dispatcher = new ActivityWebhookDispatcher({
      db: handle.db,
      allowPrivateEndpoints: false,
      fetchImpl: fake.fetchImpl,
      flushDelayMs: 60_000,
    });

    dispatcher.enqueue(sampleEvent("a"));
    await dispatcher.flush();

    expect(fake.posts).toHaveLength(0);
    expect(dispatcher.stats().dropped).toBe(1);
    expect(dispatcher.stats().lastError?.message).toMatch(/blocked/i);
  });

  it("forwards rows written by recordActivity with metadata already redacted", async () => {
    const { handle, dispatcher, posts, record } = await makeDispatcher([200]);
    setActivityListener(handle.db, (row) => dispatcher.handleActivity(row));

    await record("object.delete");
    await Bun.sleep(5);
    await dispatcher.flush();

    expect(posts[0]?.lines[0]).toMatchObject({
      type: "kova.activity",
      action: "object.delete",
      metadata: { secret_access_key: "[redacted]" },
    });
  });
});

describe("activity webhook admin routes", () => {
  it("validates webhook URLs on save, reports stats and sends a test event (Admin only)", async () => {
    const handle = openDatabase();
    await runAutoMigrations(handle);
    const fake = makeFakeFetch([200]);

    const dispatcher = new ActivityWebhookDispatcher({
      db: handle.db,
      allowPrivateEndpoints: false,
      fetchImpl: fake.fetchImpl,
      validateUrl: allowAll,
      flushDelayMs: 60_000,
    });

    const h = await createOpsHarness({ app: { activityWebhook: dispatcher } });

    const blocked = await h.jsonRequest("/api/settings/activity", "PATCH", h.adminCookie, {
      retentionDays: 90,
      trackDirectDownloads: false,
      webhookUrl: "http://169.254.169.254/latest",
    });

    expect(blocked.status).toBe(400);
    expect((await readJson<{ code: string }>(blocked)).code).toBe("WEBHOOK_BLOCKED");

    const saved = await h.jsonRequest("/api/settings/activity", "PATCH", h.adminCookie, {
      retentionDays: 90,
      trackDirectDownloads: false,
      webhookUrl: "https://siem.example.com/kova",
    });

    expect(saved.status).toBe(200);

    const test = await h.jsonRequest(
      "/api/settings/activity/webhook/test",
      "POST",
      h.adminCookie,
      {},
    );

    expect(await readJson<{ ok: boolean; status: number }>(test)).toMatchObject({
      ok: true,
      status: 200,
    });

    expect(fake.posts[0]?.url).toBe("https://siem.example.com/kova");
    expect(fake.posts[0]?.lines[0]?.type).toBe("kova.test");

    const statsRes = await h.app.request("/api/settings/activity/webhook", {
      headers: { cookie: h.adminCookie },
    });

    expect(await readJson<{ configured: boolean }>(statsRes)).toMatchObject({ configured: true });

    const member = await h.createMember("mel@example.com", []);

    const memberStats = await h.app.request("/api/settings/activity/webhook", {
      headers: { cookie: member.cookie },
    });

    expect(memberStats.status).toBe(403);
  });
});
