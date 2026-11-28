import type { MiddlewareHandler } from "hono";

/**
 * Strict security headers & CSP for the Kova server.
 * Allows direct-to-S3 presigned fetch/media (`connect-src *`, `img-src * data: blob:`)
 * while preventing framing, MIME sniffing, and unsafe script execution.
 */
export function securityHeadersMiddleware(isProd: boolean, isHttps = isProd): MiddlewareHandler {
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' blob: https: http:",
    "font-src 'self' data: blob: https: http:",
    "connect-src 'self' blob: data: https: http:",
    "frame-src 'self' blob: https: http:",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");

  return async (c, next) => {
    await next();

    if (!c.res.headers.has("Content-Security-Policy")) {
      c.header("Content-Security-Policy", csp);
    }

    if (!c.res.headers.has("X-Content-Type-Options")) {
      c.header("X-Content-Type-Options", "nosniff");
    }

    if (!c.res.headers.has("X-Frame-Options")) {
      c.header("X-Frame-Options", "SAMEORIGIN");
    }

    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");

    if (isProd && isHttps) {
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
  };
}
