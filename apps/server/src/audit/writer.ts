import { ulid } from "ulidx";
import type { ActivityCategory } from "@kova/shared";
import type { KovaDb } from "../db/client";
import { activityLogs } from "../db/schema";

const REDACTED_KEYS = new Set([
  "accesskey",
  "accesskeyid",
  "secretkey",
  "secretaccesskey",
  "password",
  "passwordhash",
  "token",
  "sessiontoken",
  "authorization",
  "x-amz-signature",
  "x-amz-credential",
  "x-amz-security-token",
]);

/**
 * Recursively strips secrets, passwords, tokens, and presigned query signatures
 * before writing audit metadata to SQLite.
 */
export function redactMetadata(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    // Strip AWS presigned URL query signatures if a URL ever appears
    if (value.includes("X-Amz-Signature=")) {
      try {
        const u = new URL(value);
        u.search = "";
        return `${u.toString()}?[redacted]`;
      } catch {
        return "[redacted-url]";
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(redactMetadata);
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = "[redacted]";
      } else {
        out[k] = redactMetadata(v);
      }
    }
    return out;
  }
  return value;
}

export interface ActivityEventInput {
  category: ActivityCategory;
  action: string;
  status?: "ok" | "failed";
  actorType: "user" | "share_link" | "system";
  actorId?: string | null;
  actorName: string;
  actorEmail?: string | null;
  connectionId?: string | null;
  connectionName?: string | null;
  bucket?: string | null;
  key?: string | null;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Append-only audit log writer with denormalized actor/connection snapshots.
 */
export async function recordActivity(db: KovaDb, event: ActivityEventInput): Promise<string> {
  const id = ulid();
  const safeMetadata = redactMetadata(event.metadata ?? {});

  await db.insert(activityLogs).values({
    id,
    createdAt: Date.now(),
    category: event.category,
    action: event.action,
    status: event.status ?? "ok",
    actorType: event.actorType,
    actorId: event.actorId ?? null,
    actorName: event.actorName,
    actorEmail: event.actorEmail ?? null,
    connectionId: event.connectionId ?? null,
    connectionName: event.connectionName ?? null,
    bucket: event.bucket ?? null,
    key: event.key ?? null,
    ipAddress: event.ipAddress ?? null,
    metadata: JSON.stringify(safeMetadata),
  });

  return id;
}
