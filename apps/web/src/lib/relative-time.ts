/** "just now", "5m ago", "3h ago", "2d ago" (or "in 4h" for future times); "never" for null. */
export function formatRelative(at: number | null, now = Date.now()): string {
  if (!at) return "never";

  const diffSec = Math.round((now - at) / 1000);

  if (diffSec < 0) {
    const ahead = -diffSec;

    if (ahead < 3600) return `in ${Math.max(1, Math.round(ahead / 60))}m`;

    if (ahead < 86_400) return `in ${Math.round(ahead / 3600)}h`;

    return `in ${Math.round(ahead / 86_400)}d`;
  }

  if (diffSec < 60) return "just now";

  if (diffSec < 3600) return `${Math.round(diffSec / 60)}m ago`;

  if (diffSec < 86_400) return `${Math.round(diffSec / 3600)}h ago`;

  return `${Math.round(diffSec / 86_400)}d ago`;
}
