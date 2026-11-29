import { sql } from "drizzle-orm";
import type { DatabaseHandle } from "./client";

/**
 * Automatic idempotent startup DDL for all Better Auth tables, Kova tables,
 * indexes, and the SQLite FTS5 trigram virtual table + sync triggers.
 *
 * Ensures single-container zero-ops startup with no manual SQL commands.
 */
const INITIAL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS "user" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "email" text NOT NULL UNIQUE,
  "email_verified" integer DEFAULT 0 NOT NULL,
  "image" text,
  "role" text DEFAULT 'member' NOT NULL,
  "must_change_password" integer DEFAULT 0 NOT NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "session" (
  "id" text PRIMARY KEY NOT NULL,
  "expires_at" integer NOT NULL,
  "token" text NOT NULL UNIQUE,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL,
  "ip_address" text,
  "user_agent" text,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "session_user_id_idx" ON "session" ("user_id");

CREATE TABLE IF NOT EXISTS "account" (
  "id" text PRIMARY KEY NOT NULL,
  "account_id" text NOT NULL,
  "provider_id" text NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "access_token" text,
  "refresh_token" text,
  "id_token" text,
  "access_token_expires_at" integer,
  "refresh_token_expires_at" integer,
  "scope" text,
  "password" text,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "account_user_id_idx" ON "account" ("user_id");

CREATE TABLE IF NOT EXISTS "verification" (
  "id" text PRIMARY KEY NOT NULL,
  "identifier" text NOT NULL,
  "value" text NOT NULL,
  "expires_at" integer NOT NULL,
  "created_at" integer,
  "updated_at" integer
);
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" ("identifier");

CREATE TABLE IF NOT EXISTS "passkey" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text,
  "public_key" text NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "credential_id" text NOT NULL UNIQUE,
  "counter" integer DEFAULT 0 NOT NULL,
  "device_type" text NOT NULL,
  "backed_up" integer DEFAULT 0 NOT NULL,
  "transports" text,
  "created_at" integer,
  "aaguid" text
);
CREATE INDEX IF NOT EXISTS "passkey_user_id_idx" ON "passkey" ("user_id");

CREATE TABLE IF NOT EXISTS "connections" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "provider" text NOT NULL,
  "icon_kind" text DEFAULT 'monogram' NOT NULL,
  "icon_value" text DEFAULT '' NOT NULL,
  "icon_color" text DEFAULT 'concrete' NOT NULL,
  "endpoint" text,
  "region" text DEFAULT 'us-east-1' NOT NULL,
  "force_path_style" integer DEFAULT 0 NOT NULL,
  "proxy_mode" integer DEFAULT 0 NOT NULL,
  "public_base_url" text,
  "allowed_buckets" text,
  "capabilities_json" text,
  "last_tested_at" integer,
  "access_key_enc" text NOT NULL,
  "secret_key_enc" text NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "connection_icons" (
  "connection_id" text PRIMARY KEY NOT NULL REFERENCES "connections"("id") ON DELETE CASCADE,
  "mime_type" text NOT NULL,
  "bytes" blob NOT NULL,
  "hash" text NOT NULL,
  "updated_at" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "app_settings" (
  "key" text PRIMARY KEY NOT NULL,
  "value_json" text NOT NULL,
  "updated_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "updated_at" integer NOT NULL
);

CREATE TABLE IF NOT EXISTS "connection_permissions" (
  "id" text PRIMARY KEY NOT NULL,
  "connection_id" text NOT NULL REFERENCES "connections"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "bucket" text,
  "prefix" text,
  "permissions" text NOT NULL,
  "created_at" integer NOT NULL,
  "updated_at" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "conn_perms_user_idx" ON "connection_permissions" ("user_id");
CREATE INDEX IF NOT EXISTS "conn_perms_conn_idx" ON "connection_permissions" ("connection_id");
CREATE INDEX IF NOT EXISTS "conn_perms_user_conn_idx" ON "connection_permissions" ("user_id", "connection_id");

CREATE TABLE IF NOT EXISTS "share_links" (
  "id" text PRIMARY KEY NOT NULL,
  "token" text NOT NULL UNIQUE,
  "connection_id" text NOT NULL REFERENCES "connections"("id") ON DELETE CASCADE,
  "bucket" text NOT NULL,
  "prefix" text DEFAULT '' NOT NULL,
  "target_kind" text DEFAULT 'folder' NOT NULL,
  "mode" text DEFAULT 'download' NOT NULL,
  "password_hash" text,
  "expires_at" integer,
  "max_downloads" integer,
  "download_count" integer DEFAULT 0 NOT NULL,
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "share_links_conn_idx" ON "share_links" ("connection_id");
CREATE INDEX IF NOT EXISTS "share_links_creator_idx" ON "share_links" ("created_by");

CREATE TABLE IF NOT EXISTS "bookmarks" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "connection_id" text NOT NULL REFERENCES "connections"("id") ON DELETE CASCADE,
  "bucket" text NOT NULL,
  "prefix" text DEFAULT '' NOT NULL,
  "label" text NOT NULL
);
CREATE INDEX IF NOT EXISTS "bookmarks_user_idx" ON "bookmarks" ("user_id");

CREATE TABLE IF NOT EXISTS "activity_logs" (
  "id" text PRIMARY KEY NOT NULL,
  "created_at" integer NOT NULL,
  "category" text NOT NULL,
  "action" text NOT NULL,
  "status" text DEFAULT 'ok' NOT NULL,
  "actor_type" text NOT NULL,
  "actor_id" text,
  "actor_name" text NOT NULL,
  "actor_email" text,
  "connection_id" text,
  "connection_name" text,
  "bucket" text,
  "key" text,
  "ip_address" text,
  "metadata" text DEFAULT '{}' NOT NULL
);
CREATE INDEX IF NOT EXISTS "activity_created_idx" ON "activity_logs" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "activity_cat_created_idx" ON "activity_logs" ("category", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "activity_actor_created_idx" ON "activity_logs" ("actor_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "activity_scope_created_idx" ON "activity_logs" ("connection_id", "bucket", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "object_index" (
  "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  "connection_id" text NOT NULL REFERENCES "connections"("id") ON DELETE CASCADE,
  "bucket" text NOT NULL,
  "key" text NOT NULL,
  "size" integer DEFAULT 0 NOT NULL,
  "etag" text,
  "last_modified" integer NOT NULL,
  "indexed_at" integer NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "object_index_unique_key_idx" ON "object_index" ("connection_id", "bucket", "key");
CREATE INDEX IF NOT EXISTS "object_index_bucket_idx" ON "object_index" ("connection_id", "bucket");

CREATE VIRTUAL TABLE IF NOT EXISTS "object_index_fts" USING fts5(
  key,
  content='object_index',
  content_rowid='id',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS "object_index_ai" AFTER INSERT ON "object_index" BEGIN
  INSERT INTO "object_index_fts"(rowid, key) VALUES (new.id, new.key);
END;

CREATE TRIGGER IF NOT EXISTS "object_index_ad" AFTER DELETE ON "object_index" BEGIN
  INSERT INTO "object_index_fts"("object_index_fts", rowid, key) VALUES('delete', old.id, old.key);
END;

CREATE TRIGGER IF NOT EXISTS "object_index_au" AFTER UPDATE ON "object_index" BEGIN
  INSERT INTO "object_index_fts"("object_index_fts", rowid, key) VALUES('delete', old.id, old.key);
  INSERT INTO "object_index_fts"(rowid, key) VALUES (new.id, new.key);
END;
`;

/**
 * Numbered, append-only schema migrations applied after the idempotent baseline.
 *
 * Version 1 is the baseline: the pre-versioning schema plus the legacy ad-hoc
 * ALTERs in `applyBaselineSchema`, which stay idempotent so databases created
 * before `schema_migrations` existed upgrade in place. Every later schema change
 * gets the next version number here; each one runs exactly once inside a
 * transaction and is recorded in `schema_migrations`.
 */
export interface SchemaMigration {
  version: number;
  name: string;
  sql: string;
  /**
   * For `ALTER TABLE ... ADD COLUMN` migrations: when the column already exists
   * (e.g. added earlier by a legacy ad-hoc ALTER), record the version without
   * running `sql`, so moving an old ALTER into a numbered migration is safe.
   */
  skipIfColumnExists?: { table: string; column: string };
}

/** Builds an idempotent numbered `ADD COLUMN` migration. */
export function addColumnMigration(
  version: number,
  name: string,
  table: string,
  column: string,
  definition: string,
): SchemaMigration {
  return {
    version,
    name,
    sql: `ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition};`,
    skipIfColumnExists: { table, column },
  };
}

export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  { version: 1, name: "baseline", sql: "" },
  {
    version: 2,
    name: "jobs",
    sql: `
CREATE TABLE IF NOT EXISTS "jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "type" text NOT NULL,
  "status" text DEFAULT 'queued' NOT NULL,
  "lock_key" text,
  "progress_current" integer DEFAULT 0 NOT NULL,
  "progress_total" integer,
  "params_json" text DEFAULT '{}' NOT NULL,
  "result_json" text,
  "error" text,
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" integer NOT NULL,
  "started_at" integer,
  "finished_at" integer,
  "updated_at" integer NOT NULL
);
CREATE INDEX IF NOT EXISTS "jobs_status_created_idx" ON "jobs" ("status", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "jobs_creator_created_idx" ON "jobs" ("created_by", "created_at" DESC);
`,
  },
  addColumnMigration(3, "user_disabled", "user", "disabled", "integer DEFAULT 0 NOT NULL"),
  addColumnMigration(4, "connection_last_test", "connections", "last_test_json", "text"),
  // Per-share upload limits
  addColumnMigration(5, "share_max_file_size", "share_links", "max_file_size", "integer"),
  addColumnMigration(6, "share_allowed_extensions", "share_links", "allowed_extensions", "text"),
  // Hashed share tokens at rest (existing rows are converted by hashLegacyShareTokens)
  addColumnMigration(7, "share_token_enc", "share_links", "token_enc", "text"),
  // Instance-wide events recorded before the `system` activity category existed
  {
    version: 8,
    name: "activity_system_category",
    sql: `UPDATE "activity_logs" SET "category" = 'system' WHERE "action" IN ('system.backup', 'system.backup_download', 'settings.backups', 'settings.audit_policy', 'share.purge_expired');`,
  },
  // User-chosen pin order (existing pins keep creation order: equal positions sort by id)
  addColumnMigration(9, "bookmark_position", "bookmarks", "position", "integer DEFAULT 0 NOT NULL"),
  // Next: 10+. Append only; never renumber or edit a migration that has shipped.
];

const SCHEMA_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS "schema_migrations" (
  "version" integer PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "applied_at" integer NOT NULL
);
`;

const MIGRATION_NAME_PATTERN = /^[a-z0-9_]+$/;

async function columnExists(
  handle: DatabaseHandle,
  table: string,
  column: string,
): Promise<boolean> {
  const rows = await handle.db.all<{ name: string }>(
    sql`SELECT "name" FROM pragma_table_info(${table})`,
  );

  return rows.some((row) => row.name === column);
}

export async function runAutoMigrations(handle: DatabaseHandle): Promise<void> {
  await applyBaselineSchema(handle);
  await applyNumberedMigrations(handle, SCHEMA_MIGRATIONS);

  if (!(await readForeignKeysEnabled(handle))) {
    console.warn(
      "[kova] SQLite foreign_keys is OFF for this connection; ON DELETE CASCADE rules will not run. " +
        "Remote libSQL/Turso endpoints may ignore PRAGMA foreign_keys over HTTP.",
    );
  }
}

/**
 * Applies every migration whose version is not yet recorded, in ascending order.
 * Returns the versions applied by this call.
 */
export async function applyNumberedMigrations(
  handle: DatabaseHandle,
  migrations: readonly SchemaMigration[],
): Promise<number[]> {
  await handle.execRaw(SCHEMA_MIGRATIONS_TABLE_SQL);

  const rows = await handle.db.all<{ version: number }>(
    sql`SELECT "version" FROM "schema_migrations"`,
  );

  const applied = new Set(rows.map((row) => Number(row.version)));
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  const newlyApplied: number[] = [];

  for (const migration of ordered) {
    if (applied.has(migration.version)) continue;

    if (!Number.isInteger(migration.version) || !MIGRATION_NAME_PATTERN.test(migration.name)) {
      throw new Error(`Invalid schema migration definition: ${migration.version}`);
    }

    const record = `INSERT INTO "schema_migrations" ("version", "name", "applied_at") VALUES (${migration.version}, '${migration.name}', ${Date.now()});`;
    const guard = migration.skipIfColumnExists;
    const alreadyApplied = guard ? await columnExists(handle, guard.table, guard.column) : false;
    const body = alreadyApplied ? "" : migration.sql;

    try {
      await handle.execRaw(["BEGIN;", body, record, "COMMIT;"].join("\n"));
    } catch (err) {
      await handle.execRaw("ROLLBACK;").catch(() => undefined);
      const message = err instanceof Error ? err.message : String(err);

      throw new Error(
        `Schema migration ${migration.version} (${migration.name}) failed: ${message}`,
      );
    }

    newlyApplied.push(migration.version);
  }

  return newlyApplied;
}

export async function readForeignKeysEnabled(handle: DatabaseHandle): Promise<boolean> {
  try {
    const rows = await handle.db.all<{ foreign_keys: number }>(sql`PRAGMA foreign_keys`);

    return Number(rows[0]?.foreign_keys ?? 0) === 1;
  } catch {
    return false;
  }
}

/**
 * Idempotent pre-versioning schema (migration version 1). Safe to run on every
 * startup; legacy ad-hoc ALTERs below should move into `SCHEMA_MIGRATIONS`.
 */
export async function applyBaselineSchema(handle: DatabaseHandle): Promise<void> {
  if (handle.driver === "libsql") {
    try {
      await handle.execRaw("PRAGMA foreign_keys = ON;");
    } catch {
      // Some remote libSQL endpoints disallow PRAGMA over HTTP; local/embedded honors it.
    }
  }

  await handle.execRaw(INITIAL_SCHEMA_SQL);

  // Add target_kind to share_links on existing databases and backfill unslashed object shares
  try {
    await handle.execRaw(
      'ALTER TABLE "share_links" ADD COLUMN "target_kind" text DEFAULT \'folder\' NOT NULL;',
    );
    await handle.execRaw(
      'UPDATE "share_links" SET "target_kind" = \'object\' WHERE "prefix" != \'\' AND substr("prefix", -1) != \'/\';',
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    if (!/duplicate column name/i.test(msg)) {
      throw err;
    }
  }

  // Normalize any legacy scope rule prefixes lacking a trailing '/'
  await handle.execRaw(
    'UPDATE "connection_permissions" SET "prefix" = "prefix" || \'/\' WHERE "prefix" IS NOT NULL AND "prefix" != \'\' AND substr("prefix", -1) != \'/\';',
  );
}
