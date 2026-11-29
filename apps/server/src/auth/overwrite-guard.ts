import type { S3Client } from "@aws-sdk/client-s3";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { KovaDb } from "../db/client";
import { normalizeS3Error } from "../storage/errors";
import { objectExists } from "../storage/object-exists";
import type { AuthUser } from "./middleware";
import { hasScopePermission } from "./rbac-check";

export interface OverwriteDenial {
  status: ContentfulStatusCode;
  error: string;
  code: string;
}

/**
 * `objects:upload` may only create new keys; replacing an existing object needs
 * `objects:edit`. Returns `null` when the write may proceed. Users holding edit skip the HEAD.
 * An inconclusive HEAD (anything but 404) denies rather than risk a silent overwrite.
 */
export async function checkOverwriteAllowed(
  db: KovaDb,
  user: Pick<AuthUser, "id" | "role">,
  client: S3Client,
  target: { connectionId: string; bucket: string; key: string },
): Promise<OverwriteDenial | null> {
  const canEdit = await hasScopePermission(db, user, { ...target, permission: "objects:edit" });

  if (canEdit) return null;

  try {
    if (!(await objectExists(client, target.bucket, target.key))) return null;
  } catch (err) {
    const normalized = normalizeS3Error(err);

    return { status: normalized.status, error: normalized.message, code: normalized.code };
  }

  return {
    status: 403,
    error: "A file with this name already exists. Replacing it requires edit permission.",
    code: "OVERWRITE_FORBIDDEN",
  };
}
