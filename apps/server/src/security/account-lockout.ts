import { LRUCache } from "lru-cache";
import { z } from "zod";

const signInBodySchema = z.object({ email: z.string().min(1).max(320) });

/** Reads the account email from a sign-in request without consuming the original body. */
export async function readSignInEmail(req: Request): Promise<string | null> {
  const body = await req
    .clone()
    .json()
    .catch(() => null);

  const parsed = signInBodySchema.safeParse(body);

  return parsed.success ? parsed.data.email : null;
}

export interface AccountLockoutOptions {
  maxFailures: number;
  windowMs: number;
}

interface FailureEntry {
  count: number;
  resetAt: number;
}

/**
 * Per-account failed sign-in counter (complements the per-IP auth limiter, which a
 * distributed attacker can spread across many addresses). Only failures count, so a
 * successful sign-in clears the account and normal use is never throttled.
 */
export function createAccountLockout(options: AccountLockoutOptions) {
  const store = new LRUCache<string, FailureEntry>({ max: 10_000, ttl: options.windowMs });
  const normalize = (account: string) => account.trim().toLowerCase();

  return {
    /** Seconds until the account may retry, or `null` when it is not locked. */
    retryAfterSec(account: string, now = Date.now()): number | null {
      const entry = store.get(normalize(account));

      if (!entry || entry.resetAt <= now || entry.count < options.maxFailures) return null;

      return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    },
    recordFailure(account: string, now = Date.now()): void {
      const key = normalize(account);
      const existing = store.get(key);
      const active = existing && existing.resetAt > now;
      const resetAt = active ? existing.resetAt : now + options.windowMs;

      store.set(
        key,
        { count: active ? existing.count + 1 : 1, resetAt },
        { ttl: Math.max(1, resetAt - now) },
      );
    },
    reset(account: string): void {
      store.delete(normalize(account));
    },
  };
}

export type AccountLockout = ReturnType<typeof createAccountLockout>;
