import { z } from "zod";
import { strongPasswordSchema } from "./password";
import { iconColorSchema, iconKindSchema, providerKindSchema } from "./providers";
import {
  accountRoleSchema,
  isSafeObjectKey,
  normalizeScopePrefix,
  scopePermissionSchema,
} from "./rbac";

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

export const ACTIVITY_CATEGORIES = ["object", "share", "connection", "user", "auth"] as const;

export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const activityCategorySchema = z.enum(ACTIVITY_CATEGORIES);

export const auditPolicySchema = z.object({
  retentionDays: z.number().int().min(7).max(3650),
  trackDirectDownloads: z.boolean(),
  webhookUrl: z.string().trim().url().nullable(),
});

export type AuditPolicy = z.infer<typeof auditPolicySchema>;
