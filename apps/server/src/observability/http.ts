import { timingSafeEqual } from "node:crypto";
import { Hono, type MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import type { AppVariables } from "../auth/middleware";
import type { MetricsRegistry } from "./metrics";

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export interface AccessLogEntry {
  level: "info";
  msg: "request";
  time: string;
  method: string;
  path: string;
  status: number;
  ms: number;
  userId: string | null;
  requestId: string;
}

export type AccessLogSink = (entry: AccessLogEntry) => void;

const stdoutSink: AccessLogSink = (entry) => {
  console.log(JSON.stringify(entry));
};

/**
 * Outermost middleware: assigns `X-Request-Id`, records request metrics by
 * route template (never the raw path, to keep label cardinality bounded) and
 * writes one structured JSON access-log line per request.
 */
export function createRequestObservability(options: {
  metrics: MetricsRegistry;
  accessLog: boolean;
  sink?: AccessLogSink;
}): MiddlewareHandler<{ Variables: AppVariables }> {
  const sink = options.sink ?? stdoutSink;

  return async (c, next) => {
    const started = performance.now();
    const incoming = c.req.header("x-request-id");

    const requestId =
      incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : crypto.randomUUID();

    await next();

    const ms = Math.round((performance.now() - started) * 100) / 100;
    const status = c.res.status;
    let route = "unmatched";

    try {
      route = routePath(c) || "unmatched";
    } catch {
      route = "unmatched";
    }

    try {
      c.res.headers.set("X-Request-Id", requestId);
    } catch {
      // Some upstream responses carry immutable headers; the id is still logged.
    }

    options.metrics.observeRequest(c.req.method, route, status, ms);

    if (!options.accessLog || (c.req.path === "/api/health" && status === 200)) return;

    sink({
      level: "info",
      msg: "request",
      time: new Date().toISOString(),
      method: c.req.method,
      path: route,
      status,
      ms,
      userId: c.get("user")?.id ?? null,
      requestId,
    });
  };
}

function tokenMatches(expected: string, header: string | undefined): boolean {
  const match = header?.match(/^Bearer\s+(.+)$/i);

  if (!match) return false;

  const provided = Buffer.from(match[1]!.trim());
  const wanted = Buffer.from(expected);

  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}

/** `GET /api/metrics`: Prometheus text for an Admin session or `Bearer KOVA_METRICS_TOKEN`. */
export function createMetricsRoute(options: { metrics: MetricsRegistry; token?: string }) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get("/", (c) => {
    const user = c.get("user");

    const viaToken = options.token
      ? tokenMatches(options.token, c.req.header("authorization"))
      : false;

    if (!viaToken) {
      if (!user) {
        return c.json({ error: "Authentication required", code: "UNAUTHORIZED" }, 401);
      }

      if (user.role !== "admin" || user.mustChangePassword) {
        return c.json({ error: "Administrator access required", code: "FORBIDDEN" }, 403);
      }
    }

    return c.body(options.metrics.render(), 200, {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    });
  });

  return app;
}
