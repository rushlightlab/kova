import { ulid } from "ulidx";
import type { ActivityCategory } from "@kova/shared";
import type { KovaDb } from "../db/client";
import { activityLogs } from "../db/schema";

export type AuditMetadataValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | AuditMetadataValue[]
  | { [key: string]: AuditMetadataValue };

export interface AuditMetadata {
  [key: string]: AuditMetadataValue;
}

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

const SAFE_METADATA_KEYS = new Set([
  "token_id",
  "password_protected",
  "must_change_password",
  "webhook_configured",
]);

const SECRET_KEY_SUBSTRINGS = [
  "secret",
  "password",
  "token",
  "authorization",
  "signature",
  "credential",
  "privatekey",
  "apikey",
  "cookie",
];

function isSensitiveKey(rawKey: string): boolean {
  const lower = rawKey.toLowerCase();

  if (SAFE_METADATA_KEYS.has(lower)) return false;

  if (REDACTED_KEYS.has(lower)) return true;

  const compact = lower.replace(/[_-]/g, "");

  return SECRET_KEY_SUBSTRINGS.some((sub) => compact.includes(sub));
}

function isMetadataRecord(val: AuditMetadataValue): val is AuditMetadata {
  return val !== null && val !== undefined && !Array.isArray(val) && Object(val) === val;
}

/**
 * Recursively strips secrets, passwords, tokens, and presigned query signatures
 * before writing audit metadata to SQLite.
 */
export function redactMetadata(value: AuditMetadataValue): AuditMetadataValue {
  if (value === null || value === undefined) return value;

  if (Array.isArray(value)) {
    return value.map(redactMetadata);
  }

  if (isMetadataRecord(value)) {
    const out: AuditMetadata = {};

    for (const [k, v] of Object.entries(value)) {
      if (isSensitiveKey(k)) {
        out[k] = "[redacted]";
      } else {
        out[k] = redactMetadata(v);
      }
    }

    return out;
  }

  if (String(value) === value && value.includes("X-Amz-Signature=")) {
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
  metadata?: AuditMetadata;
}

export type ActivityRow = typeof activityLogs.$inferSelect;

export type ActivityListener = (row: ActivityRow) => void;

const activityListeners = new WeakMap<KovaDb, ActivityListener>();

/**
 * Subscribes one in-process listener (the webhook dispatcher) to rows written
 * through `recordActivity` for this database. Pass `null` to unsubscribe.
 */
export function setActivityListener(db: KovaDb, listener: ActivityListener | null): void {
  if (listener) {
    activityListeners.set(db, listener);
  } else {
    activityListeners.delete(db);
  }
}

/**
 * Append-only audit log writer with denormalized actor/connection snapshots.
 */
export async function recordActivity(db: KovaDb, event: ActivityEventInput): Promise<string> {
  const id = ulid();
  const safeMetadata = redactMetadata(event.metadata ?? {});

  const row: ActivityRow = {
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
  };

  await db.insert(activityLogs).values(row);

  const listener = activityListeners.get(db);

  if (listener) {
    try {
      listener(row);
    } catch (err) {
      console.error("[kova] Activity listener failed:", err);
    }
  }

  return id;
}
