import { z } from "zod";
import { PASSWORD_MIN_LENGTH } from "./password";
import { ICON_COLORS, ICON_KINDS, PROVIDER_KINDS } from "./providers";
import { ACCOUNT_ROLES, SCOPE_PERMISSIONS, isSafeObjectKey, normalizeScopePrefix } from "./rbac";

export const providerKindSchema = z.enum(PROVIDER_KINDS);
export const iconKindSchema = z.enum(ICON_KINDS);
export const iconColorSchema = z.enum(ICON_COLORS);
export const accountRoleSchema = z.enum(ACCOUNT_ROLES);
export const scopePermissionSchema = z.enum(SCOPE_PERMISSIONS);

export const strongPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(128, "Password must be at most 128 characters")
  .refine((v) => v === v.trim(), {
    message: "Password cannot start or end with spaces",
  })
  .refine((v) => /[A-Z]/.test(v), {
    message: "Password must include at least one uppercase letter",
  })
  .refine((v) => /[a-z]/.test(v), {
    message: "Password must include at least one lowercase letter",
  })
  .refine((v) => /\d/.test(v), {
    message: "Password must include at least one number",
  })
  .refine((v) => /[^A-Za-z0-9\s]/.test(v), {
    message: "Password must include at least one symbol",
  });

export const setupAdminSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  email: z.string().trim().email("Valid email is required").max(255),
  password: strongPasswordSchema,
});

export const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(1, "Password is required"),
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Current password is required"),
    newPassword: strongPasswordSchema,
    revokeOtherSessions: z.boolean().default(true),
    revokePasskeys: z.boolean().default(false),
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: "New password must be different from your current password",
    path: ["newPassword"],
  });

export const bucketNameSchema = z
  .string()
  .min(3, "Bucket name must be at least 3 characters")
  .max(63, "Bucket name must be at most 63 characters")
  .regex(
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/,
    "Use lowercase letters, numbers, and hyphens (no leading/trailing hyphens)",
  );

export const connectionCapabilitiesSchema = z.object({
  listBuckets: z.boolean(),
  readObjects: z.boolean(),
  manageCors: z.boolean(),
  createBuckets: z.enum(["yes", "no", "unknown"]),
  scopedKey: z.boolean(),
});

export type ConnectionCapabilities = z.infer<typeof connectionCapabilitiesSchema>;

export const createConnectionSchema = z.object({
  name: z.string().trim().min(1).max(80),
  provider: providerKindSchema,
  iconKind: iconKindSchema.default("monogram"),
  iconValue: z.string().trim().max(64).default(""),
  iconColor: iconColorSchema.default("concrete"),
  endpoint: z.string().trim().url().nullable().optional(),
  region: z.string().trim().min(1).max(64).default("us-east-1"),
  forcePathStyle: z.boolean().default(false),
  proxyMode: z.boolean().default(false),
  publicBaseUrl: z.string().trim().url().nullable().optional(),
  allowedBuckets: z.array(z.string().trim().min(1)).nullable().optional(),
  accessKeyId: z.string().trim().min(1, "Access Key ID is required"),
  secretAccessKey: z.string().min(1, "Secret Access Key is required"),
});

export const scopeRuleInputSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().trim().min(1).nullable().default(null),
  prefix: z
    .string()
    .trim()
    .nullable()
    .default(null)
    .transform((val) => normalizeScopePrefix(val))
    .refine((val) => val === null || isSafeObjectKey(val), {
      message: "Scope prefix contains invalid path characters or segments",
    }),
  permissions: z.array(scopePermissionSchema).min(1),
});

export const createUserSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(255),
  role: accountRoleSchema.default("member"),
  password: strongPasswordSchema,
  mustChangePassword: z.boolean().default(true),
  scopes: z.array(scopeRuleInputSchema).default([]),
});

export const SHARE_MODES = ["download", "upload", "both"] as const;

export type ShareMode = (typeof SHARE_MODES)[number];

export const shareModeSchema = z.enum(SHARE_MODES);

export const SHARE_TARGET_KINDS = ["object", "folder"] as const;

export type ShareTargetKind = (typeof SHARE_TARGET_KINDS)[number];

export const shareTargetKindSchema = z.enum(SHARE_TARGET_KINDS);

/** `system` covers instance-wide events: backups, settings and maintenance purges. */
export const ACTIVITY_CATEGORIES = [
  "object",
  "share",
  "connection",
  "user",
  "auth",
  "system",
] as const;

export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const activityCategorySchema = z.enum(ACTIVITY_CATEGORIES);

export const auditPolicySchema = z.object({
  retentionDays: z.number().int().min(7).max(3650),
  trackDirectDownloads: z.boolean(),
  webhookUrl: z.string().trim().url().nullable(),
});

export type AuditPolicy = z.infer<typeof auditPolicySchema>;

export const BACKUP_SCHEDULES = ["off", "daily", "weekly"] as const;

export type BackupSchedule = (typeof BACKUP_SCHEDULES)[number];

export const backupCopyTargetSchema = z.object({
  connectionId: z.string().min(1),
  bucket: z.string().trim().min(1).max(63),
  prefix: z
    .string()
    .trim()
    .max(512)
    .default("")
    .transform((val) => normalizeScopePrefix(val) ?? "")
    .refine((val) => val === "" || isSafeObjectKey(val), {
      message: "Backup prefix contains invalid path characters or segments",
    }),
});

export const backupSettingsSchema = z.object({
  schedule: z.enum(BACKUP_SCHEDULES),
  /** Hour of day (UTC) the scheduled backup runs; weekly backups run on Sundays. */
  hourUtc: z.number().int().min(0).max(23),
  retentionCount: z.number().int().min(1).max(365),
  copyTarget: backupCopyTargetSchema.nullable(),
});

export type BackupSettings = z.infer<typeof backupSettingsSchema>;
