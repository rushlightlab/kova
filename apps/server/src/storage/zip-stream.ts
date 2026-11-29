import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { Zip, ZipPassThrough } from "fflate";
import { stripControlChars } from "@kova/shared";

export const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024; // 512 MiB aggregate cap per ZIP download

export interface ZipStreamEntry {
  /** Object key fetched from the bucket. */
  key: string;
  /** Path inside the archive (sanitized and de-duplicated before use). */
  name: string;
}

export interface ZipStreamSource {
  client: S3Client;
  bucket: string;
  entries: readonly ZipStreamEntry[];
}

/**
 * Normalizes S3 keys into safe relative archive entry names without `..`,
 * backslashes, leading slashes, Windows drive letters, or duplicates.
 */
export function sanitizeZipEntryName(key: string, usedNames: Set<string>): string {
  const parts = key
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => stripControlChars(seg))
    .filter((seg) => seg !== "" && seg !== "." && seg !== "..");

  if (parts.length > 0 && /^[A-Za-z]:/.test(parts[0]!)) {
    const stripped = parts[0]!.replace(/^[A-Za-z]:/, "");

    if (stripped) {
      parts[0] = stripped;
    } else {
      parts.shift();
    }
  }

  const base = parts.join("/") || "file";

  if (!usedNames.has(base)) {
    usedNames.add(base);

    return base;
  }

  const slashIdx = base.lastIndexOf("/");
  const dir = slashIdx === -1 ? "" : base.slice(0, slashIdx + 1);
  const file = slashIdx === -1 ? base : base.slice(slashIdx + 1);
  const dotIdx = file.lastIndexOf(".");
  const stem = dotIdx <= 0 ? file : file.slice(0, dotIdx);
  const ext = dotIdx <= 0 ? "" : file.slice(dotIdx);

  let counter = 2;

  while (true) {
    const candidate = `${dir}${stem} (${counter})${ext}`;

    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);

      return candidate;
    }

    counter++;
  }
}

/**
 * Pull-based streamed ZIP (S3 GetObject -> fflate Zip -> HTTP) with backpressure:
 * one object is read at a time and nothing is buffered beyond the current chunk.
 */
export function createZipStream(source: ZipStreamSource): ReadableStream<Uint8Array> {
  const { client, bucket, entries } = source;
  const usedNames = new Set<string>();
  const outChunks: Uint8Array[] = [];
  const abortController = new AbortController();
  let zipError: Error | null = null;
  let zipEnded = false;

  const zip = new Zip((err, data, final) => {
    if (err) {
      zipError = err;

      return;
    }

    if (data && data.length > 0) {
      outChunks.push(data);
    }

    if (final) {
      zipEnded = true;
    }
  });

  let entryIndex = 0;
  let currentEntry: ZipPassThrough | null = null;

  let currentReader: {
    read: () => Promise<{ done: boolean; value?: Uint8Array }>;
    cancel: () => Promise<void>;
  } | null = null;

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          while (outChunks.length === 0 && !zipEnded && !zipError) {
            if (!currentReader) {
              if (entryIndex >= entries.length) {
                zip.end();
                break;
              }

              const entryDef = entries[entryIndex++]!;

              const obj = await client.send(
                new GetObjectCommand({ Bucket: bucket, Key: entryDef.key }),
                { abortSignal: abortController.signal },
              );

              const entry = new ZipPassThrough(sanitizeZipEntryName(entryDef.name, usedNames));
              zip.add(entry);

              if (obj.Body) {
                currentEntry = entry;
                currentReader = obj.Body.transformToWebStream().getReader();
              } else {
                entry.push(new Uint8Array(0), true);
              }
            } else {
              const { done, value } = await currentReader.read();

              if (done) {
                currentEntry?.push(new Uint8Array(0), true);
                currentReader = null;
                currentEntry = null;
              } else if (value && value.byteLength > 0) {
                currentEntry?.push(value, false);
              }
            }
          }

          if (zipError) {
            controller.error(zipError);

            return;
          }

          if (outChunks.length > 0) {
            controller.enqueue(outChunks.shift()!);

            return;
          }

          if (zipEnded) {
            controller.close();
          }
        } catch (err) {
          abortController.abort();
          controller.error(err);
        }
      },
      async cancel() {
        abortController.abort();

        if (currentReader) {
          try {
            await currentReader.cancel();
          } catch {
            // Ignore stream cancel error during client disconnect
          }

          currentReader = null;
        }
      },
    },
    { highWaterMark: 1 },
  );
}
