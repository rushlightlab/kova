export const PROVIDER_KINDS = [
  "aws-s3",
  "cloudflare-r2",
  "backblaze-b2",
  "minio",
  "garage",
  "rustfs",
  "digitalocean-spaces",
  "wasabi",
  "hetzner",
  "custom",
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export interface ProviderPreset {
  kind: ProviderKind;
  label: string;
  defaultRegion: string;
  forcePathStyle: boolean;
  supportsListBuckets: boolean;
  supportsStorageClasses: boolean;
  /** Critical for R2, B2, MinIO with AWS SDK v3 >= 3.729 */
  requestChecksumCalculation: "WHEN_REQUIRED" | "WHEN_SUPPORTED";
  /** Open-source MinIO configures CORS globally via MINIO_API_CORS_ALLOW_ORIGIN rather than per-bucket S3 CORS APIs. */
  supportsBucketCorsApi: boolean;
  endpointTemplate?: string;
}

export const PROVIDER_PRESETS: Record<ProviderKind, ProviderPreset> = {
  "aws-s3": {
    kind: "aws-s3",
    label: "AWS S3",
    defaultRegion: "us-east-1",
    forcePathStyle: false,
    supportsListBuckets: true,
    supportsStorageClasses: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
  },
  "cloudflare-r2": {
    kind: "cloudflare-r2",
    label: "Cloudflare R2",
    defaultRegion: "auto",
    forcePathStyle: false,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
    endpointTemplate: "https://<account_id>.r2.cloudflarestorage.com",
  },
  "backblaze-b2": {
    kind: "backblaze-b2",
    label: "Backblaze B2",
    defaultRegion: "us-west-004",
    forcePathStyle: false,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
    endpointTemplate: "https://s3.<region>.backblazeb2.com",
  },
  minio: {
    kind: "minio",
    label: "MinIO",
    defaultRegion: "us-east-1",
    forcePathStyle: true,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: false,
    endpointTemplate: "http://localhost:9000",
  },
  garage: {
    kind: "garage",
    label: "Garage",
    defaultRegion: "garage",
    forcePathStyle: true,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
    endpointTemplate: "http://localhost:3900",
  },
  rustfs: {
    kind: "rustfs",
    label: "RustFS",
    defaultRegion: "us-east-1",
    forcePathStyle: true,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
    endpointTemplate: "http://localhost:9000",
  },
  "digitalocean-spaces": {
    kind: "digitalocean-spaces",
    label: "DigitalOcean Spaces",
    defaultRegion: "nyc3",
    forcePathStyle: false,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
    endpointTemplate: "https://<region>.digitaloceanspaces.com",
  },
  wasabi: {
    kind: "wasabi",
    label: "Wasabi",
    defaultRegion: "us-east-1",
    forcePathStyle: false,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
    endpointTemplate: "https://s3.<region>.wasabisys.com",
  },
  hetzner: {
    kind: "hetzner",
    label: "Hetzner Object Storage",
    defaultRegion: "fsn1",
    forcePathStyle: false,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
    endpointTemplate: "https://<region>.your-objectstorage.com",
  },
  custom: {
    kind: "custom",
    label: "Custom S3 Endpoint",
    defaultRegion: "us-east-1",
    forcePathStyle: true,
    supportsListBuckets: true,
    supportsStorageClasses: false,
    requestChecksumCalculation: "WHEN_REQUIRED",
    supportsBucketCorsApi: true,
    endpointTemplate: "https://s3.example.com",
  },
};

export const ICON_KINDS = ["monogram", "lucide", "image"] as const;

export type IconKind = (typeof ICON_KINDS)[number];

export const ICON_COLORS = ["concrete", "signal", "ink", "emerald", "sky", "amber"] as const;

export type IconColor = (typeof ICON_COLORS)[number];

/**
 * Validates DNS-compliant S3 bucket names without pulling Zod into client UI bundles.
 */
export function validateBucketName(name: string): string | null {
  if (name.length < 3) return "Bucket name must be at least 3 characters";

  if (name.length > 63) return "Bucket name must be at most 63 characters";

  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name)) {
    return "Use lowercase letters, numbers, and hyphens (no leading/trailing hyphens)";
  }

  return null;
}
