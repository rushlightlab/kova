import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { ProviderKind } from "@kova/shared";

export interface S3ErrorInfo {
  status: number;
  code: string;
  message: string;
}

export interface NormalizedS3Error {
  status: ContentfulStatusCode;
  code: string;
  message: string;
  hint?: string;
}

const s3ErrorLikeSchema = z.object({
  name: z.string().optional(),
  Code: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  $metadata: z
    .object({
      httpStatusCode: z.number().optional(),
    })
    .optional(),
});

function toHttpErrorStatus(status: number): ContentfulStatusCode {
  switch (status) {
    case 400:
    case 401:
    case 403:
    case 404:
    case 409:
    case 412:
    case 413:
    case 429:
    case 500:
    case 501:
    case 502:
    case 503:
    case 504:
      return status;
    default:
      return status >= 400 && status < 500 ? 400 : 502;
  }
}

const normalizedS3ErrorSchema = z.object({
  status: z.number(),
  code: z.string(),
  message: z.string(),
  hint: z.string().optional(),
});

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary S3 error parser
export function extractS3ErrorInfo(err: unknown): S3ErrorInfo {
  const parsed = s3ErrorLikeSchema.safeParse(err);

  if (parsed.success) {
    const e = parsed.data;
    const status = e.$metadata?.httpStatusCode ?? 500;
    const code = e.Code ?? e.code ?? e.name ?? "S3Error";
    const message = e.message ?? "S3 request failed";

    return { status, code, message };
  }

  return {
    status: 500,
    code: "S3Error",
    message: err instanceof Error ? err.message : String(err),
  };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary S3 error predicate
export function isAccessDeniedError(err: unknown): boolean {
  const info = extractS3ErrorInfo(err);

  return (
    info.status === 403 ||
    info.code === "AccessDenied" ||
    info.code === "Forbidden" ||
    info.code === "InvalidAccessKeyId" ||
    info.code === "SignatureDoesNotMatch"
  );
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary S3 error predicate
export function isNotImplementedError(err: unknown): boolean {
  const info = extractS3ErrorInfo(err);

  return info.status === 501 || info.code === "NotImplemented";
}

export function normalizeS3Error(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary S3 error normalizer
  err: unknown,
  context?: { provider?: ProviderKind; operation?: "createBucket" | "cors" | "general" },
): NormalizedS3Error {
  const alreadyNormalized = normalizedS3ErrorSchema.safeParse(err);

  if (alreadyNormalized.success) {
    return {
      status: toHttpErrorStatus(alreadyNormalized.data.status),
      code: alreadyNormalized.data.code,
      message: alreadyNormalized.data.message,
      hint: alreadyNormalized.data.hint,
    };
  }

  const { status, code, message } = extractS3ErrorInfo(err);
  let hint: string | undefined;

  if (context?.operation === "createBucket" && (status === 403 || code === "AccessDenied")) {
    switch (context.provider) {
      case "cloudflare-r2":
        hint =
          "Cloudflare R2 requires an Admin Read & Write API token to create buckets (Object Read & Write tokens cannot create buckets).";
        break;
      case "backblaze-b2":
        hint =
          "Backblaze B2 bucket-scoped application keys cannot create buckets. Use a Master or All-Buckets key with writeBuckets capability.";
        break;
      case "garage":
        hint =
          "Garage keys cannot create buckets over S3 by default. Create the bucket with `garage bucket create` or enable create_bucket permission on the key.";
        break;
      case "aws-s3":
        hint = "Your IAM principal is missing the s3:CreateBucket permission.";
        break;
      default:
        hint = "This API key does not have permission to create buckets on the storage provider.";
        break;
    }
  } else if (context?.operation === "cors" && (status === 501 || code === "NotImplemented")) {
    hint =
      context.provider === "minio"
        ? "Open-source MinIO does not implement per-bucket S3 CORS APIs. Configure CORS globally via MINIO_API_CORS_ALLOW_ORIGIN (defaults to *), or enable Proxy fallback on this connection."
        : "This storage provider does not implement per-bucket S3 CORS APIs. Configure CORS on your storage server or enable Proxy fallback on this connection.";
  } else if (code === "NoSuchCORSConfiguration") {
    hint = "No CORS configuration is currently set on this bucket.";
  }

  return {
    status: toHttpErrorStatus(status),
    code,
    message,
    hint,
  };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary S3 error predicate
export function isNotFoundError(err: unknown): boolean {
  const info = extractS3ErrorInfo(err);

  return info.status === 404 || info.code === "NotFound" || info.code === "NoSuchKey";
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary S3 error predicate
export function isPreconditionFailedError(err: unknown): boolean {
  const info = extractS3ErrorInfo(err);

  return info.status === 412 || info.code === "PreconditionFailed";
}
