import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { PROVIDER_PRESETS, type ProviderKind } from "@kova/shared";
import type { SecretCrypto } from "../crypto/aes";
import { metrics } from "../observability/metrics";
import { extractS3ErrorInfo } from "./errors";

export interface ConnectionRecordForClient {
  id: string;
  provider: string;
  endpoint: string | null;
  region: string;
  forcePathStyle: boolean;
  accessKeyEnc: string;
  secretKeyEnc: string;
  updatedAt: number;
}

export type S3ClientFactory = (config: S3ClientConfig) => S3Client;

interface PoolEntry {
  client: S3Client;
  updatedAt: number;
}

/** Counts failed S3 calls by command and error code for `/api/metrics`. */
function instrumentS3Client(client: S3Client): S3Client {
  client.middlewareStack.add(
    (next, context) => async (args) => {
      try {
        return await next(args);
      } catch (err) {
        const info = extractS3ErrorInfo(err);
        metrics.recordS3Error(context.commandName ?? "unknown", info.code || "unknown");
        throw err;
      }
    },
    { step: "initialize", name: "kovaS3ErrorMetrics", override: true },
  );

  return client;
}

/**
 * Per-connection cached S3Client pool so HTTP keep-alive sockets are reused
 * across requests and cleanly torn down on config update or server shutdown.
 */
export class S3ClientPool {
  private readonly pool = new Map<string, PoolEntry>();
  private readonly clientFactory: S3ClientFactory;

  constructor(
    private readonly crypto: SecretCrypto,
    clientFactory?: S3ClientFactory,
  ) {
    const factory = clientFactory ?? ((cfg) => new S3Client(cfg));
    this.clientFactory = (cfg) => instrumentS3Client(factory(cfg));
  }

  buildConfig(conn: {
    provider: ProviderKind;
    endpoint?: string | null;
    region?: string | null;
    forcePathStyle?: boolean;
    accessKeyId: string;
    secretAccessKey: string;
  }): S3ClientConfig {
    const preset = PROVIDER_PRESETS[conn.provider] ?? PROVIDER_PRESETS.custom;
    const region = conn.region?.trim() || preset.defaultRegion;
    const forcePathStyle = conn.forcePathStyle ?? preset.forcePathStyle;

    return {
      region,
      endpoint: conn.endpoint?.trim() || undefined,
      forcePathStyle,
      // Critical for Cloudflare R2, Backblaze B2, MinIO, Garage, RustFS on AWS SDK v3 >= 3.729
      requestChecksumCalculation: preset.requestChecksumCalculation,
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: conn.accessKeyId,
        secretAccessKey: conn.secretAccessKey,
      },
    };
  }

  /**
   * Creates an uncached temporary client (used for testing draft connections).
   */
  createEphemeral(conn: {
    provider: ProviderKind;
    endpoint?: string | null;
    region?: string | null;
    forcePathStyle?: boolean;
    accessKeyId: string;
    secretAccessKey: string;
  }): S3Client {
    return this.clientFactory(this.buildConfig(conn));
  }

  getClient(conn: ConnectionRecordForClient): S3Client {
    const existing = this.pool.get(conn.id);

    if (existing && existing.updatedAt === conn.updatedAt) {
      return existing.client;
    }

    if (existing) {
      existing.client.destroy();
      this.pool.delete(conn.id);
    }

    const accessKeyId = this.crypto.decrypt(conn.accessKeyEnc).plaintext;
    const secretAccessKey = this.crypto.decrypt(conn.secretKeyEnc).plaintext;

    // SAFETY: connections.provider is validated against ProviderKind on insert/update.
    const provider = conn.provider as ProviderKind;

    const client = this.clientFactory(
      this.buildConfig({
        provider,
        endpoint: conn.endpoint,
        region: conn.region,
        forcePathStyle: conn.forcePathStyle,
        accessKeyId,
        secretAccessKey,
      }),
    );

    this.pool.set(conn.id, { client, updatedAt: conn.updatedAt });

    return client;
  }

  invalidate(connectionId: string): void {
    const existing = this.pool.get(connectionId);

    if (existing) {
      existing.client.destroy();
      this.pool.delete(connectionId);
    }
  }

  destroyAll(): void {
    for (const entry of this.pool.values()) {
      entry.client.destroy();
    }

    this.pool.clear();
  }
}
