import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulidx";
import { z } from "zod";
import { requireAuth, type AppVariables } from "../auth/middleware";
import type { KovaDb } from "../db/client";
import { bookmarks } from "../db/schema";

const createBookmarkSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  prefix: z.string().default(""),
  label: z
    .string()
    .trim()
    .min(1, "Label is required")
    .max(80, "Label must be 80 characters or fewer"),
});

const updateBookmarkSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, "Label is required")
    .max(80, "Label must be 80 characters or fewer"),
});

const reorderBookmarksSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(1000),
});

export function createBookmarksRoutes(db: KovaDb) {
  const app = new Hono<{ Variables: AppVariables }>();

  const listForUser = (userId: string) =>
    db
      .select()
      .from(bookmarks)
      .where(eq(bookmarks.userId, userId))
      .orderBy(asc(bookmarks.position), asc(bookmarks.id));

  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const rows = await listForUser(currentUser.id);

    return c.json({ bookmarks: rows });
  });

  /** Saves the sidebar order: `ids` lists the user's pins top to bottom. */
  app.put("/order", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = reorderBookmarksSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid pin order",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const ids = [...new Set(parsed.data.ids)];

    const owned = await db
      .select({ id: bookmarks.id })
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, currentUser.id), inArray(bookmarks.id, ids)));

    const ownedIds = new Set(owned.map((row) => row.id));
    const ordered = ids.filter((id) => ownedIds.has(id));

    if (ordered.length > 0) {
      // One statement, so the new order is saved all at once.
      const position = sql.join(
        [
          sql`CASE ${bookmarks.id}`,
          ...ordered.map((id, index) => sql`WHEN ${id} THEN ${index}`),
          sql`END`,
        ],
        sql` `,
      );

      await db
        .update(bookmarks)
        .set({ position })
        .where(and(eq(bookmarks.userId, currentUser.id), inArray(bookmarks.id, ordered)));
    }

    const rows = await listForUser(currentUser.id);

    return c.json({ bookmarks: rows });
  });

  app.post("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const body = await c.req.json().catch(() => null);
    const parsed = createBookmarkSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid bookmark",
          code: "VALIDATION_ERROR",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const [existing] = await db
      .select()
      .from(bookmarks)
      .where(
        and(
          eq(bookmarks.userId, currentUser.id),
          eq(bookmarks.connectionId, parsed.data.connectionId),
          eq(bookmarks.bucket, parsed.data.bucket),
          eq(bookmarks.prefix, parsed.data.prefix),
        ),
      )
      .limit(1);

    if (existing) {
      const [updated] = await db
        .update(bookmarks)
        .set({ label: parsed.data.label })
        .where(eq(bookmarks.id, existing.id))
        .returning();

      return c.json({ bookmark: updated }, 200);
    }

    // New pins go to the bottom of the list.
    const [last] = await db
      .select({ position: max(bookmarks.position) })
      .from(bookmarks)
      .where(eq(bookmarks.userId, currentUser.id));

    const [created] = await db
      .insert(bookmarks)
      .values({
        id: ulid(),
        userId: currentUser.id,
        connectionId: parsed.data.connectionId,
        bucket: parsed.data.bucket,
        prefix: parsed.data.prefix,
        label: parsed.data.label,
        position: (last?.position ?? -1) + 1,
      })
      .returning();

    return c.json({ bookmark: created }, 201);
  });

  app.patch("/:id", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const parsed = updateBookmarkSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid bookmark label",
          code: "VALIDATION_ERROR",
        },
        400,
      );
    }

    const [updated] = await db
      .update(bookmarks)
      .set({ label: parsed.data.label })
      .where(and(eq(bookmarks.id, id), eq(bookmarks.userId, currentUser.id)))
      .returning();

    if (!updated) {
      return c.json({ error: "Bookmark not found", code: "NOT_FOUND" }, 404);
    }

    return c.json({ bookmark: updated });
  });

  app.delete("/:id", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const id = c.req.param("id");

    await db
      .delete(bookmarks)
      .where(and(eq(bookmarks.id, id), eq(bookmarks.userId, currentUser.id)));

    return c.json({ ok: true });
  });

  return app;
}
