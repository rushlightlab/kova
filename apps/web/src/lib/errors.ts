import { ApiError } from "@/lib/api";

const FRIENDLY_BY_CODE = new Map<string, { message: string; hint?: string }>([
  [
    "NETWORK_ERROR",
    {
      message: "Cannot reach the Kova server.",
      hint: "Check your connection or verify that the Kova server is running.",
    },
  ],
  [
    "SERVICE_UNAVAILABLE",
    {
      message: "Kova server is temporarily unavailable.",
      hint: "Wait a moment and try again.",
    },
  ],
  [
    "INVALID_ORIGIN",
    {
      message: "Sign-in was blocked by origin security check.",
      hint: "Verify that KOVA_BASE_URL matches the URL in your browser.",
    },
  ],
  [
    "INVALID_EMAIL_OR_PASSWORD",
    {
      message: "Incorrect email or password.",
    },
  ],
  [
    "RATE_LIMITED",
    {
      message: "Too many attempts. Please wait a moment and try again.",
    },
  ],
  [
    "UNAUTHORIZED",
    {
      message: "Your session has expired. Please sign in again.",
    },
  ],
  [
    "FORBIDDEN",
    {
      message: "You don't have permission to perform this action.",
    },
  ],
  [
    "ETAG_CONFLICT",
    {
      message: "This file was modified elsewhere since you opened it.",
      hint: "Reload the file before saving to avoid overwriting newer changes.",
    },
  ],
  [
    "LAST_ADMIN_PROTECTED",
    {
      message: "Cannot remove or demote the last remaining Admin account.",
    },
  ],
  [
    "INTERNAL_ERROR",
    {
      message: "Something went wrong on the server. Please try again.",
    },
  ],
]);

export interface FriendlyError {
  message: string;
  hint?: string;
  code?: string;
}

/**
 * Turns any thrown Error / ApiError into clean, human-friendly UI copy
 * with an optional actionable hint — never showing raw stack traces or
 * cryptic internal strings.
 */
export function toFriendlyError(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary error normalizer
  err: unknown,
  fallback = "Something went wrong. Please try again.",
): FriendlyError {
  if (err instanceof ApiError) {
    const mapped = FRIENDLY_BY_CODE.get(err.code);

    const message =
      err.message && !/^request failed \(\d+\)$/i.test(err.message)
        ? err.message
        : (mapped?.message ?? fallback);

    const hint = err.hint ?? mapped?.hint;

    return { message, hint, code: err.code };
  }

  if (err instanceof Error) {
    if (/failed to fetch|networkerror|load failed/i.test(err.message)) {
      return { ...FRIENDLY_BY_CODE.get("NETWORK_ERROR")!, code: "NETWORK_ERROR" };
    }

    return { message: err.message || fallback };
  }

  return { message: fallback };
}
