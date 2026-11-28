import type { Context, MiddlewareHandler } from "hono";
import { LRUCache } from "lru-cache";
import type { ClientIpResolver } from "./ip";
import { parseIpv6Hextets } from "./ssrf";

function rateLimitBucketIp(ip: string): string {
  const hextets = parseIpv6Hextets(ip);

  if (!hextets) return ip;

  // Key IPv6 clients by /64 subnet prefix so address rotation within a /64 cannot evade limits
  return `${hextets
    .slice(0, 4)
    .map((h) => h.toString(16).padStart(4, "0"))
    .join(":")}::/64`;
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  ipResolver: ClientIpResolver;
  /** Optional caller identity (e.g. signed-in user id); falls back to the client IP. */
  keyFn?: (c: Context) => string | null | undefined;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

/**
 * In-memory sliding/fixed window rate limiter backed by `lru-cache`.
 * Zero Redis required.
 */
export function createRateLimiter(options: RateLimitOptions): MiddlewareHandler {
  const store = new LRUCache<string, BucketEntry>({
    max: 10_000,
    ttl: options.windowMs,
  });

  return async (c, next) => {
    // SAFETY: Bun/Node HTTP adapters optionally attach remoteAddress on c.env.
    const peerIp = (c.env as { remoteAddress?: string } | undefined)?.remoteAddress;
    const identity = options.keyFn?.(c);

    const key = identity
      ? `${options.keyPrefix}:id:${identity}`
      : `${options.keyPrefix}:${rateLimitBucketIp(options.ipResolver.resolve(c.req.raw.headers, peerIp))}`;

    const now = Date.now();

    const existing = store.get(key);
    let entry: BucketEntry;

    if (!existing || existing.resetAt <= now) {
      entry = { count: 1, resetAt: now + options.windowMs };
    } else {
      entry = { count: existing.count + 1, resetAt: existing.resetAt };
    }

    store.set(key, entry, { ttl: Math.max(1, entry.resetAt - now) });

    const remaining = Math.max(0, options.max - entry.count);
    c.header("X-RateLimit-Limit", String(options.max));
    c.header("X-RateLimit-Remaining", String(remaining));
    c.header("X-RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      c.header("Retry-After", String(retryAfterSec));

      return c.json(
        {
          error: "Too many requests. Please try again shortly.",
          code: "RATE_LIMITED",
          retryAfterSec,
        },
        429,
      );
    }

    await next();
  };
}
