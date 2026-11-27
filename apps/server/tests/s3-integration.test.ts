import { describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { createSecretCrypto } from "../src/crypto/aes";
import { S3ClientPool } from "../src/storage/client-pool";
import { probeConnectionCapabilities } from "../src/storage/probe";

const ENDPOINT = process.env.KOVA_S3_INTEGRATION_ENDPOINT;
const ACCESS_KEY = process.env.KOVA_S3_INTEGRATION_ACCESS_KEY ?? "kovaadmin";
const SECRET_KEY = process.env.KOVA_S3_INTEGRATION_SECRET_KEY ?? "kovaadminpassword";

describe.skipIf(!ENDPOINT)("Live S3 Provider Integration (MinIO / Garage / RustFS)", () => {
  it("probes capabilities, creates bucket, puts/gets/deletes object", async () => {
    const crypto = createSecretCrypto(randomBytes(32).toString("hex"));
    const pool = new S3ClientPool(crypto);

    const client = pool.createEphemeral({
      provider: "minio",
      endpoint: ENDPOINT!,
      region: "us-east-1",
      forcePathStyle: true,
      accessKeyId: ACCESS_KEY,
      secretAccessKey: SECRET_KEY,
    });

    const bucket = `kova-it-${Date.now()}`;

    try {
      const probe = await probeConnectionCapabilities(client, {
        provider: "minio",
      });

      expect(probe.ok).toBe(true);

      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: "hello.txt",
          Body: "hello kova",
          ContentType: "text/plain",
        }),
      );
      const got = await client.send(new GetObjectCommand({ Bucket: bucket, Key: "hello.txt" }));
      const text = await got.Body!.transformToString();
      expect(text).toBe("hello kova");

      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: "hello.txt" }));
      await client.send(new DeleteBucketCommand({ Bucket: bucket }));
    } finally {
      client.destroy();
    }
  });
});
