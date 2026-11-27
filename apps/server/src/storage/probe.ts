import {
  GetBucketCorsCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  type S3Client,
} from "@aws-sdk/client-s3";
import type { ConnectionCapabilities, ProviderKind } from "@kova/shared";
import { extractS3ErrorInfo, isAccessDeniedError, normalizeS3Error } from "./errors";

export interface ProbeResult {
  ok: boolean;
  latencyMs: number;
  capabilities: ConnectionCapabilities;
  discoveredBuckets: string[];
  corsConfigured: boolean | null;
  error?: {
    code: string;
    message: string;
    hint?: string;
  };
}

/**
 * Non-destructive API key capability probe:
 * 1. `ListBuckets` (detects account-level vs bucket-scoped keys)
 * 2. `ListObjectsV2(MaxKeys: 1)` on the first discovered or allowed bucket
 * 3. `GetBucketCors` on that bucket (detects CORS read/manage ability)
 *
 * Never creates or deletes dummy buckets during probe.
 */
export async function probeConnectionCapabilities(
  client: S3Client,
  options: {
    provider: ProviderKind;
    allowedBuckets?: string[] | null;
  },
): Promise<ProbeResult> {
  const started = Date.now();

  const capabilities: ConnectionCapabilities = {
    listBuckets: false,
    readObjects: false,
    manageCors: false,
    createBuckets: "unknown",
    scopedKey: false,
  };

  let discoveredBuckets: string[] = [];
  let corsConfigured: boolean | null = null;

  // Step 1: ListBuckets
  try {
    const res = await client.send(new ListBucketsCommand({}));
    capabilities.listBuckets = true;
    capabilities.scopedKey = false;
    discoveredBuckets = (res.Buckets ?? [])
      .map((b) => b.Name)
      .filter((n): n is string => Boolean(n));
  } catch (err) {
    if (isAccessDeniedError(err)) {
      capabilities.listBuckets = false;
      capabilities.scopedKey = true;
      capabilities.createBuckets = "no";
      discoveredBuckets = [...(options.allowedBuckets ?? [])];

      if (discoveredBuckets.length === 0) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          capabilities,
          discoveredBuckets: [],
          corsConfigured: null,
          error: {
            code: "SCOPED_KEY_NO_BUCKETS",
            message:
              "ListBuckets returned 403 AccessDenied (bucket-scoped key). Add one or more allowed bucket names to connect.",
            hint: "Many Cloudflare R2 and Backblaze B2 keys are scoped to specific buckets. Enter the bucket name(s) in Allowed Buckets.",
          },
        };
      }
    } else {
      const normalized = normalizeS3Error(err, { provider: options.provider });

      return {
        ok: false,
        latencyMs: Date.now() - started,
        capabilities,
        discoveredBuckets: [],
        corsConfigured: null,
        error: {
          code: normalized.code,
          message: normalized.message,
          hint: normalized.hint,
        },
      };
    }
  }

  // Filter discovered buckets by allowedBuckets if configured
  const targetBuckets =
    options.allowedBuckets && options.allowedBuckets.length > 0
      ? options.allowedBuckets
      : discoveredBuckets;

  const sampleBucket = targetBuckets[0];

  // Step 2: ListObjectsV2(MaxKeys: 1)
  if (sampleBucket) {
    try {
      await client.send(new ListObjectsV2Command({ Bucket: sampleBucket, MaxKeys: 1 }));
      capabilities.readObjects = true;
    } catch (err) {
      if (!isAccessDeniedError(err)) {
        const normalized = normalizeS3Error(err, { provider: options.provider });

        return {
          ok: false,
          latencyMs: Date.now() - started,
          capabilities,
          discoveredBuckets: targetBuckets,
          corsConfigured: null,
          error: {
            code: normalized.code,
            message: normalized.message,
            hint: normalized.hint,
          },
        };
      }

      capabilities.readObjects = false;
    }

    // Step 3: GetBucketCors
    try {
      const corsRes = await client.send(new GetBucketCorsCommand({ Bucket: sampleBucket }));
      capabilities.manageCors = true;
      corsConfigured = (corsRes.CORSRules?.length ?? 0) > 0;
    } catch (err) {
      const info = extractS3ErrorInfo(err);

      if (info.code === "NoSuchCORSConfiguration" || info.status === 404) {
        capabilities.manageCors = true;
        corsConfigured = false;
      } else {
        capabilities.manageCors = false;
        corsConfigured = null;
      }
    }
  } else {
    // Account has 0 buckets yet, but ListBuckets succeeded
    capabilities.readObjects = true;
  }

  return {
    ok: capabilities.listBuckets || capabilities.readObjects,
    latencyMs: Date.now() - started,
    capabilities,
    discoveredBuckets: targetBuckets,
    corsConfigured,
  };
}
