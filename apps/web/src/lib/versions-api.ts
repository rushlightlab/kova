import { apiFetch } from "@/lib/api";

export type VersioningStatus = "enabled" | "suspended" | "disabled" | "unavailable";

/** Why history can't be shown: the key can't read bucket settings, or the provider has no versioning. */
export type VersioningUnavailableReason = "access_denied" | "unsupported";

export interface VersioningStatusDto {
  status: VersioningStatus;
  reason?: VersioningUnavailableReason;
  mfaDelete: boolean;
}

export interface ObjectVersionDto {
  versionId: string;
  isLatest: boolean;
  isDeleteMarker: boolean;
  size: number;
  etag: string | null;
  lastModified: string | null;
  storageClass: string | null;
}

export interface ObjectVersionPageDto {
  versions: ObjectVersionDto[];
  nextVersionIdMarker: string | null;
}

export interface VersionTarget {
  connectionId: string;
  bucket: string;
  key: string;
}

function targetQuery(target: VersionTarget): URLSearchParams {
  return new URLSearchParams({
    connectionId: target.connectionId,
    bucket: target.bucket,
    key: target.key,
  });
}

/** Object version history (`/api/versions`) for versioned buckets. */
export const versionsApi = {
  status: (target: VersionTarget) =>
    apiFetch<VersioningStatusDto>(`/api/versions/status?${targetQuery(target).toString()}`),
  list: (target: VersionTarget, versionIdMarker?: string) => {
    const qs = targetQuery(target);

    if (versionIdMarker) qs.set("versionIdMarker", versionIdMarker);

    return apiFetch<ObjectVersionPageDto>(`/api/versions?${qs.toString()}`);
  },
  presign: (body: VersionTarget & { versionId: string; download?: boolean; expiresIn?: number }) =>
    apiFetch<{ url: string; expiresIn: number | null }>("/api/versions/presign", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  restore: (body: VersionTarget & { versionId: string }) =>
    apiFetch<{ ok: boolean; versionId: string | null }>("/api/versions/restore", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  remove: (body: VersionTarget & { versionId: string }) =>
    apiFetch<{ ok: boolean; objectExists: boolean | null }>("/api/versions/delete", {
      method: "POST",
      body: JSON.stringify({ ...body, confirm: true }),
    }),
};

/** First characters of a version id, enough to tell versions apart in a list. */
export function shortVersionId(versionId: string): string {
  return versionId.length > 10 ? `${versionId.slice(0, 8)}…` : versionId;
}
