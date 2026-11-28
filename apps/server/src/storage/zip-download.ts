import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { isSafeObjectKey, sanitizeDispositionFilename } from "@kova/shared";
import type { ScopeEvaluator } from "../auth/rbac-check";
import { createZipStream, MAX_ZIP_TOTAL_BYTES } from "./zip-stream";

/** Body of `POST /api/objects/zip` and `POST /api/objects/zip-link`. */
export const zipDownloadSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().min(1),
  keys: z.array(z.string().min(1)).min(1).max(500),
  filename: z.string().default("kova-download.zip"),
});

export type ZipDownloadRequest = z.infer<typeof zipDownloadSchema>;

export interface ZipDenial {
  status: ContentfulStatusCode;
  error: string;
  code: string;
}

/** Rejects unsafe keys and keys the user may not read; `null` when every key is allowed. */
export function checkZipKeys(
  scope: ScopeEvaluator,
  request: Pick<ZipDownloadRequest, "connectionId" | "bucket">,
  keys: readonly string[],
): ZipDenial | null {
  for (const key of keys) {
    if (!isSafeObjectKey(key)) {
      return { status: 400, error: `Invalid key: ${key}`, code: "INVALID_KEY" };
    }

    if (!scope.can({ ...request, key, permission: "objects:read" })) {
      return { status: 403, error: `Access denied for ${key}`, code: "FORBIDDEN" };
    }
  }

  return null;
}

/** HEADs the keys (8 at a time) and reports whether their total exceeds the ZIP cap. */
export async function checkZipSize(
  client: S3Client,
  bucket: string,
  keys: readonly string[],
): Promise<ZipDenial | null> {
  let totalBytes = 0;

  for (let i = 0; i < keys.length; i += 8) {
    const batch = keys.slice(i, i + 8);

    const heads = await Promise.all(
      batch.map((key) =>
        client
          .send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
          .catch(() => ({ ContentLength: 0 })),
      ),
    );

    for (const h of heads) {
      totalBytes += h.ContentLength ?? 0;
    }

    if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
      return {
        status: 413,
        error: "Selected files exceed the 512 MiB ZIP archive limit.",
        code: "PAYLOAD_TOO_LARGE",
      };
    }
  }

  return null;
}

/** Streams the keys as a ZIP attachment (S3 -> fflate -> HTTP, with backpressure). */
export function zipAttachmentResponse(
  client: S3Client,
  bucket: string,
  keys: readonly string[],
  filename: string,
): Response {
  const safeFilename = sanitizeDispositionFilename(filename.replace(/[^A-Za-z0-9._-]/g, "_"));

  const stream = createZipStream({
    client,
    bucket,
    entries: keys.map((key) => ({ key, name: key })),
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${safeFilename}"`,
      "Cache-Control": "no-store",
    },
  });
}
