import { Hono } from "hono";
import { version as APP_VERSION } from "../../../../package.json";
import type { DatabaseHandle } from "../db/client";

export function createHealthRoute(dbHandle: DatabaseHandle, startedAtMs: number) {
  const app = new Hono();

  app.get("/", async (c) => {
    const dbOk = await dbHandle.ping();
    const uptimeSec = Math.floor((Date.now() - startedAtMs) / 1000);

    const payload = {
      status: dbOk ? "ok" : "degraded",
      version: APP_VERSION,
      db: dbOk ? "ok" : "error",
      uptimeSec,
    };

    return c.json(payload, dbOk ? 200 : 503);
  });

  return app;
}
