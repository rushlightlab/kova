import {
  AbortMultipartUploadCommand,
  CreateBucketCommand,
  DeleteBucketCommand,
  GetBucketCorsCommand,
  ListBucketsCommand,
  ListMultipartUploadsCommand,
  PutBucketCorsCommand,
  type BucketLocationConstraint,
  type CORSRule,
} from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";
import type { ConnectionCapabilities, ProviderKind } from "@kova/shared";
import type { CachedBucketInfo, StorageCache } from "../cache/storage-cache";
import type { KovaDb } from "../db/client";
import { connections } from "../db/schema";
import type { ConnectionRecordForClient, S3ClientPool } from "./client-pool";
import {
  extractS3ErrorInfo,
  isAccessDeniedError,
  isNotImplementedError,
  normalizeS3Error,
} from "./errors";

export interface FullConnectionRow extends ConnectionRecordForClient {
  name: string;
  allowedBuckets: string | null;
  capabilitiesJson: string | null;
}

export function buildRecommendedCorsRules(origin: string): CORSRule[] {
  return [
    {
      AllowedHeaders: ["*"],
      AllowedMethods: ["GET", "PUT", "POST", "DELETE", "HEAD"],
      AllowedOrigins: [origin],
      ExposeHeaders: ["ETag", "Content-Length", "Content-Type", "x-amz-request-id"],
      MaxAgeSeconds: 3600,
    },
  ];
}

export async function listBucketsForConnection(
  conn: FullConnectionRow,
  clientPool: S3ClientPool,
  cache: StorageCache,
  options?: { refresh?: boolean },
): Promise<CachedBucketInfo[]> {
  if (!options?.refresh) {
    const cached = cache.getBuckets(conn.id);

    if (cached) return cached;
  }

  // SAFETY: allowedBuckets is persisted as a JSON-serialized string[] by connections routes.
  const allowed: string[] | null = conn.allowedBuckets
    ? (JSON.parse(conn.allowedBuckets) as string[])
    : null;

  const client = clientPool.getClient(conn);
  let buckets: CachedBucketInfo[];

  try {
    const res = await client.send(new ListBucketsCommand({}));
    buckets = (res.Buckets ?? [])
      .filter((b): b is { Name: string; CreationDate?: Date } => Boolean(b.Name))
      .map((b) => ({
        name: b.Name,
        creationDate: b.CreationDate?.toISOString(),
      }));

    if (allowed && allowed.length > 0) {
      const allowedSet = new Set(allowed);
      buckets = buckets.filter((b) => allowedSet.has(b.name));
    }
  } catch (err) {
    if (isAccessDeniedError(err) && allowed && allowed.length > 0) {
      buckets = allowed.map((name) => ({ name }));
    } else {
      throw err;
    }
  }

  cache.setBuckets(conn.id, buckets);

  return buckets;
}

export async function createBucketForConnection(
  db: KovaDb,
  conn: FullConnectionRow,
  clientPool: S3ClientPool,
  cache: StorageCache,
  input: {
    bucket: string;
    configureCors: boolean;
    baseUrl: string;
  },
): Promise<{ bucket: string; corsApplied: boolean; corsWarning?: string }> {
  const client = clientPool.getClient(conn);
  // SAFETY: connections.provider is validated against ProviderKind on insert/update.
  const provider = conn.provider as ProviderKind;

  // AWS S3 rejects LocationConstraint when region === 'us-east-1';
  // Cloudflare R2 uses region: 'auto' and omits LocationConstraint.
  const shouldSetLocation = provider === "aws-s3" && conn.region && conn.region !== "us-east-1";

  const createBucketInput: ConstructorParameters<typeof CreateBucketCommand>[0] = {
    Bucket: input.bucket,
  };

  if (shouldSetLocation) {
    // SAFETY: AWS S3 LocationConstraint accepts standard AWS region identifiers.
    const locationConstraint = conn.region as BucketLocationConstraint;
    createBucketInput.CreateBucketConfiguration = {
      LocationConstraint: locationConstraint,
    };
  }

  try {
    await client.send(new CreateBucketCommand(createBucketInput));
  } catch (err) {
    // Runtime self-learning: cache createBuckets: "no" on 403 AccessDenied
    if (isAccessDeniedError(err)) {
      // SAFETY: capabilitiesJson is persisted as a JSON-serialized ConnectionCapabilities object.
      const existingCaps: ConnectionCapabilities = conn.capabilitiesJson
        ? (JSON.parse(conn.capabilitiesJson) as ConnectionCapabilities)
        : {
            listBuckets: true,
            readObjects: true,
            manageCors: false,
            createBuckets: "no",
            scopedKey: false,
          };

      existingCaps.createBuckets = "no";
      await db
        .update(connections)
        .set({
          capabilitiesJson: JSON.stringify(existingCaps),
          updatedAt: Date.now(),
        })
        .where(eq(connections.id, conn.id));
    }

    throw normalizeS3Error(err, { provider, operation: "createBucket" });
  }

  // Record positive self-learning if previously unknown
  if (conn.capabilitiesJson) {
    try {
      // SAFETY: capabilitiesJson is persisted as a JSON-serialized ConnectionCapabilities object.
      const caps = JSON.parse(conn.capabilitiesJson) as ConnectionCapabilities;

      if (caps.createBuckets !== "yes") {
        caps.createBuckets = "yes";
        await db
          .update(connections)
          .set({
            capabilitiesJson: JSON.stringify(caps),
            updatedAt: Date.now(),
          })
          .where(eq(connections.id, conn.id));
      }
    } catch {
      // Ignore malformed legacy JSON
    }
  }

  let corsApplied = false;
  let corsWarning: string | undefined;

  if (input.configureCors) {
    try {
      await client.send(
        new PutBucketCorsCommand({
          Bucket: input.bucket,
          CORSConfiguration: {
            CORSRules: buildRecommendedCorsRules(input.baseUrl),
          },
        }),
      );
      corsApplied = true;
    } catch (err) {
      const info = normalizeS3Error(err, { provider, operation: "cors" });

      if (isNotImplementedError(err)) {
        corsWarning =
          provider === "minio"
            ? "Bucket created. Open-source MinIO configures CORS globally via MINIO_API_CORS_ALLOW_ORIGIN rather than per bucket."
            : info.hint
              ? `Bucket created. ${info.hint}`
              : "Bucket created, but this provider does not support per-bucket S3 CORS APIs.";
      } else {
        corsWarning = `Bucket created, but CORS setup failed: ${info.message}`;
      }
    }
  }

  cache.invalidateBuckets(conn.id);

  return { bucket: input.bucket, corsApplied, corsWarning };
}

export async function deleteBucketForConnection(
  conn: FullConnectionRow,
  clientPool: S3ClientPool,
  cache: StorageCache,
  bucket: string,
): Promise<void> {
  const client = clientPool.getClient(conn);
  await client.send(new DeleteBucketCommand({ Bucket: bucket }));
  cache.invalidateBuckets(conn.id);
  cache.invalidateBucketObjects(conn.id, bucket);
}

export async function getBucketCorsRules(
  conn: FullConnectionRow,
  clientPool: S3ClientPool,
  bucket: string,
  baseUrl: string,
): Promise<{
  rules: CORSRule[];
  configured: boolean;
  recommended: CORSRule[];
}> {
  const client = clientPool.getClient(conn);
  const recommended = buildRecommendedCorsRules(baseUrl);

  try {
    const res = await client.send(new GetBucketCorsCommand({ Bucket: bucket }));
    const rules = res.CORSRules ?? [];

    return { rules, configured: rules.length > 0, recommended };
  } catch (err) {
    const info = extractS3ErrorInfo(err);

    if (info.code === "NoSuchCORSConfiguration" || info.status === 404) {
      return { rules: [], configured: false, recommended };
    }

    throw err;
  }
}

export async function applyBucketCorsRules(
  conn: FullConnectionRow,
  clientPool: S3ClientPool,
  bucket: string,
  origins: string[],
): Promise<CORSRule[]> {
  const client = clientPool.getClient(conn);

  const rules: CORSRule[] = [
    {
      AllowedHeaders: ["*"],
      AllowedMethods: ["GET", "PUT", "POST", "DELETE", "HEAD"],
      AllowedOrigins: origins,
      ExposeHeaders: ["ETag", "Content-Length", "Content-Type", "x-amz-request-id"],
      MaxAgeSeconds: 3600,
    },
  ];

  await client.send(
    new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: { CORSRules: rules },
    }),
  );

  return rules;
}

export async function cleanupIncompleteMultipartUploads(
  conn: FullConnectionRow,
  clientPool: S3ClientPool,
  bucket: string,
  olderThanHours = 0,
): Promise<{ aborted: number; failed: number }> {
  const client = clientPool.getClient(conn);
  const cutoff = olderThanHours > 0 ? Date.now() - olderThanHours * 3600_000 : null;
  let aborted = 0;
  let failed = 0;
  let keyMarker: string | undefined;
  let uploadIdMarker: string | undefined;

  do {
    const res = await client.send(
      new ListMultipartUploadsCommand({
        Bucket: bucket,
        KeyMarker: keyMarker,
        UploadIdMarker: uploadIdMarker,
      }),
    );

    for (const upload of res.Uploads ?? []) {
      if (!upload.Key || !upload.UploadId) continue;

      if (cutoff && upload.Initiated && upload.Initiated.getTime() > cutoff) {
        continue;
      }

      try {
        await client.send(
          new AbortMultipartUploadCommand({
            Bucket: bucket,
            Key: upload.Key,
            UploadId: upload.UploadId,
          }),
        );
        aborted++;
      } catch {
        failed++;
      }
    }

    if (res.IsTruncated) {
      keyMarker = res.NextKeyMarker;
      uploadIdMarker = res.NextUploadIdMarker;
    } else {
      break;
    }
  } while (keyMarker || uploadIdMarker);

  return { aborted, failed };
}
