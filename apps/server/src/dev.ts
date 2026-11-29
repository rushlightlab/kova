/**
 * Development entry for `bun --watch` (never used in production builds).
 *
 * A branch switch or large merge rewrites many files at once, and `bun --watch`
 * may restart while some of them are briefly missing or half-written. The import
 * then fails and, because Bun stops watching files that disappeared, nothing
 * restarts the server once they are back: the watcher stays alive but nothing
 * listens on the port. When loading fails with a resolve or parse error, wait
 * until the server's sources build cleanly again, then touch this file so the
 * watcher restarts.
 */
import { utimesSync } from "node:fs";
import { fileURLToPath } from "node:url";

const POLL_MS = 500;
const GIVE_UP_AFTER_MS = 5 * 60_000;
const entryPath = fileURLToPath(new URL("./index.ts", import.meta.url));
const selfPath = fileURLToPath(import.meta.url);

async function buildsCleanly(): Promise<boolean> {
  const result = await Bun.build({ entrypoints: [entryPath], target: "bun", throw: false });

  return result.success;
}

async function restartWhenSourcesSettle(): Promise<void> {
  const deadline = Date.now() + GIVE_UP_AFTER_MS;

  while (Date.now() < deadline) {
    await Bun.sleep(POLL_MS);

    if (await buildsCleanly()) {
      console.warn("[kova:dev] Sources build again; restarting the server");

      const now = new Date();
      utimesSync(selfPath, now, now);

      return;
    }
  }

  console.error("[kova:dev] Still failing to load; fix the error above and save a file to restart");
}

try {
  await import("./index");
} catch (err) {
  if (!(err instanceof ResolveMessage || err instanceof BuildMessage)) throw err;

  console.error(`[kova:dev] Server failed to load: ${err.message}`);
  console.error("[kova:dev] Waiting for files to stop changing before restarting...");

  await restartWhenSourcesSettle();
}
