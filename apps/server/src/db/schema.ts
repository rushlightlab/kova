import { blob, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// ============================================================================
// Better Auth Core Tables + Kova Extensions
// ============================================================================

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  role: text("role", { enum: ["admin", "member"] })
    .notNull()
    .default("member"),
  mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(false),
  disabled: integer("disabled", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", {
      mode: "timestamp_ms",
    }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", {
      mode: "timestamp_ms",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("account_user_id_idx").on(table.userId)],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const passkey = sqliteTable(
  "passkey",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull().unique(),
    counter: integer("counter").notNull().default(0),
    deviceType: text("device_type").notNull(),
    backedUp: integer("backed_up", { mode: "boolean" }).notNull().default(false),
    transports: text("transports"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
    aaguid: text("aaguid"),
  },
  (table) => [index("passkey_user_id_idx").on(table.userId)],
);

// ============================================================================
// Kova Application Tables (8 tables + object_index_fts virtual FTS5 table)
// ============================================================================

export const connections = sqliteTable("connections", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  provider: text("provider").notNull(),
  iconKind: text("icon_kind").notNull().default("monogram"),
  iconValue: text("icon_value").notNull().default(""),
  iconColor: text("icon_color").notNull().default("concrete"),
  endpoint: text("endpoint"),
  region: text("region").notNull().default("us-east-1"),
  forcePathStyle: integer("force_path_style", { mode: "boolean" }).notNull().default(false),
  proxyMode: integer("proxy_mode", { mode: "boolean" }).notNull().default(false),
  publicBaseUrl: text("public_base_url"),
  allowedBuckets: text("allowed_buckets"), // JSON string[] | null
  capabilitiesJson: text("capabilities_json"), // JSON ConnectionCapabilities | null
  lastTestedAt: integer("last_tested_at"),
  lastTestJson: text("last_test_json"), // JSON ConnectionHealth | null
  accessKeyEnc: text("access_key_enc").notNull(),
  secretKeyEnc: text("secret_key_enc").notNull(),
  createdBy: text("created_by").references(() => user.id, {
    onDelete: "set null",
  }),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const connectionIcons = sqliteTable("connection_icons", {
  connectionId: text("connection_id")
    .primaryKey()
    .references(() => connections.id, { onDelete: "cascade" }),
  mimeType: text("mime_type").notNull(),
  bytes: blob("bytes", { mode: "buffer" }).notNull(),
  hash: text("hash").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
  updatedBy: text("updated_by").references(() => user.id, {
    onDelete: "set null",
  }),
  updatedAt: integer("updated_at").notNull(),
});

export const connectionPermissions = sqliteTable(
  "connection_permissions",
  {
    id: text("id").primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    bucket: text("bucket"),
    prefix: text("prefix"),
    permissions: text("permissions").notNull(), // JSON ScopePermission[]
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("conn_perms_user_idx").on(table.userId),
    index("conn_perms_conn_idx").on(table.connectionId),
    index("conn_perms_user_conn_idx").on(table.userId, table.connectionId),
  ],
);

export const shareLinks = sqliteTable(
  "share_links",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    bucket: text("bucket").notNull(),
    prefix: text("prefix").notNull().default(""),
    targetKind: text("target_kind", { enum: ["object", "folder"] })
      .notNull()
      .default("folder"),
    mode: text("mode", { enum: ["download", "upload", "both"] })
      .notNull()
      .default("download"),
    passwordHash: text("password_hash"),
    expiresAt: integer("expires_at"),
    maxDownloads: integer("max_downloads"),
    downloadCount: integer("download_count").notNull().default(0),
    createdBy: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at").notNull(),
    maxFileSize: integer("max_file_size"), // bytes; null = no per-share cap (5 GiB single PUT limit)
    allowedExtensions: text("allowed_extensions"), // JSON string[] | null = any type
    tokenEnc: text("token_enc"), // AES-GCM copy of the token; `token` holds its SHA-256 hex
  },
  (table) => [
    index("share_links_conn_idx").on(table.connectionId),
    index("share_links_creator_idx").on(table.createdBy),
  ],
);

export const bookmarks = sqliteTable(
  "bookmarks",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    bucket: text("bucket").notNull(),
    prefix: text("prefix").notNull().default(""),
    label: text("label").notNull(),
    /** User-chosen order in the sidebar (ascending; ties fall back to creation order). */
    position: integer("position").notNull().default(0),
  },
  (table) => [index("bookmarks_user_idx").on(table.userId)],
);

export const activityLogs = sqliteTable(
  "activity_logs",
  {
    id: text("id").primaryKey(), // ULID
    createdAt: integer("created_at").notNull(),
    category: text("category", {
      enum: ["object", "share", "connection", "user", "auth", "system"],
    }).notNull(),
    action: text("action").notNull(),
    status: text("status", { enum: ["ok", "failed"] })
      .notNull()
      .default("ok"),
    actorType: text("actor_type", {
      enum: ["user", "share_link", "system"],
    }).notNull(),
    actorId: text("actor_id"),
    actorName: text("actor_name").notNull(),
    actorEmail: text("actor_email"),
    connectionId: text("connection_id"),
    connectionName: text("connection_name"),
    bucket: text("bucket"),
    key: text("key"),
    ipAddress: text("ip_address"),
    metadata: text("metadata").notNull().default("{}"), // JSON, zero secrets
  },
  (table) => [
    index("activity_created_idx").on(table.createdAt),
    index("activity_cat_created_idx").on(table.category, table.createdAt),
    index("activity_actor_created_idx").on(table.actorId, table.createdAt),
    index("activity_scope_created_idx").on(table.connectionId, table.bucket, table.createdAt),
  ],
);

export const objectIndex = sqliteTable(
  "object_index",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id, { onDelete: "cascade" }),
    bucket: text("bucket").notNull(),
    key: text("key").notNull(),
    size: integer("size").notNull().default(0),
    etag: text("etag"),
    lastModified: integer("last_modified").notNull(),
    indexedAt: integer("indexed_at").notNull(),
  },
  (table) => [
    uniqueIndex("object_index_unique_key_idx").on(table.connectionId, table.bucket, table.key),
    index("object_index_bucket_idx").on(table.connectionId, table.bucket),
  ],
);

export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(), // ULID
    type: text("type").notNull(),
    status: text("status", {
      enum: ["queued", "running", "succeeded", "failed", "cancelled"],
    })
      .notNull()
      .default("queued"),
    lockKey: text("lock_key"),
    progressCurrent: integer("progress_current").notNull().default(0),
    progressTotal: integer("progress_total"),
    paramsJson: text("params_json").notNull().default("{}"),
    resultJson: text("result_json"),
    error: text("error"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: integer("created_at").notNull(),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("jobs_status_created_idx").on(table.status, table.createdAt),
    index("jobs_creator_created_idx").on(table.createdBy, table.createdAt),
  ],
);
