import { describe, expect, it } from "bun:test";
import { ListBucketsCommand, S3Client } from "@aws-sdk/client-s3";
import { createSecretCrypto } from "../src/crypto/aes";
import type { AccessLogEntry } from "../src/observability/http";
import { MetricsRegistry, metrics } from "../src/observability/metrics";
import { S3ClientPool } from "../src/storage/client-pool";
import { createOpsHarness, TEST_KEY } from "./ops-harness";
import { makeS3Error, readJson } from "./test-helpers";

const METRICS_TOKEN = "metrics-token-0123456789";

describe("/api/metrics", () => {
  it("requires an Admin session or the metrics bearer token", async () => {
    const h = await createOpsHarness({ env: { KOVA_METRICS_TOKEN: METRICS_TOKEN } });
    const member = await h.createMember("mae@example.com", []);

    expect((await h.app.request("/api/metrics")).status).toBe(401);

    const memberRes = await h.app.request("/api/metrics", { headers: { cookie: member.cookie } });
    expect(memberRes.status).toBe(403);

    const wrongToken = await h.app.request("/api/metrics", {
      headers: { authorization: "Bearer not-the-token-at-all" },
    });

    expect(wrongToken.status).toBe(401);

    const tokenRes = await h.app.request("/api/metrics", {
      headers: { authorization: `Bearer ${METRICS_TOKEN}` },
    });

    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get("content-type")).toContain("text/plain");

    const adminRes = await h.app.request("/api/metrics", { headers: { cookie: h.adminCookie } });
    expect(adminRes.status).toBe(200);
  });

  it("labels requests by route template and exposes job and webhook gauges", async () => {
    const h = await createOpsHarness();
    const connectionId = await h.createConnection();

    await h.jsonRequest(`/api/connections/${connectionId}`, "PATCH", h.adminCookie, {
      name: "renamed",
    });

    const res = await h.app.request("/api/metrics", { headers: { cookie: h.adminCookie } });
    const text = await res.text();

    expect(text).toContain(
      'kova_http_requests_total{method="PATCH",route="/api/connections/:id",status="200"}',
    );
    expect(text).not.toContain(connectionId);
    expect(text).toContain(
      'kova_http_request_duration_seconds_bucket{method="PATCH",route="/api/connections/:id",le="+Inf"}',
    );
    expect(text).toMatch(/^kova_jobs_active \d+$/m);
    expect(text).toMatch(/^kova_webhook_queue_depth \d+$/m);
  });

  it("counts failed S3 calls by command and error code", async () => {
    const crypto = createSecretCrypto(TEST_KEY);

    const pool = new S3ClientPool(crypto, (config) => {
      const client = new S3Client(config);

      client.middlewareStack.add(
        () => async () => {
          throw makeS3Error("Access Denied", "AccessDenied", 403);
        },
        { step: "finalizeRequest", name: "testFailingTransport" },
      );

      return client;
    });

    const client = pool.getClient({
      id: "conn-metrics",
      provider: "aws-s3",
      endpoint: null,
      region: "us-east-1",
      forcePathStyle: false,
      accessKeyEnc: crypto.encrypt("AKIA"),
      secretKeyEnc: crypto.encrypt("SECRET"),
      updatedAt: 1,
    });

    await expect(client.send(new ListBucketsCommand({}))).rejects.toThrow("Access Denied");
    expect(metrics.render()).toMatch(
      /kova_s3_errors_total\{command="ListBucketsCommand",code="AccessDenied"\} [1-9]/,
    );

    pool.destroyAll();
  });

  it("escapes label values in the Prometheus text output", () => {
    const registry = new MetricsRegistry();
    registry.observeRequest("GET", 'weird"route\\', 200, 12);

    expect(registry.render()).toContain('route="weird\\"route\\\\"');
  });
});

describe("structured access log", () => {
  it("writes one JSON line per request with route template, user id and request id", async () => {
    const entries: AccessLogEntry[] = [];

    const h = await createOpsHarness({
      env: { KOVA_ACCESS_LOG: "true" },
      app: { accessLogSink: (entry) => entries.push(entry) },
    });

    const res = await h.app.request("/api/jobs/does-not-exist", {
      headers: { cookie: h.adminCookie, "x-request-id": "req-abc.123" },
    });

    expect(res.status).toBe(404);
    expect(res.headers.get("x-request-id")).toBe("req-abc.123");

    expect(entries.at(-1)).toMatchObject({
      method: "GET",
      path: "/api/jobs/:id",
      status: 404,
      userId: h.adminId,
      requestId: "req-abc.123",
    });

    const spoofed = await h.app.request("/api/health", {
      headers: { "x-request-id": "bad id with spaces" },
    });

    expect(spoofed.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("can be turned off with KOVA_ACCESS_LOG=false", async () => {
    const entries: AccessLogEntry[] = [];

    const h = await createOpsHarness({
      env: { KOVA_ACCESS_LOG: "false" },
      app: { accessLogSink: (entry) => entries.push(entry) },
    });

    await h.app.request("/api/jobs", { headers: { cookie: h.adminCookie } });

    expect(entries).toHaveLength(0);
  });
});

describe("health while draining", () => {
  it("reports draining with 503 once shutdown starts", async () => {
    let draining = false;
    const h = await createOpsHarness({ app: { isDraining: () => draining } });

    expect((await h.app.request("/api/health")).status).toBe(200);

    draining = true;
    const res = await h.app.request("/api/health");

    expect(res.status).toBe(503);
    expect(await readJson<{ status: string }>(res)).toMatchObject({ status: "draining" });
  });
});
