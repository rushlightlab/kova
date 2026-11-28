import { useQuery } from "@tanstack/react-query";
import type { ComboboxOption } from "@/components/ui/combobox";
import { bucketsApi } from "@/lib/api";

/**
 * Bucket picker options for one connection: the buckets the server lists, plus any
 * buckets the connection is restricted to (restricted keys often can't call ListBuckets).
 */
export function useBucketOptions(
  connectionId: string,
  allowedBuckets: readonly string[] | null | undefined,
  enabled = true,
) {
  const bucketsQuery = useQuery({
    queryKey: ["buckets", connectionId],
    queryFn: () => bucketsApi.list(connectionId),
    enabled: enabled && Boolean(connectionId),
  });

  const names = new Set<string>((bucketsQuery.data?.buckets ?? []).map((b) => b.name));

  for (const allowed of allowedBuckets ?? []) {
    names.add(allowed);
  }

  const options: ComboboxOption[] = Array.from(names)
    .sort()
    .map((name) => ({ value: name, label: name }));

  return { options, isLoading: bucketsQuery.isLoading };
}
