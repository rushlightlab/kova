export function etagMatches(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;

  const trimmed = ifNoneMatch.trim();

  if (trimmed === "*") return true;

  const target = normalizeWeakEtag(etag.trim());

  return trimmed.split(",").some((candidate) => normalizeWeakEtag(candidate.trim()) === target);
}

function normalizeWeakEtag(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2).trim() : tag;
}
