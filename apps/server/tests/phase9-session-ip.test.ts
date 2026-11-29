import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { session } from "../src/db/schema";
import { ADMIN_PASSWORD, createOpsHarness } from "./ops-harness";
import { readJson } from "./test-helpers";

interface SessionRow {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  isCurrent: boolean;
}

type Harness = Awaited<ReturnType<typeof createOpsHarness>>;

function signInFrom(h: Harness, remoteAddress: string, extraHeaders: Record<string, string> = {}) {
  return h.app.request(
    "/api/auth/sign-in/email",
    {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "ip-test", ...extraHeaders },
      body: JSON.stringify({ email: "ada@example.com", password: ADMIN_PASSWORD }),
    },
    { remoteAddress },
  );
}

async function storedIps(h: Harness): Promise<string[]> {
  const rows = await h.dbHandle.db
    .select({ ip: session.ipAddress })
    .from(session)
    .where(eq(session.userId, h.adminId));

  return rows.map((row) => row.ip ?? "");
}

describe("session IP addresses", () => {
  it("stores the full resolved IPv6 address instead of Better Auth's /64 mask", async () => {
    const h = await createOpsHarness();

    expect((await signInFrom(h, "2001:db8:1:2::42")).status).toBe(200);
    expect((await signInFrom(h, "::1")).status).toBe(200);

    const ips = await storedIps(h);

    expect(ips).toContain("2001:db8:1:2::42");
    expect(ips).toContain("::1");
    expect(ips).not.toContain("0000:0000:0000:0000:0000:0000:0000:0000");
  });

  it("stores IPv4-mapped peers as plain IPv4", async () => {
    const h = await createOpsHarness();

    expect((await signInFrom(h, "::ffff:203.0.113.9")).status).toBe(200);

    expect(await storedIps(h)).toContain("203.0.113.9");
  });

  it("ignores a client-sent internal IP header on sign-in and password change", async () => {
    const h = await createOpsHarness();
    const spoof = { "x-kova-client-ip": "6.6.6.6" };

    const login = await signInFrom(h, "198.51.100.7", spoof);
    const cookie = login.headers.get("set-cookie")!;

    const changed = await h.app.request(
      "/api/auth/change-password",
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie, ...spoof },
        body: JSON.stringify({
          currentPassword: ADMIN_PASSWORD,
          newPassword: "KovaAdmin#2027!",
          revokeOtherSessions: true,
        }),
      },
      { remoteAddress: "198.51.100.8" },
    );

    expect(changed.status).toBe(200);

    const ips = await storedIps(h);

    expect(ips).not.toContain("6.6.6.6");
    expect(ips).toContain("198.51.100.8");
  });
});

describe("GET /api/auth/sessions", () => {
  it("marks only the session making the request as current", async () => {
    const h = await createOpsHarness();

    await signInFrom(h, "198.51.100.1");
    await signInFrom(h, "198.51.100.2");

    const mine = await signInFrom(h, "198.51.100.3");
    const cookie = mine.headers.get("set-cookie")!;

    const res = await h.app.request("/api/auth/sessions", { headers: { cookie } });
    const { sessions } = await readJson<{ sessions: SessionRow[] }>(res);

    expect(sessions.length).toBeGreaterThanOrEqual(4);
    expect(sessions.filter((row) => row.isCurrent).map((row) => row.ipAddress)).toEqual([
      "198.51.100.3",
    ]);
  });
});

describe("POST /api/auth/sessions/revoke-others", () => {
  it("signs out every other session of the user and keeps the current one", async () => {
    const h = await createOpsHarness();

    await signInFrom(h, "198.51.100.1");
    await signInFrom(h, "198.51.100.2");

    const mine = await signInFrom(h, "198.51.100.3");
    const cookie = mine.headers.get("set-cookie")!;

    const res = await h.jsonRequest("/api/auth/sessions/revoke-others", "POST", cookie, {});

    expect(res.status).toBe(200);
    expect((await readJson<{ revoked: number }>(res)).revoked).toBeGreaterThanOrEqual(3);
    expect(await storedIps(h)).toEqual(["198.51.100.3"]);
    expect((await h.activity("auth.session_revoke"))[0]?.actorId).toBe(h.adminId);

    const still = await h.app.request("/api/auth/sessions", { headers: { cookie } });

    expect(still.status).toBe(200);
  });

  it("leaves other users' sessions alone", async () => {
    const h = await createOpsHarness();
    const member = await h.createMember("mo@example.com", []);

    await h.jsonRequest("/api/auth/sessions/revoke-others", "POST", h.adminCookie, {});

    const memberSessions = await h.app.request("/api/auth/sessions", {
      headers: { cookie: member.cookie },
    });

    expect(memberSessions.status).toBe(200);
  });
});
