import { count, eq } from "drizzle-orm";
import { strongPasswordSchema } from "@kova/shared";
import type { KovaDb } from "../db/client";
import { session, user } from "../db/schema";
import type { KovaEnv } from "../env";
import type { KovaAuth } from "./index";

export async function getUserCount(db: KovaDb): Promise<number> {
  const rows = await db.select({ total: count() }).from(user);

  return rows[0]?.total ?? 0;
}

/**
 * Headless first-run Admin bootstrap.
 * When `users === 0` and both `KOVA_ADMIN_EMAIL` & `KOVA_ADMIN_PASSWORD` are set,
 * seeds the initial Admin account automatically (skipping `/setup`).
 */
export async function seedAdminFromEnvIfNeeded(
  db: KovaDb,
  auth: KovaAuth,
  env: KovaEnv,
): Promise<boolean> {
  if (!env.KOVA_ADMIN_EMAIL || !env.KOVA_ADMIN_PASSWORD) {
    return false;
  }

  const total = await getUserCount(db);

  if (total > 0) {
    return false;
  }

  const passwordCheck = strongPasswordSchema.safeParse(env.KOVA_ADMIN_PASSWORD);

  if (!passwordCheck.success) {
    throw new Error(
      `KOVA_ADMIN_PASSWORD does not satisfy password policy: ${passwordCheck.error.issues.map((i) => i.message).join("; ")}`,
    );
  }

  const created = await auth.api.signUpEmail({
    body: {
      name: env.KOVA_ADMIN_EMAIL.split("@")[0] || "Admin",
      email: env.KOVA_ADMIN_EMAIL,
      password: env.KOVA_ADMIN_PASSWORD,
    },
  });

  if (created?.user?.id) {
    await db
      .update(user)
      .set({ role: "admin", emailVerified: true, updatedAt: new Date() })
      .where(eq(user.id, created.user.id));

    // signUpEmail signs the account in; nobody receives that session, so drop it
    await db.delete(session).where(eq(session.userId, created.user.id));

    return true;
  }

  return false;
}
