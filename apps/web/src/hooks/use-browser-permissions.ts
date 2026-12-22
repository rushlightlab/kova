import { useQuery } from "@tanstack/react-query";
import type { ScopePermission } from "@kova/shared/rbac";
import type { AuthUserDto } from "@/lib/api";
import { permissionsQueryOptions } from "@/lib/queries";

export type BrowserAction =
  | "read"
  | "upload"
  | "delete"
  | "share"
  | "rename"
  | "edit"
  | "createFolder";

const ACTION_PERMISSIONS: Record<BrowserAction, readonly ScopePermission[]> = {
  read: ["objects:read"],
  upload: ["objects:upload"],
  createFolder: ["objects:upload"],
  delete: ["objects:delete"],
  share: ["shares:manage"],
  edit: ["objects:edit"],
  rename: ["objects:read", "objects:edit", "objects:delete"],
};

const ACTION_REASONS: Record<BrowserAction, string> = {
  read: "You don't have read access to this folder",
  upload: "You don't have upload access to this folder",
  createFolder: "You don't have upload access to this folder",
  delete: "You don't have delete access to this folder",
  share: "You don't have permission to share from this folder",
  edit: "You don't have edit access to this folder",
  rename: "Renaming needs read, edit and delete access to this folder",
};

export interface BrowserPermissions {
  can: (action: BrowserAction) => boolean;
  /** Tooltip text explaining why an action is unavailable, or null when allowed. */
  reason: (action: BrowserAction) => string | null;
}

/** Evaluates permissions for a fixed set of granted scope permissions. */
export function permissionsFrom(granted: ReadonlySet<ScopePermission> | null): BrowserPermissions {
  const can = (action: BrowserAction) =>
    granted === null || ACTION_PERMISSIONS[action].every((p) => granted.has(p));

  return {
    can,
    reason: (action) => (can(action) ? null : ACTION_REASONS[action]),
  };
}

/**
 * What the signed-in user may do at the current connection / bucket / folder.
 * Admins can do everything. While loading, or if the server can't answer, actions
 * stay enabled: the server enforces every request regardless.
 */
export function useBrowserPermissions(
  user: AuthUserDto | null,
  connectionId: string | null,
  bucket: string | null,
  prefix: string,
): BrowserPermissions {
  const isAdmin = user?.role === "admin";

  const query = useQuery({
    ...permissionsQueryOptions(connectionId, bucket, prefix),
    enabled: Boolean(user && !isAdmin && connectionId && bucket),
  });

  if (isAdmin || !query.data) return permissionsFrom(null);

  return permissionsFrom(new Set(query.data.permissions));
}
