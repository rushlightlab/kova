import { describe, expect, it } from "bun:test";
import { ADMIN_PASSWORD, createOpsHarness } from "./ops-harness";
import { makeS3Error, readJson } from "./test-helpers";

describe("audit coverage for auth events", () => {
  it("records password sign-in success, failure for a known email, and sign-out", async () => {
    const h = await createOpsHarness();

    const failed = await h.signIn("ada@example.com", "WrongPassword#1");
    expect(failed.status).toBe(401);

    const ok = await h.signIn("ada@example.com", ADMIN_PASSWORD);
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie")!;

    const signOut = await h.jsonRequest("/api/auth/sign-out", "POST", cookie, {});
    expect(signOut.status).toBe(200);

    const [failure] = await h.activity("auth.sign_in_failed");
    expect(failure?.status).toBe("failed");
    expect(failure?.actorId).toBe(h.adminId);
    expect(JSON.parse(failure!.metadata)).toMatchObject({ method: "password" });

    const [success] = await h.activity("auth.sign_in");
    expect(success?.actorId).toBe(h.adminId);

    expect(JSON.parse(success!.metadata)).toMatchObject({
      method: "password",
      user_agent: "phase8-test",
    });

    const [signedOut] = await h.activity("auth.sign_out");
    expect(signedOut?.actorId).toBe(h.adminId);
  });

  it("records failed sign-ins for unknown emails without inventing an actor id", async () => {
    const h = await createOpsHarness();

    await h.signIn("ghost@example.com", "Whatever#2026!");

    const [failure] = await h.activity("auth.sign_in_failed");
    expect(failure?.actorId).toBeNull();
    expect(failure?.actorName).toBe("ghost@example.com");
  });

  it("records password changes and own-session revocation", async () => {
    const h = await createOpsHarness();

    const changed = await h.jsonRequest("/api/auth/change-password", "POST", h.adminCookie, {
      currentPassword: ADMIN_PASSWORD,
      newPassword: "KovaAdmin#2027!",
      revokeOtherSessions: false,
    });

    expect(changed.status).toBe(200);

    const [event] = await h.activity("auth.password_change");
    expect(event?.status).toBe("ok");
    expect(JSON.parse(event!.metadata)).toMatchObject({ revoked_other_sessions: false });

    const second = await h.signIn("ada@example.com", "KovaAdmin#2027!");
    const secondCookie = second.headers.get("set-cookie")!;

    const sessionsRes = await h.app.request("/api/auth/sessions", {
      headers: { cookie: secondCookie },
    });

    const { sessions } = await readJson<{ sessions: Array<{ id: string; isCurrent: boolean }> }>(
      sessionsRes,
    );

    const other = sessions.find((s) => !s.isCurrent)!;

    await h.jsonRequest(`/api/auth/sessions/${other.id}`, "DELETE", secondCookie);

    const [revoked] = await h.activity("auth.session_revoke");
    expect(JSON.parse(revoked!.metadata)).toMatchObject({ session_id: other.id });
  });
});

describe("audit coverage for connection and bucket events", () => {
  it("records connection create, update, delete and failed tests without secrets", async () => {
    const h = await createOpsHarness({
      s3Handler: async (name) => {
        if (name === "ListBucketsCommand") {
          throw makeS3Error("Signature mismatch", "SignatureDoesNotMatch", 403);
        }

        return {};
      },
    });

    const connectionId = await h.createConnection();

    await h.jsonRequest(`/api/connections/${connectionId}`, "PATCH", h.adminCookie, {
      proxyMode: true,
      secretAccessKey: "ROTATED-SECRET",
    });

    const testRes = await h.jsonRequest(
      `/api/connections/${connectionId}/test`,
      "POST",
      h.adminCookie,
    );

    expect(testRes.status).toBe(200);

    await h.jsonRequest(`/api/connections/${connectionId}`, "DELETE", h.adminCookie);

    const serialized = JSON.stringify(await h.activity());

    expect(serialized).not.toContain("SECRET-TEST-5678");
    expect(serialized).not.toContain("ROTATED-SECRET");

    const [created] = await h.activity("connection.create");
    expect(created?.connectionName).toBe("prod-r2");

    const [updated] = await h.activity("connection.update");

    expect(JSON.parse(updated!.metadata)).toMatchObject({
      changed: ["proxyMode"],
      keys_rotated: true,
      proxy_mode: true,
    });

    const [failedTest] = await h.activity("connection.test_failed");
    expect(failedTest?.status).toBe("failed");

    const [deleted] = await h.activity("connection.delete");
    expect(deleted?.connectionId).toBe(connectionId);
  });

  it("records bucket create, CORS update, delete and multipart cleanup", async () => {
    const h = await createOpsHarness({
      s3Handler: async (name) => {
        if (name === "ListMultipartUploadsCommand") {
          return {
            Uploads: [
              { Key: "big.iso", UploadId: "u1", Initiated: new Date(Date.now() - 48 * 3600_000) },
            ],
            IsTruncated: false,
          };
        }

        return {};
      },
    });

    const connectionId = await h.createConnection();

    const created = await h.jsonRequest("/api/buckets", "POST", h.adminCookie, {
      connectionId,
      bucket: "media-assets",
      configureCors: true,
    });

    expect(created.status).toBe(201);

    await h.jsonRequest(`/api/buckets/${connectionId}/media-assets/cors`, "PUT", h.adminCookie, {
      origins: ["https://kova.example.com"],
    });

    await h.jsonRequest(
      `/api/buckets/${connectionId}/media-assets/cleanup-multipart`,
      "POST",
      h.adminCookie,
      {},
    );

    await h.jsonRequest(`/api/buckets/${connectionId}/media-assets`, "DELETE", h.adminCookie);

    expect((await h.activity("bucket.create"))[0]?.bucket).toBe("media-assets");

    expect(JSON.parse((await h.activity("bucket.cors_update"))[0]!.metadata)).toMatchObject({
      origins: ["https://kova.example.com"],
    });

    expect(JSON.parse((await h.activity("multipart.cleanup"))[0]!.metadata)).toMatchObject({
      aborted: 1,
      failed: 0,
    });

    expect(await h.activity("bucket.delete")).toHaveLength(1);
  });
});
