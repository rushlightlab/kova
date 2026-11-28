import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Database } from "bun:sqlite";
import { createClient, type Client as LibsqlClient } from "@libsql/client/web";
import { drizzle as drizzleBun, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql/web";
import type { KovaEnv } from "../env";
import * as schema from "./schema";

export type KovaDb = LibSQLDatabase<typeof schema>;

export type SyncSqliteTx = Parameters<
  Parameters<BunSQLiteDatabase<typeof schema>["transaction"]>[0]
>[0];

export type AsyncLibsqlTx = Parameters<
  Parameters<LibSQLDatabase<typeof schema>["transaction"]>[0]
>[0];

export interface DatabaseTransactionHandlers {
  bunSqlite: (tx: SyncSqliteTx) => void;
  libsql: (tx: AsyncLibsqlTx) => Promise<void>;
}

export interface DatabaseHandle {
  db: KovaDb;
  driver: "bun-sqlite" | "libsql";
  /** Execute raw DDL / pragma statement (used for migrations & FTS5) */
  execRaw: (sql: string) => Promise<void>;
  /** Execute multi-statement write batches inside a single atomic transaction */
  runInTransaction: (handlers: DatabaseTransactionHandlers) => Promise<void>;
  /** Lightweight health probe */
  ping: () => Promise<boolean>;
  /** Run WAL checkpoint (local SQLite) and close cleanly */
  close: () => Promise<void>;
}

export function createDatabase(env: KovaEnv): DatabaseHandle {
  if (env.KOVA_TURSO_URL) {
    const client: LibsqlClient = createClient({
      url: env.KOVA_TURSO_URL,
      authToken: env.KOVA_TURSO_AUTH_TOKEN,
    });

    const db = drizzleLibsql(client, { schema });

    return {
      db,
      driver: "libsql",
      async execRaw(sql: string) {
        await client.executeMultiple(sql);
      },
      async runInTransaction(handlers: DatabaseTransactionHandlers) {
        await db.transaction(async (tx) => {
          await handlers.libsql(tx);
        });
      },
      async ping() {
        try {
          await client.execute("SELECT 1");

          return true;
        } catch {
          return false;
        }
      },
      async close() {
        client.close();
      },
    };
  }

  // Local SQLite via bun:sqlite
  if (env.KOVA_DB_PATH !== ":memory:") {
    mkdirSync(dirname(env.KOVA_DB_PATH), { recursive: true });
  }

  const sqlite = new Database(env.KOVA_DB_PATH, { create: true });

  // Startup WAL, cache & concurrency pragmas
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA synchronous = NORMAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  sqlite.exec("PRAGMA temp_store = MEMORY;");
  sqlite.exec("PRAGMA cache_size = -16000;");

  const bunDb = drizzleBun(sqlite, { schema });
  // SAFETY: BunSQLiteDatabase and LibSQLDatabase share the identical Drizzle SQLite query builder API at runtime.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions
  const db = bunDb as unknown as KovaDb;

  return {
    db,
    driver: "bun-sqlite",
    async execRaw(sql: string) {
      sqlite.exec(sql);
    },
    async runInTransaction(handlers: DatabaseTransactionHandlers) {
      bunDb.transaction((tx) => {
        handlers.bunSqlite(tx);
      });
    },
    async ping() {
      try {
        sqlite.query("SELECT 1").get();

        return true;
      } catch {
        return false;
      }
    },
    async close() {
      try {
        sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        // Ignore checkpoint error for :memory: or already-closed DB
      }

      sqlite.close(false);
    },
  };
}
