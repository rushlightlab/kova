import { describe, expect, it } from "bun:test";
import { assertNotLastAdmin, countAdmins, LastAdminConflictError } from "../src/auth/last-admin";
import { createOpsHarness, MEMBER_PASSWORD } from "./ops-harness";
import { readJson } from "./test-helpers";

interface SessionRow {
  id: string;
  isCurrent: boolean;
  userAgent: string | null;
}

describe("disable and enable users", () => {
  it("revokes sessions, blocks sign-in until re-enabled and records both changes", async () => {
    const h = await createOpsHarness();
    const member = await h.createMember("dee@example.com", []);

    const disable = await h.jsonRequest(`/api/users/${member.id}/disable`, "POST", h.adminCookie);
    expect(disable.status).toBe(200);
    expect((await readJson<{ revokedSessions: number }>(disable)).revokedSessions).toBeGreaterThan(
      0,
    );

    const me = await h.app.request("/api/auth/me", { headers: { cookie: member.cookie } });
    expect(me.status).toBe(401);

    const blocked = await h.signIn("dee@example.com", MEMBER_PASSWORD);
    expect(blocked.status).toBe(403);
    expect(blocked.headers.get("set-cookie") ?? "").not.toContain("session_token=");

    const list = await h.app.request("/api/users?status=disabled", {
      headers: { cookie: h.adminCookie },
    });

    const listed = await readJson<{ users: Array<{ id: string; disabled: boolean }> }>(list);
    expect(listed.users).toEqual([expect.objectContaining({ id: member.id, disabled: true })]);

    const [failure] = await h.activity("auth.sign_in_failed");
    expect(JSON.parse(failure!.metadata)).toMatchObject({ reason: "account_disabled" });

    await h.jsonRequest(`/api/users/${member.id}/enable`, "POST", h.adminCookie);
    expect((await h.signIn("dee@example.com", MEMBER_PASSWORD)).status).toBe(200);

    expect(await h.activity("user.disable")).toHaveLength(1);
    expect(await h.activity("user.enable")).toHaveLength(1);
  });

  it("refuses to disable your own account but allows disabling another Admin", async () => {
    const h = await createOpsHarness();

    const self = await h.jsonRequest(`/api/users/${h.adminId}/disable`, "POST", h.adminCookie);
    expect(self.status).toBe(409);
    expect((await readJson<{ code: string }>(self)).code).toBe("CANNOT_DISABLE_SELF");

    const member = await h.createMember("ann@example.com", []);
    await h.jsonRequest(`/api/users/${member.id}`, "PATCH", h.adminCookie, { role: "admin" });

    const disableOther = await h.jsonRequest(
      `/api/users/${member.id}/disable`,
      "POST",
      h.adminCookie,
    );

    expect(disableOther.status).toBe(200);
  });
});

describe("per-user session management", () => {
  it("lets Admins list and revoke another user's sessions (Admin only)", async () => {
    const h = await createOpsHarness();
    const member = await h.createMember("sam@example.com", []);
    const second = await h.signIn("sam@example.com", MEMBER_PASSWORD);
    const secondCookie = second.headers.get("set-cookie")!;

    const listRes = await h.app.request(`/api/users/${member.id}/sessions`, {
      headers: { cookie: h.adminCookie },
    });

    const { sessions } = await readJson<{ sessions: SessionRow[] }>(listRes);
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(sessions[0]?.userAgent).toBe("phase8-test");
    expect(sessions.every((s) => !s.isCurrent)).toBe(true);

    const memberAttempt = await h.app.request(`/api/users/${member.id}/sessions`, {
      headers: { cookie: member.cookie },
    });

    expect(memberAttempt.status).toBe(403);

    const revokeOne = await h.jsonRequest(
      `/api/users/${member.id}/sessions/${sessions[0]!.id}`,
      "DELETE",
      h.adminCookie,
    );

    expect(await readJson<{ revoked: number }>(revokeOne)).toMatchObject({ revoked: 1 });

    const revokeAll = await h.jsonRequest(
      `/api/users/${member.id}/sessions/all`,
      "DELETE",
      h.adminCookie,
    );

    expect(await readJson<{ revoked: number }>(revokeAll)).toMatchObject({
      revoked: sessions.length - 1,
    });

    for (const cookie of [member.cookie, secondCookie]) {
      expect((await h.app.request("/api/auth/me", { headers: { cookie } })).status).toBe(401);
    }

    const revokeEvents = await h.activity("auth.session_revoke");
    expect(revokeEvents).toHaveLength(2);
    expect(JSON.parse(revokeEvents[0]!.metadata)).toMatchObject({ target_user_id: member.id });
  });
});

describe("last-admin protection with disabled admins", () => {
  it("counts only active admins and never treats a disabled admin as the last one", async () => {
    const h = await createOpsHarness();
    const second = await h.createMember("second-admin@example.com", []);

    await h.jsonRequest(`/api/users/${second.id}`, "PATCH", h.adminCookie, { role: "admin" });
    expect(await countAdmins(h.dbHandle.db)).toBe(2);

    await h.jsonRequest(`/api/users/${second.id}/disable`, "POST", h.adminCookie);
    expect(await countAdmins(h.dbHandle.db)).toBe(1);

    // The only active admin is protected even though a disabled admin still exists.
    await expect(assertNotLastAdmin(h.dbHandle.db, h.adminId)).rejects.toBeInstanceOf(
      LastAdminConflictError,
    );

    // Removing or demoting the disabled admin never strands the instance.
    await expect(assertNotLastAdmin(h.dbHandle.db, second.id)).resolves.toBeUndefined();
  });
});
