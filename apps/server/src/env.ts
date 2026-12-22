import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

let loadedDotenv = false;

function loadMonorepoDotenvOnce(): void {
  if (loadedDotenv) return;
  loadedDotenv = true;

  const candidates = [
    resolve(process.cwd(), ".env"),
    resolve(import.meta.dir, "../.env"),
    resolve(import.meta.dir, "../../../.env"),
    resolve(import.meta.dir, "../../../../.env"),
  ];

  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const raw = readFileSync(filePath, "utf8");

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();

      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");

      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();

      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }

      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
}

const booleanEnv = z
  .string()
  .optional()
  .transform((v) => v === "true" || v === "1");

// Like booleanEnv but true unless explicitly "false"/"0"
const booleanEnvDefaultTrue = z
  .string()
  .optional()
  .transform((v) => v === undefined || v === "true" || v === "1");

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  KOVA_ENCRYPTION_KEY: z.string().min(1, "KOVA_ENCRYPTION_KEY is required"),
  KOVA_ENCRYPTION_KEY_PREVIOUS: z.string().optional(),
  KOVA_AUTH_SECRET: z
    .string()
    .min(32, "KOVA_AUTH_SECRET must be at least 32 characters")
    .optional(),
  KOVA_BASE_URL: z.string().url().default("http://localhost:3000"),
  KOVA_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  KOVA_DB_PATH: z.string().default("./data/kova.db"),
  KOVA_BACKUP_DIR: z.string().optional(),
  KOVA_METRICS_TOKEN: z
    .string()
    .min(16, "KOVA_METRICS_TOKEN must be at least 16 characters")
    .optional(),
  /** Structured JSON access log; on unless `false`/`0` (off by default under NODE_ENV=test). */
  KOVA_ACCESS_LOG: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : !(v === "false" || v === "0"))),
  KOVA_TURSO_URL: z.string().url().optional(),
  KOVA_TURSO_AUTH_TOKEN: z.string().optional(),
  KOVA_TRUSTED_PROXIES: z.string().optional(),
  KOVA_CLIENT_IP_HEADER: z.enum(["x-forwarded-for", "cf-connecting-ip"]).optional(),
  KOVA_ALLOW_PRIVATE_ENDPOINTS: booleanEnv,
  KOVA_ADMIN_EMAIL: z.string().email().optional(),
  KOVA_ADMIN_PASSWORD: z.string().optional(),
  KOVA_MAX_UPLOAD_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(4),
  /** Most files one authenticated ZIP download can include (folders expand to their files). */
  KOVA_ZIP_MAX_FILES: z.coerce.number().int().min(1).max(1_000_000).default(100_000),
  /** Most bytes one authenticated ZIP download can include; 0 means no aggregate size cap. */
  KOVA_ZIP_MAX_BYTES: z.coerce.number().int().min(0).default(0),
  KOVA_OIDC_ISSUER: z.string().url().optional(),
  KOVA_OIDC_CLIENT_ID: z.string().optional(),
  KOVA_OIDC_CLIENT_SECRET: z.string().optional(),
  KOVA_OIDC_NAME: z.string().default("OIDC / SSO"),
  KOVA_OIDC_AUTO_PROVISION: booleanEnv,
  KOVA_OIDC_ALLOW_IMPLICIT_LINKING: booleanEnvDefaultTrue,
});

export type KovaEnv = z.infer<typeof envSchema>;

let cachedEnv: KovaEnv | null = null;

export function getEnv(source: Record<string, string | undefined> = process.env): KovaEnv {
  if (source === process.env) {
    loadMonorepoDotenvOnce();

    if (cachedEnv) return cachedEnv;
  }

  const normalized: Record<string, string | undefined> = {};

  for (const [k, v] of Object.entries(source)) {
    normalized[k] = v === "" ? undefined : v;
  }

  const parsed = envSchema.safeParse(normalized);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");

    throw new Error(`Invalid Kova environment configuration:\n${details}`);
  }

  if (source === process.env) {
    cachedEnv = parsed.data;
  }

  return parsed.data;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}

export function isOidcEnabled(env: KovaEnv): boolean {
  return Boolean(env.KOVA_OIDC_ISSUER && env.KOVA_OIDC_CLIENT_ID && env.KOVA_OIDC_CLIENT_SECRET);
}
