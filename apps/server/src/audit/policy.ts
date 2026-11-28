import { lt } from "drizzle-orm";
import type { AuditPolicy } from "@kova/shared";
import type { KovaDb } from "../db/client";
import { activityLogs, appSettings } from "../db/schema";

export const DEFAULT_AUDIT_POLICY: AuditPolicy = {
  retentionDays: 90,
  trackDirectDownloads: false,
  webhookUrl: null,
};

interface CachedAuditPolicy {
  value: AuditPolicy;
  expiresAt: number;
}

const AUDIT_POLICY_TTL_MS = 30_000;
const auditPolicyCache = new WeakMap<KovaDb, CachedAuditPolicy>();

export function invalidateAuditPolicyCache(db: KovaDb): void {
  auditPolicyCache.delete(db);
}

export async function getAuditPolicy(db: KovaDb): Promise<AuditPolicy> {
  const now = Date.now();
  const cached = auditPolicyCache.get(db);

  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const value = await loadAuditPolicy(db);
  auditPolicyCache.set(db, { value, expiresAt: now + AUDIT_POLICY_TTL_MS });

  return value;
}

async function loadAuditPolicy(db: KovaDb): Promise<AuditPolicy> {
  const rows = await db.select().from(appSettings);
  const map = new Map(rows.map((r) => [r.key, r.valueJson]));
  const retentionRaw = map.get("activity.retention_days");
  const trackRaw = map.get("activity.track_direct_downloads");
  const webhookRaw = map.get("activity.webhook_url");

  return {
    retentionDays: retentionRaw
      ? Number(JSON.parse(retentionRaw))
      : DEFAULT_AUDIT_POLICY.retentionDays,
    trackDirectDownloads: trackRaw
      ? Boolean(JSON.parse(trackRaw))
      : DEFAULT_AUDIT_POLICY.trackDirectDownloads,
    // SAFETY: audit.webhookUrl is persisted as JSON-serialized string | null.
    webhookUrl: webhookRaw
      ? (JSON.parse(webhookRaw) as string | null)
      : DEFAULT_AUDIT_POLICY.webhookUrl,
  };
}

/**
 * Deletes audit log entries older than the configured retention period.
 */
export async function pruneExpiredActivityLogs(db: KovaDb): Promise<void> {
  const policy = await getAuditPolicy(db);
  const cutoff = Date.now() - policy.retentionDays * 24 * 3600_000;

  await db.delete(activityLogs).where(lt(activityLogs.createdAt, cutoff));
}
