import { createHash } from "node:crypto";
import { eq, isNull } from "drizzle-orm";
import type { SecretCrypto } from "../crypto/aes";
import type { KovaDb } from "../db/client";
import { shareLinks } from "../db/schema";

/**
 * Share tokens are stored as SHA-256 hex in `share_links.token` (lookup key) plus an
 * AES-GCM copy in `token_enc` so creators can re-copy existing links. A database dump
 * alone no longer yields working `/s/:token` URLs.
 */
export function hashShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function revealShareToken(crypto: SecretCrypto, tokenEnc: string | null): string | null {
  if (!tokenEnc) return null;

  try {
    return crypto.decrypt(tokenEnc).plaintext;
  } catch {
    return null;
  }
}

/**
 * Converts rows written before tokens were hashed (token_enc IS NULL means `token` still
 * holds the plaintext). Idempotent; runs at startup and lazily for any row it missed.
 */
export async function hashLegacyShareTokens(db: KovaDb, crypto: SecretCrypto): Promise<number> {
  const legacy = await db
    .select({ id: shareLinks.id, token: shareLinks.token })
    .from(shareLinks)
    .where(isNull(shareLinks.tokenEnc));

  for (const row of legacy) {
    await db
      .update(shareLinks)
      .set({ token: hashShareToken(row.token), tokenEnc: crypto.encrypt(row.token) })
      .where(eq(shareLinks.id, row.id));
  }

  return legacy.length;
}
