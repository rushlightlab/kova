import type { ConnectionDto } from "@/lib/api";

const RCLONE_PROVIDERS = new Map<string, string>([
  ["aws-s3", "AWS"],
  ["cloudflare-r2", "Cloudflare"],
  ["minio", "Minio"],
  ["wasabi", "Wasabi"],
  ["digitalocean-spaces", "DigitalOcean"],
  ["hetzner", "Hetzner"],
]);

/** POSIX single-quote escaping safe for pasting into sh/bash/zsh. */
export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9._/:=-]+$/.test(value)) return value;

  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * rclone connection strings split parameters on `,` and values on `:`, so values
 * with those characters (every `https://...` endpoint) must be quoted. The
 * whole remote is then shell-quoted, leaving these inner double quotes intact.
 */
function rcloneParamValue(value: string): string {
  if (!/[:,]/.test(value)) return value;

  return `"${value.replace(/"/g, '""')}"`;
}

function targetDirName(bucket: string, prefix: string): string {
  const folder = prefix.replace(/\/+$/, "").split("/").pop();

  return folder || bucket;
}

/**
 * Generates a credential-free `rclone copy` command using `env_auth=true` so the
 * user supplies `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` locally.
 */
export function buildRcloneCopyCommand(
  connection: Pick<ConnectionDto, "provider" | "endpoint" | "region" | "forcePathStyle">,
  bucket: string,
  prefix: string,
): string {
  const provider = RCLONE_PROVIDERS.get(connection.provider) ?? "Other";
  const remoteParts = [`:s3`, `provider=${rcloneParamValue(provider)}`, `env_auth=true`];

  if (connection.region && connection.region !== "auto") {
    remoteParts.push(`region=${rcloneParamValue(connection.region)}`);
  }

  if (connection.endpoint) {
    remoteParts.push(`endpoint=${rcloneParamValue(connection.endpoint.replace(/\/+$/, ""))}`);
  }

  if (connection.forcePathStyle) {
    remoteParts.push("force_path_style=true");
  }

  const remote = `${remoteParts.join(",")}:${bucket}/${prefix}`;
  const dest = `./${targetDirName(bucket, prefix)}`;

  return `rclone copy ${shellQuote(remote)} ${shellQuote(dest)} --progress`;
}

/**
 * Generates a credential-free `aws s3 sync` command for the current bucket or folder.
 */
export function buildAwsS3SyncCommand(
  connection: Pick<ConnectionDto, "endpoint" | "region">,
  bucket: string,
  prefix: string,
): string {
  const parts = ["aws", "s3", "sync"];
  const source = `s3://${bucket}/${prefix}`;
  const dest = `./${targetDirName(bucket, prefix)}`;

  parts.push(shellQuote(source), shellQuote(dest));

  if (connection.endpoint) {
    parts.push("--endpoint-url", shellQuote(connection.endpoint.replace(/\/+$/, "")));
  }

  if (connection.region && connection.region !== "auto") {
    parts.push("--region", shellQuote(connection.region));
  }

  return parts.join(" ");
}
