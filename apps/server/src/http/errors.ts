import type { Context } from "hono";
import { LastAdminConflictError } from "../auth/last-admin";

export interface ApiErrorPayload {
  error: string;
  code: string;
  hint?: string;
}

const BETTER_AUTH_FRIENDLY_MAP: Record<string, { error: string; hint?: string }> = {
  INVALID_ORIGIN: {
    error: "Sign-in was blocked by origin security check.",
    hint: "Ensure KOVA_BASE_URL matches the address you are using to access Kova.",
  },
  INVALID_EMAIL_OR_PASSWORD: {
    error: "Incorrect email or password.",
  },
  USER_ALREADY_EXISTS: {
    error: "An account with this email already exists.",
  },
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: {
    error: "An account with this email already exists.",
  },
  PASSWORD_TOO_SHORT: {
    error: "Password must be at least 12 characters.",
  },
  INVALID_PASSWORD: {
    error: "Current password is incorrect.",
  },
  SESSION_EXPIRED: {
    error: "Your session has expired. Please sign in again.",
  },
};

/**
 * Normalizes a Better Auth error response so raw technical messages
 * (e.g. "Invalid origin") never leak directly to the UI.
 */
export async function normalizeBetterAuthResponse(res: Response): Promise<Response> {
  if (res.ok) return res;

  const contentType = res.headers.get("content-type") ?? "";
  let rawCode = "";
  let rawMessage = "";

  try {
    const clone = res.clone();
    if (contentType.includes("application/json")) {
      const json = (await clone.json()) as {
        code?: string;
        message?: string;
        error?: string;
      };
      rawCode = (json.code ?? "").toUpperCase();
      rawMessage = json.message ?? json.error ?? "";
    } else {
      rawMessage = (await clone.text()).trim();
    }
  } catch {
    return res;
  }

  // Match by explicit code or well-known Better Auth message text
  let matched = BETTER_AUTH_FRIENDLY_MAP[rawCode];
  if (!matched && /invalid origin/i.test(rawMessage)) {
    rawCode = "INVALID_ORIGIN";
    matched = BETTER_AUTH_FRIENDLY_MAP.INVALID_ORIGIN;
  } else if (!matched && /invalid email or password/i.test(rawMessage)) {
    rawCode = "INVALID_EMAIL_OR_PASSWORD";
    matched = BETTER_AUTH_FRIENDLY_MAP.INVALID_EMAIL_OR_PASSWORD;
  }

  if (!matched) {
    // Still ensure JSON format if Better Auth returned plain text
    if (!contentType.includes("application/json") && rawMessage) {
      return new Response(
        JSON.stringify({
          error:
            res.status >= 500
              ? "Authentication service encountered an unexpected error."
              : rawMessage,
          code: rawCode || "AUTH_ERROR",
        }),
        {
          status: res.status,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    return res;
  }

  const headers = new Headers(res.headers);
  headers.set("Content-Type", "application/json");
  headers.delete("content-length");

  return new Response(
    JSON.stringify({
      error: matched.error,
      code: rawCode || "AUTH_ERROR",
      ...(matched.hint ? { hint: matched.hint } : {}),
    }),
    { status: res.status, headers },
  );
}

/**
 * Global Hono `onError` handler — logs full details server-side and returns
 * a clean, consistent JSON error payload without leaking stack traces.
 */
export function handleGlobalError(err: Error, c: Context): Response {
  if (err instanceof LastAdminConflictError) {
    return c.json({ error: err.message, code: err.code }, 409);
  }

  console.error("[kova:error]", c.req.method, c.req.path, err);

  return c.json(
    {
      error: "Something went wrong on the server. Please try again.",
      code: "INTERNAL_ERROR",
    },
    500,
  );
}
