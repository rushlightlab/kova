import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { createAuth } from "../src/auth/index";
import { seedAdminFromEnvIfNeeded } from "../src/auth/bootstrap";
import { runAutoMigrations } from "../src/db/migrate";
import { session, user } from "../src/db/schema";
import { ADMIN_PASSWORD, createOpsHarness, makeTestEnv, openDatabase } from "./ops-harness";
import { readJson } from "./test-helpers";

describe("accounts created for someone else", () => {
  it("leave no session behind when an Admin creates a user", async () => {
    const h = await createOpsHarness();

    const res = await h.jsonRequest("/api/users", "POST", h.adminCookie, {
      name: "Nia",
      email: "nia@example.com",
      role: "member",
      password: "NiaPass#2026!",
      mustChangePassword: true,
      scopes: [],
    });

    expect(res.status).toBe(201);

    const { user: created } = await readJson<{ user: { id: string } }>(res);

    const sessions = await h.dbHandle.db
      .select()
      .from(session)
      .where(eq(session.userId, created.id));

    expect(sessions).toHaveLength(0);
    expect((await h.signIn("nia@example.com", "NiaPass#2026!")).status).toBe(200);
  });

  it("leave no session behind when the first Admin is seeded from the environment", async () => {
    const env = makeTestEnv({
      KOVA_ADMIN_EMAIL: "root@example.com",
      KOVA_ADMIN_PASSWORD: ADMIN_PASSWORD,
    });

    const dbHandle = openDatabase(env);

    await runAutoMigrations(dbHandle);

    expect(await seedAdminFromEnvIfNeeded(dbHandle.db, createAuth(dbHandle.db, env), env)).toBe(
      true,
    );

    const [admin] = await dbHandle.db.select().from(user).where(eq(user.email, "root@example.com"));
    const sessions = await dbHandle.db.select().from(session).where(eq(session.userId, admin!.id));

    expect(sessions).toHaveLength(0);
  });
});
