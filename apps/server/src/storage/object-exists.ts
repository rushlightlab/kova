import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { isNotFoundError } from "./errors";

/**
 * Returns whether `key` exists via `HeadObject`. A 404 means "absent"; any other
 * provider error is rethrown so callers never treat an unknown state as "absent".
 */
export async function objectExists(
  client: S3Client,
  bucket: string,
  key: string,
): Promise<boolean> {
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));

    return true;
  } catch (err) {
    if (isNotFoundError(err)) return false;

    throw err;
  }
}
