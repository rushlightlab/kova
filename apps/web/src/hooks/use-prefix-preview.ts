import { useQuery } from "@tanstack/react-query";
import { objectJobsApi } from "@/lib/api";

/** Object count + bytes under folders for delete/move confirmations (capped server scan). */
export function usePrefixPreview(
  connectionId: string | null,
  bucket: string | null,
  prefixes: readonly string[],
  enabled: boolean,
) {
  const sorted = [...prefixes].sort();

  return useQuery({
    queryKey: ["object-jobs", "preview", connectionId, bucket, sorted],
    queryFn: () =>
      objectJobsApi.preview({
        connectionId: connectionId ?? "",
        bucket: bucket ?? "",
        prefixes: sorted,
      }),
    enabled: enabled && Boolean(connectionId && bucket) && sorted.length > 0,
    staleTime: 15_000,
    retry: false,
  });
}
