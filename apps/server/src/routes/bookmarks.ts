import { and, eq } from "drizzle-orm";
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

export function createBookmarksRoutes(db: KovaDb) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get("/", requireAuth(), async (c) => {
    const currentUser = c.get("user")!;
    const rows = await db.select().from(bookmarks).where(eq(bookmarks.userId, currentUser.id));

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

    const [created] = await db
      .insert(bookmarks)
      .values({
        id: ulid(),
        userId: currentUser.id,
        connectionId: parsed.data.connectionId,
        bucket: parsed.data.bucket,
        prefix: parsed.data.prefix,
        label: parsed.data.label,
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
