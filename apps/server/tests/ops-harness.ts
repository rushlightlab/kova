import { afterEach } from "bun:test";
import type { S3ClientConfig } from "@aws-sdk/client-s3";
import { randomBytes } from "node:crypto";
import { desc } from "drizzle-orm";
import { createApp, type CreateAppOptions } from "../src/app";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { activityLogs } from "../src/db/schema";
import { getEnv, type KovaEnv } from "../src/env";
import { JobRunner } from "../src/jobs/runner";
import { S3ClientPool } from "../src/storage/client-pool";
import { makeMockS3Factory, readJson, type MockS3Record } from "./test-helpers";

export const TEST_KEY = randomBytes(32).toString("hex");
export const ADMIN_PASSWORD = "KovaAdmin#2026!";
export const MEMBER_PASSWORD = "MemberPass#2026!";

export type S3Handler = (
  commandName: string,
  input: MockS3Record,
  config: S3ClientConfig,
) => Promise<MockS3Record>;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface JsonBody {
  [key: string]: JsonValue;
}

export interface ScopeInput {
  connectionId: string;
  bucket: string | null;
  prefix: string | null;
  permissions: string[];
}

export function makeTestEnv(overrides: Record<string, string> = {}): KovaEnv {
  return getEnv({
    NODE_ENV: "test",
    KOVA_ENCRYPTION_KEY: TEST_KEY,
    KOVA_BASE_URL: "https://kova.example.com",
    KOVA_DB_PATH: ":memory:",
    ...overrides,
  });
}

const openHandles: DatabaseHandle[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }

  while (openHandles.length > 0) {
    await openHandles.pop()!.close();
  }
});

/** Registers an async teardown that runs before the test databases close. */
export function onTeardown(fn: () => Promise<void>): void {
  cleanups.push(fn);
}

export function openDatabase(env: KovaEnv = makeTestEnv()): DatabaseHandle {
  const handle = createDatabase(env);
  openHandles.push(handle);

  return handle;
}

export interface OpsHarnessOptions {
  s3Handler?: S3Handler;
  env?: Record<string, string>;
  app?: Partial<CreateAppOptions>;
}

/**
 * Fresh in-memory Kova app with a bootstrapped Admin and helpers for the
 * Phase 8 OPS integration tests.
 */
export async function createOpsHarness(options: OpsHarnessOptions = {}) {
  const env = makeTestEnv(options.env);
  const dbHandle = openDatabase(env);
  await runAutoMigrations(dbHandle);
  const auth = createAuth(dbHandle.db, env);
  const crypto = createSecretCrypto(TEST_KEY);
  const s3Handler = options.s3Handler;

  const clientPool = new S3ClientPool(
    crypto,
    makeMockS3Factory(async (name, input, config) =>
      s3Handler ? s3Handler(name, input, config) : {},
    ),
  );

  const jobRunner = options.app?.jobRunner ?? new JobRunner(dbHandle.db, { progressIntervalMs: 0 });
  onTeardown(() => jobRunner.stop(2000));

  const app = createApp({
    env,
    dbHandle,
    auth,
    crypto,
    clientPool,
    storageCache: new StorageCache(),
    ...options.app,
    jobRunner,
  });

  const setupRes = await app.request("/api/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada Admin", email: "ada@example.com", password: ADMIN_PASSWORD }),
  });

  const adminCookie = setupRes.headers.get("set-cookie")!;
  const { user: admin } = await readJson<{ user: { id: string } }>(setupRes);

  const jsonRequest = (path: string, method: string, cookie: string, body?: JsonBody) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body ? JSON.stringify(body) : undefined,
    });

  const createConnection = async (name = "prod-r2", accessKeyId = "AKIA-TEST-1234") => {
    const res = await jsonRequest("/api/connections", "POST", adminCookie, {
      name,
      provider: "cloudflare-r2",
      region: "auto",
      accessKeyId,
      secretAccessKey: "SECRET-TEST-5678",
    });

    const { connection } = await readJson<{ connection: { id: string } }>(res);

    return connection.id;
  };

  const signIn = (email: string, password: string) =>
    app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "phase8-test" },
      body: JSON.stringify({ email, password }),
    });

  const createMember = async (email: string, scopes: ScopeInput[]) => {
    const res = await jsonRequest("/api/users", "POST", adminCookie, {
      name: email.split("@")[0] ?? email,
      email,
      role: "member",
      password: MEMBER_PASSWORD,
      mustChangePassword: false,
      scopes: scopes.map((scope) => ({ ...scope })),
    });

    const { user } = await readJson<{ user: { id: string } }>(res);
    const login = await signIn(email, MEMBER_PASSWORD);

    return { id: user.id, cookie: login.headers.get("set-cookie")! };
  };

  const activity = async (action?: string) => {
    const rows = await dbHandle.db.select().from(activityLogs).orderBy(desc(activityLogs.id));

    return action ? rows.filter((row) => row.action === action) : rows;
  };

  return {
    app,
    env,
    dbHandle,
    auth,
    clientPool,
    jobRunner,
    adminCookie,
    adminId: admin.id,
    jsonRequest,
    createConnection,
    createMember,
    signIn,
    activity,
  };
}
