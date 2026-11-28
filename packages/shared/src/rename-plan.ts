import { isSafeObjectKey } from "./rbac";

/** How bulk rename derives each new file name (folder paths never change). */
export type RenameRule =
  | {
      kind: "replace";
      find: string;
      replace: string;
      regex: boolean;
      caseSensitive: boolean;
    }
  | {
      kind: "affix";
      prefix: string;
      suffix: string;
      /** Put the suffix before the file extension (`report-v2.pdf`, not `report.pdf-v2`). */
      beforeExtension: boolean;
    }
  | { kind: "case"; to: "lower" | "upper" };

export type RenameRowStatus = "rename" | "unchanged" | "conflict" | "duplicate" | "invalid";

export interface RenamePlanRow {
  sourceKey: string;
  destKey: string;
  status: RenameRowStatus;
  /** Why the row is a conflict, duplicate or invalid. */
  message: string | null;
}

export interface RenamePair {
  sourceKey: string;
  destKey: string;
}

export interface RenamePlan {
  rows: RenamePlanRow[];
  /** Rows the job will apply: renames plus conflicts (resolved by the conflict choice). */
  pairs: RenamePair[];
  counts: Record<RenameRowStatus, number>;
  /** Set when the rule itself is unusable (e.g. an invalid regular expression). */
  error: string | null;
}

export const MAX_BULK_RENAME_ITEMS = 10_000;

function splitKey(key: string): { dir: string; name: string } {
  const idx = key.lastIndexOf("/");

  return idx === -1
    ? { dir: "", name: key }
    : { dir: key.slice(0, idx + 1), name: key.slice(idx + 1) };
}

/** Index of the extension dot (`archive.tar.gz` → before `.gz`), or -1 for none / dotfiles. */
function extensionIndex(name: string): number {
  const idx = name.lastIndexOf(".");

  return idx > 0 ? idx : -1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Compiles the rule into a name transform; throws on an invalid regular expression. */
function compileRule(rule: RenameRule): (name: string) => string {
  switch (rule.kind) {
    case "replace": {
      if (rule.find === "") return (name) => name;

      const flags = rule.caseSensitive ? "g" : "gi";

      if (rule.regex) {
        const pattern = new RegExp(rule.find, flags);

        return (name) => name.replace(pattern, rule.replace);
      }

      const pattern = new RegExp(escapeRegExp(rule.find), flags);

      // A function replacement keeps `$&` and friends literal in plain-text mode
      return (name) => name.replace(pattern, () => rule.replace);
    }

    case "affix":
      return (name) => {
        const ext = rule.beforeExtension ? extensionIndex(name) : -1;

        if (ext === -1) return `${rule.prefix}${name}${rule.suffix}`;

        return `${rule.prefix}${name.slice(0, ext)}${rule.suffix}${name.slice(ext)}`;
      };

    case "case":
      return (name) => (rule.to === "lower" ? name.toLowerCase() : name.toUpperCase());
  }
}

function invalidNameReason(name: string, destKey: string): string | null {
  if (name.trim() === "") return "The new name is empty";

  if (name.includes("/")) return 'Names can\'t contain "/"';

  if (name === "." || name === "..") return 'Names can\'t be "." or ".."';

  if (!isSafeObjectKey(destKey)) return "The new name isn't a valid object key";

  return null;
}

function emptyCounts(): Record<RenameRowStatus, number> {
  return { rename: 0, unchanged: 0, conflict: 0, duplicate: 0, invalid: 0 };
}

/**
 * Builds the bulk rename preview: the new key for every file, with no-ops,
 * existing-file conflicts, duplicate targets and invalid names flagged.
 * Folder markers (keys ending in "/") are ignored.
 */
export function buildRenamePlan(
  keys: readonly string[],
  rule: RenameRule,
  existingKeys: ReadonlySet<string> = new Set(),
): RenamePlan {
  let transform: (name: string) => string;

  try {
    transform = compileRule(rule);
  } catch (err) {
    return {
      rows: [],
      pairs: [],
      counts: emptyCounts(),
      error: err instanceof Error ? err.message : "Invalid pattern",
    };
  }

  const uniqueKeys = [...new Set(keys)].filter((key) => !key.endsWith("/"));
  const sources = new Set(uniqueKeys);
  const rows: RenamePlanRow[] = [];
  const targets = new Map<string, number>();

  for (const sourceKey of uniqueKeys) {
    const { dir, name } = splitKey(sourceKey);
    const nextName = transform(name);
    const destKey = `${dir}${nextName}`;
    const invalid = invalidNameReason(nextName, destKey);

    if (invalid) {
      rows.push({ sourceKey, destKey, status: "invalid", message: invalid });
    } else if (destKey === sourceKey) {
      rows.push({ sourceKey, destKey, status: "unchanged", message: null });
    } else {
      rows.push({ sourceKey, destKey, status: "rename", message: null });
      targets.set(destKey, (targets.get(destKey) ?? 0) + 1);
    }
  }

  for (const row of rows) {
    if (row.status !== "rename") continue;

    if ((targets.get(row.destKey) ?? 0) > 1) {
      row.status = "duplicate";
      row.message = "Another file gets the same new name";
    } else if (sources.has(row.destKey)) {
      row.status = "duplicate";
      row.message = "Another selected file already has this name";
    } else if (existingKeys.has(row.destKey)) {
      row.status = "conflict";
      row.message = "A file with this name already exists";
    }
  }

  const counts = emptyCounts();
  const pairs: RenamePair[] = [];

  for (const row of rows) {
    counts[row.status]++;

    if (row.status === "rename" || row.status === "conflict") {
      pairs.push({ sourceKey: row.sourceKey, destKey: row.destKey });
    }
  }

  return { rows, pairs, counts, error: null };
}

/**
 * Server-side check of a submitted rename list: valid file keys, no no-ops,
 * each source and target used once, and no target that is another source.
 * Returns the first problem, or null.
 */
export function validateRenamePairs(pairs: readonly RenamePair[]): string | null {
  if (pairs.length === 0) return "Nothing to rename";

  if (pairs.length > MAX_BULK_RENAME_ITEMS) {
    return `At most ${MAX_BULK_RENAME_ITEMS.toLocaleString("en-US")} files can be renamed at once`;
  }

  const sources = new Set<string>();
  const targets = new Set<string>();

  for (const { sourceKey, destKey } of pairs) {
    if (!isSafeObjectKey(sourceKey) || !isSafeObjectKey(destKey)) {
      return `Invalid object key: ${isSafeObjectKey(sourceKey) ? destKey : sourceKey}`;
    }

    if (sourceKey.endsWith("/") || destKey.endsWith("/")) return "Only files can be bulk renamed";

    if (sourceKey === destKey) return `${sourceKey} would keep the same name`;

    if (sources.has(sourceKey)) return `${sourceKey} is listed twice`;

    if (targets.has(destKey)) return `Two files would be renamed to ${destKey}`;

    sources.add(sourceKey);
    targets.add(destKey);
  }

  for (const target of targets) {
    if (sources.has(target)) return `${target} is both renamed and a rename target`;
  }

  return null;
}
