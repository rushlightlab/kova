import { eq } from "drizzle-orm";
import { createDatabase } from "../db/client";
import { runAutoMigrations } from "../db/migrate";
import { connections, shareLinks } from "../db/schema";
import { getEnv } from "../env";
import { createSecretCrypto } from "./aes";

/**
 * One-shot CLI to re-encrypt all saved S3 connection credentials from
 * KOVA_ENCRYPTION_KEY_PREVIOUS to the current KOVA_ENCRYPTION_KEY.
 *
 * Usage: bun run cli:reencrypt
 */
async function main() {
  const env = getEnv();

  if (!env.KOVA_ENCRYPTION_KEY_PREVIOUS) {
    console.error(
      "KOVA_ENCRYPTION_KEY_PREVIOUS is not set. Set both KOVA_ENCRYPTION_KEY (new) and KOVA_ENCRYPTION_KEY_PREVIOUS (old) to rotate.",
    );
    process.exit(1);
  }

  const crypto = createSecretCrypto(env.KOVA_ENCRYPTION_KEY, env.KOVA_ENCRYPTION_KEY_PREVIOUS);
  const handle = createDatabase(env);

  try {
    await runAutoMigrations(handle);
    const rows = await handle.db.select().from(connections);
    let rotated = 0;

    for (const row of rows) {
      const access = crypto.decrypt(row.accessKeyEnc);
      const secret = crypto.decrypt(row.secretKeyEnc);

      if (access.usedPreviousKey || secret.usedPreviousKey) {
        await handle.db
          .update(connections)
          .set({
            accessKeyEnc: crypto.encrypt(access.plaintext),
            secretKeyEnc: crypto.encrypt(secret.plaintext),
            updatedAt: Date.now(),
          })
          .where(eq(connections.id, row.id));
        rotated++;
      }
    }

    // Encrypted share-token copies (used to re-display existing share URLs)
    const shareRows = await handle.db.select().from(shareLinks);
    let rotatedShares = 0;

    for (const row of shareRows) {
      if (!row.tokenEnc) continue;

      const token = crypto.decrypt(row.tokenEnc);

      if (token.usedPreviousKey) {
        await handle.db
          .update(shareLinks)
          .set({ tokenEnc: crypto.encrypt(token.plaintext) })
          .where(eq(shareLinks.id, row.id));
        rotatedShares++;
      }
    }

    console.log(
      `Key rotation complete. Scanned ${rows.length} connection(s), re-encrypted ${rotated}; re-encrypted ${rotatedShares} share link token(s).`,
    );
  } finally {
    await handle.close();
  }
}

main().catch((err) => {
  console.error("Re-encryption failed:", err);
  process.exit(1);
});
