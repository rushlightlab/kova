import { describe, expect, it } from "bun:test";
import { createOpsHarness } from "./ops-harness";
import { makeS3Error, readJson } from "./test-helpers";

interface ConnectionListing {
  connections: Array<{
    id: string;
    publicBaseUrl: string | null;
    lastTestedAt: number | null;
    health: { ok: boolean; corsConfigured: boolean | null; errorCode: string | null } | null;
  }>;
}

describe("connection health and CORS checker data", () => {
  it("stores the last test outcome and returns the KOVA_BASE_URL CORS recommendation", async () => {
    const h = await createOpsHarness({
      s3Handler: async (name) => {
        if (name === "ListBucketsCommand") return { Buckets: [{ Name: "kova" }] };

        if (name === "GetBucketCorsCommand") {
          throw makeS3Error("No CORS", "NoSuchCORSConfiguration", 404);
        }

        return {};
      },
    });

    const connectionId = await h.createConnection();

    const before = await readJson<ConnectionListing>(
      await h.app.request("/api/connections", { headers: { cookie: h.adminCookie } }),
    );

    expect(before.connections[0]?.health).toBeNull();

    const testRes = await h.jsonRequest(
      `/api/connections/${connectionId}/test`,
      "POST",
      h.adminCookie,
    );

    const probe = await readJson<{
      ok: boolean;
      corsConfigured: boolean | null;
      corsOrigin: string;
      recommendedCors: Array<{ AllowedOrigins: string[]; AllowedMethods: string[] }>;
    }>(testRes);

    expect(probe).toMatchObject({
      ok: true,
      corsConfigured: false,
      corsOrigin: "https://kova.example.com",
    });
    expect(probe.recommendedCors[0]?.AllowedOrigins).toEqual(["https://kova.example.com"]);
    expect(probe.recommendedCors[0]?.AllowedMethods).toContain("PUT");

    const after = await readJson<ConnectionListing>(
      await h.app.request("/api/connections", { headers: { cookie: h.adminCookie } }),
    );

    expect(after.connections[0]?.lastTestedAt).toBeNumber();
    expect(after.connections[0]?.health).toMatchObject({
      ok: true,
      corsConfigured: false,
      errorCode: null,
    });
  });

  it("persists publicBaseUrl on create and partial update without resetting other fields", async () => {
    const h = await createOpsHarness();
    const connectionId = await h.createConnection();

    const patch = await h.jsonRequest(`/api/connections/${connectionId}`, "PATCH", h.adminCookie, {
      publicBaseUrl: "https://cdn.kova.dev",
    });

    const { connection } = await readJson<{
      connection: { publicBaseUrl: string | null; region: string; provider: string };
    }>(patch);

    expect(connection).toMatchObject({
      publicBaseUrl: "https://cdn.kova.dev",
      region: "auto",
      provider: "cloudflare-r2",
    });

    const invalid = await h.jsonRequest(
      `/api/connections/${connectionId}`,
      "PATCH",
      h.adminCookie,
      {
        publicBaseUrl: "not a url",
      },
    );

    expect(invalid.status).toBe(400);
  });
});
