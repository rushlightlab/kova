import { createHmac, hkdfSync } from "node:crypto";
import type { KovaEnv } from "../env";

/**
 * Pre-0.2 derivation of the Better Auth secret from KOVA_ENCRYPTION_KEY. Kept as the
 * fallback when KOVA_AUTH_SECRET is unset so existing sessions survive the upgrade.
 */
function deriveLegacyAuthSecret(encryptionKey: string): string {
  return createHmac("sha256", encryptionKey)
    .update("kova:better-auth:session-secret:v1")
    .digest("hex");
}

/**
 * Better Auth signing secret. Set KOVA_AUTH_SECRET to decouple sessions from
 * KOVA_ENCRYPTION_KEY, so rotating the credential encryption key no longer signs everyone out.
 */
export function resolveAuthSecret(env: KovaEnv): string {
  return env.KOVA_AUTH_SECRET ?? deriveLegacyAuthSecret(env.KOVA_ENCRYPTION_KEY);
}

/**
 * HMAC key for share-unlock cookies, HKDF-derived with its own label so it is independent
 * of both the Better Auth secret and the AES credential key.
 */
export function deriveShareCookieKey(env: KovaEnv): Buffer {
  const ikm = env.KOVA_AUTH_SECRET ?? env.KOVA_ENCRYPTION_KEY;

  return Buffer.from(hkdfSync("sha256", ikm, "kova", "kova:share-unlock-cookie:v2", 32));
}

/**
 * Keys accepted when verifying share-unlock cookies: the current HKDF key first, then the
 * legacy raw KOVA_ENCRYPTION_KEY so cookies issued before the upgrade (max 12h) keep working.
 */
export function shareCookieVerifyKeys(env: KovaEnv): Array<Buffer | string> {
  return [deriveShareCookieKey(env), env.KOVA_ENCRYPTION_KEY];
}
