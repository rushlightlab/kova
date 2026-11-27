import type { Context } from "hono";
import { z } from "zod";
import { LastAdminConflictError } from "../auth/last-admin";

export interface ApiErrorPayload {
  error: string;
  code: string;
  hint?: string;
}

interface FriendlyErrorMessage {
  error: string;
  hint?: string;
}

const BETTER_AUTH_FRIENDLY_MAP = {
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
} satisfies Record<string, FriendlyErrorMessage>;

const betterAuthErrorBodySchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  error: z.string().optional(),
});

function lookupFriendlyMessage(code: string): FriendlyErrorMessage | undefined {
  switch (code) {
    case "INVALID_ORIGIN":
      return BETTER_AUTH_FRIENDLY_MAP.INVALID_ORIGIN;
    case "INVALID_EMAIL_OR_PASSWORD":
      return BETTER_AUTH_FRIENDLY_MAP.INVALID_EMAIL_OR_PASSWORD;
    case "USER_ALREADY_EXISTS":
      return BETTER_AUTH_FRIENDLY_MAP.USER_ALREADY_EXISTS;
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return BETTER_AUTH_FRIENDLY_MAP.USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL;
    case "PASSWORD_TOO_SHORT":
      return BETTER_AUTH_FRIENDLY_MAP.PASSWORD_TOO_SHORT;
    case "INVALID_PASSWORD":
      return BETTER_AUTH_FRIENDLY_MAP.INVALID_PASSWORD;
    case "SESSION_EXPIRED":
      return BETTER_AUTH_FRIENDLY_MAP.SESSION_EXPIRED;
    default:
      return undefined;
  }
}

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
      const parsed = betterAuthErrorBodySchema.safeParse(await clone.json());

      if (parsed.success) {
        rawCode = (parsed.data.code ?? "").toUpperCase();
        rawMessage = parsed.data.message ?? parsed.data.error ?? "";
      }
    } else {
      rawMessage = (await clone.text()).trim();
    }
  } catch {
    return res;
  }

  let matched = lookupFriendlyMessage(rawCode);

  if (!matched && /invalid origin/i.test(rawMessage)) {
    rawCode = "INVALID_ORIGIN";
    matched = BETTER_AUTH_FRIENDLY_MAP.INVALID_ORIGIN;
  } else if (!matched && /invalid email or password/i.test(rawMessage)) {
    rawCode = "INVALID_EMAIL_OR_PASSWORD";
    matched = BETTER_AUTH_FRIENDLY_MAP.INVALID_EMAIL_OR_PASSWORD;
  }

  if (!matched) {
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

  const payload: ApiErrorPayload = {
    error: matched.error,
    code: rawCode || "AUTH_ERROR",
  };

  if (matched.hint) {
    payload.hint = matched.hint;
  }

  return new Response(JSON.stringify(payload), { status: res.status, headers });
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
