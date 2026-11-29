import { afterEach, describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/index";
import { StorageCache } from "../src/cache/storage-cache";
import { createSecretCrypto } from "../src/crypto/aes";
import { createDatabase, type DatabaseHandle } from "../src/db/client";
import { runAutoMigrations } from "../src/db/migrate";
import { getEnv } from "../src/env";
import { S3ClientPool } from "../src/storage/client-pool";
import { makeMockS3Factory, readJson } from "./test-helpers";

const TEST_KEY = randomBytes(32).toString("hex");

interface PermissionsBody {
  role: string;
  permissions: string[];
}

describe("GET /api/permissions", () => {
  let dbHandle: DatabaseHandle | null = null;

  afterEach(async () => {
    if (dbHandle) {
      await dbHandle.close();
      dbHandle = null;
    }
  });

  it("returns every permission for admins and only the matching scope rules for members", async () => {
    const env = getEnv({
      NODE_ENV: "test",
      KOVA_ENCRYPTION_KEY: TEST_KEY,
      KOVA_BASE_URL: "https://kova.example.com",
      KOVA_DB_PATH: ":memory:",
    });

    dbHandle = createDatabase(env);
    await runAutoMigrations(dbHandle);
    const auth = createAuth(dbHandle.db, env);
    const crypto = createSecretCrypto(TEST_KEY);

    const clientPool = new S3ClientPool(
      crypto,
      makeMockS3Factory(async () => ({})),
    );

    const app = createApp({
      env,
      dbHandle,
      auth,
      crypto,
      clientPool,
      storageCache: new StorageCache(),
    });

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Admin",
        email: "admin@example.com",
        password: "KovaAdmin#2026!",
      }),
    });

    const adminCookie = setupRes.headers.get("set-cookie")!;

    const connRes = await app.request("/api/connections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "prod-r2",
        provider: "cloudflare-r2",
        region: "auto",
        accessKeyId: "AKIA1234",
        secretAccessKey: "SECRET1234",
      }),
    });

    const { connection } = await readJson<{ connection: { id: string } }>(connRes);

    const adminPerms = await readJson<PermissionsBody>(
      await app.request(`/api/permissions?connectionId=${connection.id}&bucket=assets`, {
        headers: { cookie: adminCookie },
      }),
    );

    expect(adminPerms.role).toBe("admin");
    expect(adminPerms.permissions).toContain("objects:delete");

    const memberCreate = await app.request("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({
        name: "Viewer",
        email: "viewer@example.com",
        role: "member",
        password: "MemberPass#2026!",
        mustChangePassword: false,
        scopes: [
          {
            connectionId: connection.id,
            bucket: "assets",
            prefix: "client-a/",
            permissions: ["objects:read", "objects:upload"],
          },
        ],
      }),
    });

    expect(memberCreate.status).toBe(201);

    const memberLogin = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "viewer@example.com", password: "MemberPass#2026!" }),
    });

    const memberCookie = memberLogin.headers.get("set-cookie")!;

    const inScope = await readJson<PermissionsBody>(
      await app.request(
        `/api/permissions?connectionId=${connection.id}&bucket=assets&prefix=client-a/reports/`,
        { headers: { cookie: memberCookie } },
      ),
    );

    expect(inScope.permissions).toEqual(["objects:read", "objects:upload"]);

    const outOfScope = await readJson<PermissionsBody>(
      await app.request(`/api/permissions?connectionId=${connection.id}&bucket=assets&prefix=`, {
        headers: { cookie: memberCookie },
      }),
    );

    expect(outOfScope.permissions).toEqual([]);

    const badPrefix = await app.request(
      `/api/permissions?connectionId=${connection.id}&bucket=assets&prefix=../etc/`,
      { headers: { cookie: memberCookie } },
    );

    expect(badPrefix.status).toBe(400);
  });
});
