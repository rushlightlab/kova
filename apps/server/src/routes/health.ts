import { Hono } from "hono";
import { version as APP_VERSION } from "../../../../package.json";
import type { DatabaseHandle } from "../db/client";

export function createHealthRoute(
  dbHandle: DatabaseHandle,
  startedAtMs: number,
  isDraining: () => boolean = () => false,
) {
  const app = new Hono();

  app.get("/", async (c) => {
    const uptimeSec = Math.floor((Date.now() - startedAtMs) / 1000);

    // Shutting down: tell load balancers to stop routing here while requests drain
    if (isDraining()) {
      return c.json({ status: "draining", version: APP_VERSION, db: "ok", uptimeSec }, 503);
    }

    const dbOk = await dbHandle.ping();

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
