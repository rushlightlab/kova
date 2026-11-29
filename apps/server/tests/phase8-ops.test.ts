import { describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "../src/db/client";
import {
  addColumnMigration,
  applyBaselineSchema,
  applyNumberedMigrations,
  readForeignKeysEnabled,
  runAutoMigrations,
  SCHEMA_MIGRATIONS,
} from "../src/db/migrate";
import { openDatabase } from "./ops-harness";

async function appliedVersions(handle: DatabaseHandle): Promise<number[]> {
  const rows = await handle.db.all<{ version: number }>(
    sql`SELECT "version" FROM "schema_migrations" ORDER BY "version"`,
  );

  return rows.map((row) => Number(row.version));
}

describe("versioned schema migrations", () => {
  it("records every numbered migration on a fresh database and is a no-op on rerun", async () => {
    const handle = openDatabase();
    await runAutoMigrations(handle);

    const expected = SCHEMA_MIGRATIONS.map((m) => m.version).sort((a, b) => a - b);
    expect(await appliedVersions(handle)).toEqual(expected);

    await runAutoMigrations(handle);
    expect(await appliedVersions(handle)).toEqual(expected);
  });

  it("upgrades a pre-versioning database by treating the existing schema as the baseline", async () => {
    const handle = openDatabase();
    await applyBaselineSchema(handle);

    await handle.execRaw(
      `INSERT INTO "app_settings" ("key", "value_json", "updated_at") VALUES ('legacy.flag', 'true', 1);`,
    );

    await runAutoMigrations(handle);

    expect(await appliedVersions(handle)).toContain(1);

    const rows = await handle.db.all<{ key: string }>(
      sql`SELECT "key" FROM "app_settings" WHERE "key" = 'legacy.flag'`,
    );

    expect(rows).toHaveLength(1);
  });

  it("moves instance-wide events recorded before the system category into it", async () => {
    const handle = openDatabase();
    await applyBaselineSchema(handle);

    await handle.execRaw(
      `INSERT INTO "activity_logs" ("id", "created_at", "category", "action", "actor_type", "actor_name")
       VALUES ('a1', 1, 'connection', 'system.backup', 'system', 'Kova'),
              ('a2', 2, 'share', 'share.purge_expired', 'system', 'Kova'),
              ('a3', 3, 'connection', 'connection.update', 'user', 'Ada');`,
    );

    await runAutoMigrations(handle);

    const rows = await handle.db.all<{ id: string; category: string }>(
      sql`SELECT "id", "category" FROM "activity_logs" ORDER BY "id"`,
    );

    expect(rows).toEqual([
      { id: "a1", category: "system" },
      { id: "a2", category: "system" },
      { id: "a3", category: "connection" },
    ]);
  });

  it("rolls back a failing migration and does not record it", async () => {
    const handle = openDatabase();
    await runAutoMigrations(handle);

    const broken = [
      {
        version: 9001,
        name: "broken_example",
        sql: 'CREATE TABLE "half_done" ("id" text); INSERT INTO "missing_table" VALUES (1);',
      },
    ];

    await expect(applyNumberedMigrations(handle, broken)).rejects.toThrow(/9001/);
    expect(await appliedVersions(handle)).not.toContain(9001);

    const tables = await handle.db.all<{ name: string }>(
      sql`SELECT "name" FROM sqlite_master WHERE "name" = 'half_done'`,
    );

    expect(tables).toHaveLength(0);
  });

  it("records an ADD COLUMN migration without re-running it when the column already exists", async () => {
    const handle = openDatabase();
    await runAutoMigrations(handle);
    await handle.execRaw('ALTER TABLE "share_links" ADD COLUMN "legacy_flag" text;');

    const migration = addColumnMigration(9100, "legacy_flag", "share_links", "legacy_flag", "text");

    expect(await applyNumberedMigrations(handle, [migration])).toEqual([9100]);
    expect(await appliedVersions(handle)).toContain(9100);

    const fresh = addColumnMigration(9101, "fresh_flag", "share_links", "fresh_flag", "text");
    await applyNumberedMigrations(handle, [fresh]);

    const columns = await handle.db.all<{ name: string }>(
      sql`SELECT "name" FROM pragma_table_info('share_links')`,
    );

    expect(columns.map((c) => c.name)).toContain("fresh_flag");
  });

  it("reports foreign_keys as enabled on local SQLite connections", async () => {
    const handle = openDatabase();
    await runAutoMigrations(handle);

    expect(await readForeignKeysEnabled(handle)).toBe(true);
  });
});
