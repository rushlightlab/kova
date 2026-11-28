import { useCallback, useEffect, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { isObjectJobType } from "@kova/shared/object-jobs";
import { isJobFinished, jobsApi, type JobDto } from "@/lib/api";

export const JOB_POLL_MS = 1000;

export interface ObjectJobsState {
  /** Jobs shown in the tray, newest first, with their latest polled state. */
  jobs: JobDto[];
  track: (job: JobDto) => void;
  cancel: (id: string) => Promise<void>;
  dismiss: (id: string) => void;
  clearFinished: () => void;
}

function jobQueryKey(id: string) {
  return ["jobs", "object", id] as const;
}

/**
 * Object jobs (folder delete/move, bulk rename, copy) the signed-in user
 * started: ones started in this tab plus any still running from before a
 * reload. Each is polled until it finishes; `onFinished` fires once per job.
 */
export function useObjectJobs(options: {
  userId: string | null;
  onFinished?: (job: JobDto) => void;
}): ObjectJobsState {
  const { userId, onFinished } = options;
  const queryClient = useQueryClient();
  const [started, setStarted] = useState<JobDto[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());

  // Pick up the user's object jobs that were still running before a reload.
  const resumed = useQuery({
    queryKey: ["jobs", "object", "resume", userId],
    queryFn: () => jobsApi.list({ status: "queued,running", limit: 50 }),
    enabled: Boolean(userId),
    staleTime: Number.POSITIVE_INFINITY,
    select: (data) =>
      data.jobs.filter((job) => job.createdBy === userId && isObjectJobType(job.type)),
  });

  const seen = new Set<string>();
  const tracked: JobDto[] = [];

  for (const job of [...started, ...(resumed.data ?? [])]) {
    if (seen.has(job.id) || dismissed.has(job.id)) continue;

    seen.add(job.id);
    tracked.push(job);
  }

  const results = useQueries({
    queries: tracked.map((job) => ({
      queryKey: jobQueryKey(job.id),
      queryFn: async () => (await jobsApi.get(job.id)).job,
      initialData: job,
      refetchInterval: (query: { state: { data: JobDto | undefined } }) =>
        query.state.data && isJobFinished(query.state.data) ? false : JOB_POLL_MS,
    })),
  });

  const jobs = tracked.map((job, i) => results[i]?.data ?? job);
  const handled = useRef(new Set<string>());

  useEffect(() => {
    for (const job of jobs) {
      if (!isJobFinished(job) || handled.current.has(job.id)) continue;

      handled.current.add(job.id);
      onFinished?.(job);
    }
  }, [jobs, onFinished]);

  const track = useCallback((job: JobDto) => {
    setStarted((current) => [job, ...current.filter((j) => j.id !== job.id)]);
  }, []);

  const dismiss = useCallback((id: string) => {
    setDismissed((current) => new Set(current).add(id));
  }, []);

  const cancel = async (id: string) => {
    const { job } = await jobsApi.cancel(id);

    queryClient.setQueryData(jobQueryKey(id), job);
    await queryClient.invalidateQueries({ queryKey: jobQueryKey(id) });
  };

  const clearFinished = () => {
    setDismissed((current) => {
      const next = new Set(current);

      for (const job of jobs) if (isJobFinished(job)) next.add(job.id);

      return next;
    });
  };

  return { jobs, track, cancel, dismiss, clearFinished };
}
