import { InlineError } from "@/components/inline-error";
import { ApiError } from "@/lib/api";

/** Only a 401 means the session is gone; network and server errors must not sign people out. */
export function isSignedOutError(error: Error | null): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** Full-page error for when the session check itself failed (offline, server restarting). */
export function SessionErrorScreen({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div className="flex h-dvh items-center justify-center bg-sidebar p-6">
      <InlineError
        error={error}
        fallback="Could not reach Kova to check your session."
        onRetry={onRetry}
        className="w-full max-w-lg"
      />
    </div>
  );
}
