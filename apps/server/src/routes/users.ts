import { and, eq, ne, or } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulidx";
import { z } from "zod";
import {
  accountRoleSchema,
  createUserSchema,
  detectPermissionPreset,
  scopeRuleInputSchema,
  strongPasswordSchema,
  type ScopePermission,
} from "@kova/shared";
import { recordActivity } from "../audit/writer";
import type { KovaAuth } from "../auth/index";
import {
  assertNotLastAdmin,
  LastAdminConflictError,
  moreThanOneAdminSql,
} from "../auth/last-admin";
import { requireAdmin, type AppVariables } from "../auth/middleware";
import type { DatabaseHandle, DatabaseTransactionHandlers, KovaDb } from "../db/client";
import {
  compareNullableNumbers,
  compareNullableStrings,
  paginateRows,
  parseCsvFilter,
  parseTableQuery,
} from "../http/table-query";
import {
  account as accountTable,
  connectionPermissions,
  passkey as passkeyTable,
  session as sessionTable,
  shareLinks,
  user as userTable,
} from "../db/schema";

const updateUserSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  role: accountRoleSchema.optional(),
  scopes: z.array(scopeRuleInputSchema).optional(),
});

const resetPasswordSchema = z.object({
  password: strongPasswordSchema,
  mustChangePassword: z.boolean().default(true),
  revokeSessions: z.boolean().default(true),
});

export function createUsersRoutes(db: KovaDb, auth: KovaAuth, dbHandle: DatabaseHandle) {
  const app = new Hono<{ Variables: AppVariables }>();

  // Atomic multi-statement writes (sync bun:sqlite or async libSQL transaction)
  const runUserTransaction = (handlers: DatabaseTransactionHandlers) =>
    dbHandle.runInTransaction(handlers);

  // List all users with their per-scope access rules (Admin only)
  app.get("/", requireAdmin(), async (c) => {
    const tq = parseTableQuery((k) => c.req.query(k), 50);
    const roleFilter = parseCsvFilter(c.req.query("role"));
    const statusFilter = parseCsvFilter(c.req.query("status"));

    const users = await db.select().from(userTable);
    const allPerms = await db.select().from(connectionPermissions);

    const permsByUser = new Map<
      string,
      Array<{
        id: string;
        connectionId: string;
        bucket: string | null;
        prefix: string | null;
        permissions: ScopePermission[];
        preset: string;
      }>
    >();

    for (const p of allPerms) {
      // SAFETY: connection_permissions.permissions is written as validated ScopePermission[] JSON.
      const perms = JSON.parse(p.permissions) as ScopePermission[];
      const list = permsByUser.get(p.userId) ?? [];
      list.push({
        id: p.id,
        connectionId: p.connectionId,
        bucket: p.bucket,
        prefix: p.prefix,
        permissions: perms,
        preset: detectPermissionPreset(perms),
      });
      permsByUser.set(p.userId, list);
    }

    const adminCount = users.filter((u) => u.role === "admin").length;
    const totalUsers = users.length;

    const filtered = [];

    for (const u of users) {
      if (roleFilter.size > 0 && !roleFilter.has(u.role.toLowerCase())) {
        continue;
      }

      if (statusFilter.size > 0) {
        const status = u.disabled ? "disabled" : u.mustChangePassword ? "reset_required" : "active";

        if (!statusFilter.has(status)) continue;
      }

      if (tq.q) {
        const haystack = `${u.name} ${u.email} ${u.role}`.toLowerCase();

        if (!haystack.includes(tq.q)) continue;
      }

      filtered.push({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        mustChangePassword: u.mustChangePassword,
        disabled: u.disabled,
        createdAt: u.createdAt,
        scopes: permsByUser.get(u.id) ?? [],
      });
    }

    const dir = tq.sortDir === "asc" ? 1 : -1;
    filtered.sort((a, b) => {
      if (tq.sortBy === "email") return compareNullableStrings(a.email, b.email) * dir;

      if (tq.sortBy === "role") return compareNullableStrings(a.role, b.role) * dir;

      if (tq.sortBy === "createdAt") {
        const ta = new Date(a.createdAt).getTime();
        const tb = new Date(b.createdAt).getTime();

        return compareNullableNumbers(ta, tb) * dir;
      }

      return compareNullableStrings(a.name, b.name) * (tq.sortBy === "name" ? dir : 1);
    });

    const { items, pagination } = paginateRows(
      filtered,
      tq.page,
      tq.hasPaginationParams ? tq.pageSize : Math.max(filtered.length, 50),
    );

    return c.json({
      adminCount,
      totalUsers,
      users: items,
      pagination,
    });
  });

  // Create user + optional scope rules (Admin only)
  app.post("/", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = createUserSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid user payload",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const data = parsed.data;
    let createdUserId: string | null = null;

    try {
      const created = await auth.api.signUpEmail({
        body: {
          name: data.name,
          email: data.email,
          password: data.password,
        },
      });

      createdUserId = created?.user?.id ?? null;
    } catch (err) {
      return c.json(
        {
          error: err instanceof Error ? err.message : "Failed to create user account",
          code: "USER_CREATE_FAILED",
        },
        400,
      );
    }

    if (!createdUserId) {
      return c.json({ error: "User creation returned no ID" }, 500);
    }

    // signUpEmail signs the new account in; that session was never handed to anyone
    await db.delete(sessionTable).where(eq(sessionTable.userId, createdUserId));

    await db
      .update(userTable)
      .set({
        role: data.role,
        mustChangePassword: data.mustChangePassword,
        emailVerified: true,
        updatedAt: new Date(),
      })
      .where(eq(userTable.id, createdUserId));

    const now = Date.now();

    if (data.role === "member" && data.scopes.length > 0) {
      await db.insert(connectionPermissions).values(
        data.scopes.map((s) => ({
          id: ulid(),
          connectionId: s.connectionId,
          userId: createdUserId!,
          bucket: s.bucket ?? null,
          prefix: s.prefix ?? null,
          permissions: JSON.stringify(s.permissions),
          createdAt: now,
          updatedAt: now,
        })),
      );
    }

    await recordActivity(db, {
      category: "user",
      action: "user.create",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      metadata: {
        target_user_id: createdUserId,
        target_email: data.email,
        role: data.role,
        must_change_password: data.mustChangePassword,
        scopes_count: data.scopes.length,
      },
    });

    return c.json(
      {
        user: {
          id: createdUserId,
          name: data.name,
          email: data.email,
          role: data.role,
          mustChangePassword: data.mustChangePassword,
        },
      },
      201,
    );
  });

  // Update user details, role (Last-Admin guarded), and scope rules (Admin only)
  app.patch("/:id", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const targetId = c.req.param("id");
    const [existing] = await db.select().from(userTable).where(eq(userTable.id, targetId)).limit(1);

    if (!existing) {
      return c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateUserSchema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: "Invalid update payload", code: "VALIDATION_ERROR" }, 400);
    }

    const data = parsed.data;

    if (data.role && data.role !== "admin" && existing.role === "admin") {
      try {
        await assertNotLastAdmin(db, targetId);
      } catch (err) {
        if (err instanceof LastAdminConflictError) {
          return c.json({ error: err.message, code: err.code }, 409);
        }

        throw err;
      }
    }

    const updates: Partial<typeof userTable.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (data.name !== undefined) updates.name = data.name;

    if (data.role !== undefined) updates.role = data.role;

    // Demotion is guarded in the UPDATE itself so two concurrent demotions cannot both succeed
    const isDemotion =
      data.role !== undefined && data.role !== "admin" && existing.role === "admin";

    const userWhere = isDemotion
      ? and(eq(userTable.id, targetId), moreThanOneAdminSql())
      : eq(userTable.id, targetId);

    const now = Date.now();

    const scopeRows = (data.scopes ?? []).map((s) => ({
      id: ulid(),
      connectionId: s.connectionId,
      userId: targetId,
      bucket: s.bucket ?? null,
      prefix: s.prefix ?? null,
      permissions: JSON.stringify(s.permissions),
      createdAt: now,
      updatedAt: now,
    }));

    const replaceScopes = data.scopes !== undefined;
    let applied = false;

    // User update + scope replacement commit together: a failure can never leave the user
    // with their old rules deleted and the new ones missing
    await runUserTransaction({
      bunSqlite: (tx) => {
        applied = tx.update(userTable).set(updates).where(userWhere).returning().all().length > 0;

        if (!applied || !replaceScopes) return;

        tx.delete(connectionPermissions).where(eq(connectionPermissions.userId, targetId)).run();

        if (scopeRows.length > 0) tx.insert(connectionPermissions).values(scopeRows).run();
      },
      libsql: async (tx) => {
        applied = (await tx.update(userTable).set(updates).where(userWhere).returning()).length > 0;

        if (!applied || !replaceScopes) return;

        await tx.delete(connectionPermissions).where(eq(connectionPermissions.userId, targetId));

        if (scopeRows.length > 0) await tx.insert(connectionPermissions).values(scopeRows);
      },
    });

    if (!applied) {
      const conflict = new LastAdminConflictError();

      return isDemotion
        ? c.json({ error: conflict.message, code: conflict.code }, 409)
        : c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    await recordActivity(db, {
      category: "user",
      action: "user.update_role",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      metadata: {
        target_user_id: targetId,
        target_email: existing.email,
        old_role: existing.role,
        new_role: data.role ?? existing.role,
        scopes_updated: data.scopes !== undefined,
      },
    });

    return c.json({ ok: true });
  });

  // Admin recovery password reset (sets mustChangePassword & revokes sessions)
  app.post("/:id/reset-password", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const targetId = c.req.param("id");
    const [existing] = await db.select().from(userTable).where(eq(userTable.id, targetId)).limit(1);

    if (!existing) {
      return c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = resetPasswordSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: "Password does not satisfy security policy",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const ctx = await auth.$context;
    const hashed = await ctx.password.hash(parsed.data.password);

    await db
      .update(accountTable)
      .set({ password: hashed, updatedAt: new Date() })
      .where(and(eq(accountTable.userId, targetId), eq(accountTable.providerId, "credential")));

    await db
      .update(userTable)
      .set({
        mustChangePassword: parsed.data.mustChangePassword,
        updatedAt: new Date(),
      })
      .where(eq(userTable.id, targetId));

    // Always revoke enrolled passkeys on admin recovery reset
    await db.delete(passkeyTable).where(eq(passkeyTable.userId, targetId));

    if (parsed.data.revokeSessions) {
      await db.delete(sessionTable).where(eq(sessionTable.userId, targetId));
    }

    await recordActivity(db, {
      category: "user",
      action: "user.reset_password",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      metadata: {
        target_user_id: targetId,
        target_email: existing.email,
        must_change_password: parsed.data.mustChangePassword,
        revoked_passkeys: true,
      },
    });

    return c.json({ ok: true });
  });

  // Revoke all passkeys for a user account (Admin recovery helper)
  app.delete("/:id/passkeys", requireAdmin(), async (c) => {
    const targetId = c.req.param("id");
    const [existing] = await db.select().from(userTable).where(eq(userTable.id, targetId)).limit(1);

    if (!existing) {
      return c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    await db.delete(passkeyTable).where(eq(passkeyTable.userId, targetId));

    return c.json({ ok: true });
  });

  // Delete user (Last-Admin guarded; optionally revokes user's active shares)
  app.delete("/:id", requireAdmin(), async (c) => {
    const actor = c.get("user")!;
    const targetId = c.req.param("id");
    const revokeShares = c.req.query("revokeShares") !== "0";

    const [existing] = await db.select().from(userTable).where(eq(userTable.id, targetId)).limit(1);

    if (!existing) {
      return c.json({ error: "User not found", code: "NOT_FOUND" }, 404);
    }

    try {
      await assertNotLastAdmin(db, targetId);
    } catch (err) {
      if (err instanceof LastAdminConflictError) {
        return c.json({ error: err.message, code: err.code }, 409);
      }

      throw err;
    }

    // Kept links are handed to the deleting Admin so they keep an accountable, re-checkable
    // owner; links whose owner is gone (created_by NULL) are treated as revoked. The guarded
    // DELETE re-checks the Admin count atomically and rolls the share changes back on conflict.
    const lastAdminSafe = or(ne(userTable.role, "admin"), moreThanOneAdminSql());
    const deleteWhere = and(eq(userTable.id, targetId), lastAdminSafe);

    try {
      await runUserTransaction({
        bunSqlite: (tx) => {
          if (revokeShares) {
            tx.delete(shareLinks).where(eq(shareLinks.createdBy, targetId)).run();
          } else {
            tx.update(shareLinks)
              .set({ createdBy: actor.id })
              .where(eq(shareLinks.createdBy, targetId))
              .run();
          }

          if (tx.delete(userTable).where(deleteWhere).returning().all().length === 0) {
            throw new LastAdminConflictError();
          }
        },
        libsql: async (tx) => {
          if (revokeShares) {
            await tx.delete(shareLinks).where(eq(shareLinks.createdBy, targetId));
          } else {
            await tx
              .update(shareLinks)
              .set({ createdBy: actor.id })
              .where(eq(shareLinks.createdBy, targetId));
          }

          if ((await tx.delete(userTable).where(deleteWhere).returning()).length === 0) {
            throw new LastAdminConflictError();
          }
        },
      });
    } catch (err) {
      if (err instanceof LastAdminConflictError) {
        return c.json({ error: err.message, code: err.code }, 409);
      }

      throw err;
    }

    await recordActivity(db, {
      category: "user",
      action: "user.delete",
      actorType: "user",
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      ipAddress: c.get("clientIp"),
      metadata: {
        target_user_id: targetId,
        target_email: existing.email,
        revoked_shares: revokeShares,
        shares_reassigned_to: revokeShares ? null : actor.id,
      },
    });

    return c.json({ ok: true });
  });

  return app;
}
