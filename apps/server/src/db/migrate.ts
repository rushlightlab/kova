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

export async function runAutoMigrations(handle: DatabaseHandle): Promise<void> {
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

  // Phase 8 SEC: per-share upload limits
  await addColumnIfMissing(handle, "share_links", '"max_file_size" integer');
  await addColumnIfMissing(handle, "share_links", '"allowed_extensions" text');

  // Phase 8 SEC: hashed share tokens at rest (rows are converted by hashLegacyShareTokens)
  await addColumnIfMissing(handle, "share_links", '"token_enc" text');
}

async function addColumnIfMissing(
  handle: DatabaseHandle,
  table: string,
  columnDefinition: string,
): Promise<void> {
  try {
    await handle.execRaw(`ALTER TABLE "${table}" ADD COLUMN ${columnDefinition};`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);

    if (!/duplicate column name/i.test(msg)) {
      throw err;
    }
  }
}
