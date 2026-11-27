import type { ProviderKind } from "@kova/shared";

export interface NormalizedS3Error {
  status: number;
  code: string;
  message: string;
  hint?: string;
}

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

export function extractS3ErrorInfo(err: unknown): {
  status: number;
  code: string;
  message: string;
} {
  if (err && typeof err === "object") {
    const e = err as {
      name?: string;
      Code?: string;
      code?: string;
      message?: string;
      $metadata?: { httpStatusCode?: number };
    };
    const status = e.$metadata?.httpStatusCode ?? 500;
    const code = e.Code ?? e.code ?? e.name ?? "S3Error";
    const message = e.message ?? "S3 request failed";
    return { status, code, message };
  }
  return {
    status: 500,
    code: "S3Error",
    message: String(err),
  };
}

export function normalizeS3Error(
  err: unknown,
  context?: { provider?: ProviderKind; operation?: "createBucket" | "cors" | "general" },
): NormalizedS3Error {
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
      case "aws-s3":
        hint = "Your IAM principal is missing the s3:CreateBucket permission.";
        break;
      default:
        hint = "This API key does not have permission to create buckets on the storage provider.";
        break;
    }
  } else if (code === "NoSuchCORSConfiguration") {
    hint = "No CORS configuration is currently set on this bucket.";
  }

  return {
    status: status >= 400 && status < 600 ? status : 502,
    code,
    message,
    hint,
  };
}
