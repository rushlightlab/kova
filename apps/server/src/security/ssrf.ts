import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Parses an IPv6 address (including shorthand `::` and dotted-IPv4 tail forms)
 * into its 8 16-bit hextets.
 */
export function parseIpv6Hextets(raw: string): number[] | null {
  const clean =
    raw
      .trim()
      .replace(/^\[|\]$/g, "")
      .split("%")[0]
      ?.toLowerCase() ?? "";

  if (!clean || !clean.includes(":")) return null;

  const doubleColonParts = clean.split("::");

  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];

    const pieces = segment.split(":");
    const out: number[] = [];

    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!;

      if (piece.includes(".")) {
        if (i !== pieces.length - 1) return null;
        const v4 = piece.split(".").map((p) => Number.parseInt(p, 10));

        if (v4.length !== 4 || v4.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
          return null;
        }

        out.push(((v4[0]! << 8) | v4[1]!) & 0xffff);
        out.push(((v4[2]! << 8) | v4[3]!) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
        out.push(Number.parseInt(piece, 16));
      }
    }

    return out;
  };

  if (doubleColonParts.length === 1) {
    const hextets = parseSegment(clean);

    return hextets && hextets.length === 8 ? hextets : null;
  }

  const head = parseSegment(doubleColonParts[0] ?? "");
  const tail = parseSegment(doubleColonParts[1] ?? "");

  if (!head || !tail) return null;
  const zeroCount = 8 - head.length - tail.length;

  if (zeroCount < 1) return null;

  return [...head, ...Array<number>(zeroCount).fill(0), ...tail];
}

function hextetsPairToIpv4(hi: number, lo: number): [number, number, number, number] {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
    return true;
  }

  if (a === 0) return true; // 0.0.0.0/8 "this network"

  if (a === 10) return true; // 10.0.0.0/8 RFC1918

  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT

  if (a === 127) return true; // 127.0.0.0/8 loopback

  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata

  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918

  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918

  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments

  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1

  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark

  if (a >= 224) return true; // Multicast & reserved

  return false;
}

/**
 * Checks whether an IPv4 or IPv6 address is loopback, private (RFC1918 / ULA),
 * link-local (including AWS/GCP/Azure metadata 169.254.169.254), NAT64/6to4/mapped
 * private IPv4, or reserved.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();

  // Strip IPv4-mapped IPv6 dotted prefix ::ffff:
  if (normalized.startsWith("::ffff:") && isIP(normalized.slice(7)) === 4) {
    return isPrivateIpv4(normalized.slice(7));
  }

  const family = isIP(normalized);

  if (family === 4) {
    return isPrivateIpv4(normalized);
  }

  if (family === 6) {
    return isPrivateIpv6(normalized);
  }

  return true;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));

  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }

  const [a, b, c, d] = parts;

  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    return true;
  }

  return isPrivateIpv4Octets(a, b, c, d);
}

function isPrivateIpv6(ip: string): boolean {
  const h = parseIpv6Hextets(ip);

  if (!h) return true;

  const isAllZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;

  // Unspecified :: and loopback ::1
  if (isAllZeroPrefix && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }

  // IPv4-mapped ::ffff:0:0/96 (catches hex form like ::ffff:7f00:1 / ::ffff:a9fe:a9fe)
  if (isAllZeroPrefix && h[5] === 0xffff) {
    const [a, b, c, d] = hextetsPairToIpv4(h[6]!, h[7]!);

    return isPrivateIpv4Octets(a, b, c, d);
  }

  // IPv4-compatible ::/96 (deprecated, e.g. ::7f00:1)
  if (isAllZeroPrefix && h[5] === 0) {
    const [a, b, c, d] = hextetsPairToIpv4(h[6]!, h[7]!);

    return isPrivateIpv4Octets(a, b, c, d);
  }

  // Well-known NAT64 prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    if (h[2] === 0x0001) return true;

    if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      const [a, b, c, d] = hextetsPairToIpv4(h[6]!, h[7]!);

      return isPrivateIpv4Octets(a, b, c, d);
    }
  }

  // 6to4 2002::/16 (embeds IPv4 in h[1], h[2])
  if (h[0] === 0x2002) {
    const [a, b, c, d] = hextetsPairToIpv4(h[1]!, h[2]!);

    return isPrivateIpv4Octets(a, b, c, d);
  }

  // fc00::/7 Unique Local Address
  if ((h[0]! & 0xfe00) === 0xfc00) return true;

  // fe80::/10 link-local and fec0::/10 deprecated site-local
  if ((h[0]! & 0xffc0) === 0xfe80 || (h[0]! & 0xffc0) === 0xfec0) return true;

  // ff00::/8 multicast
  if ((h[0]! & 0xff00) === 0xff00) return true;

  // 100::/64 discard prefix
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;

  return false;
}

export interface SsrfValidationResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Validates a custom S3 endpoint URL against SSRF rules.
 * Blocks loopback, RFC1918, link-local, and cloud metadata endpoints by default
 * unless `allowPrivateEndpoints` (`KOVA_ALLOW_PRIVATE_ENDPOINTS=true`) is enabled.
 */
export async function validateEndpointUrl(
  rawUrl: string,
  options: { allowPrivateEndpoints: boolean; skipDnsLookup?: boolean },
): Promise<SsrfValidationResult> {
  let parsed: URL;

  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: "Endpoint must be a valid HTTP(S) URL" };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      allowed: false,
      reason: "Endpoint protocol must be http: or https:",
    };
  }

  if (options.allowPrivateEndpoints) {
    return { allowed: true };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname === "metadata.google.internal"
  ) {
    return {
      allowed: false,
      reason:
        "Private/local endpoints are blocked by default. Set KOVA_ALLOW_PRIVATE_ENDPOINTS=true to allow LAN or local S3 servers.",
    };
  }

  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      return {
        allowed: false,
        reason:
          "Private, loopback, or metadata IP addresses are blocked. Set KOVA_ALLOW_PRIVATE_ENDPOINTS=true to allow.",
      };
    }

    return { allowed: true };
  }

  if (options.skipDnsLookup) {
    return { allowed: true };
  }

  try {
    const records = await lookup(hostname, { all: true });

    if (records.length === 0) {
      return { allowed: false, reason: `Could not resolve hostname: ${hostname}` };
    }

    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        return {
          allowed: false,
          reason: `Endpoint hostname resolves to a private/reserved IP (${record.address}). Set KOVA_ALLOW_PRIVATE_ENDPOINTS=true to allow.`,
        };
      }
    }

    return { allowed: true };
  } catch {
    return {
      allowed: false,
      reason: `DNS lookup failed for endpoint hostname: ${hostname}`,
    };
  }
}

export interface EndpointGuard {
  /** Throws a 403 `ENDPOINT_BLOCKED` error when `hostname` resolves to a blocked address. */
  assertHostAllowed: (hostname: string) => Promise<void>;
}

/**
 * Request-time SSRF guard for S3 clients. Saving a connection validates its endpoint once,
 * but DNS can change afterwards (rebinding), so every outgoing request re-resolves the
 * target host (results cached briefly) and is refused if it now points at a private,
 * loopback or metadata address.
 */
export function createEndpointGuard(options: {
  allowPrivateEndpoints: boolean;
  cacheTtlMs?: number;
  lookupHost?: (hostname: string) => Promise<SsrfValidationResult>;
}): EndpointGuard {
  const ttl = options.cacheTtlMs ?? 30_000;
  const cache = new Map<string, { result: SsrfValidationResult; expiresAt: number }>();

  const lookupHost =
    options.lookupHost ??
    ((hostname: string) =>
      validateEndpointUrl(`https://${hostname.includes(":") ? `[${hostname}]` : hostname}`, {
        allowPrivateEndpoints: false,
      }));

  return {
    async assertHostAllowed(hostname) {
      if (options.allowPrivateEndpoints) return;

      const key = hostname.replace(/^\[|\]$/g, "").toLowerCase();
      const now = Date.now();
      let entry = cache.get(key);

      if (!entry || entry.expiresAt <= now) {
        entry = { result: await lookupHost(key), expiresAt: now + ttl };

        if (cache.size >= 1000) cache.clear();

        cache.set(key, entry);
      }

      if (!entry.result.allowed) {
        throw Object.assign(new Error(entry.result.reason ?? "Endpoint address is blocked"), {
          name: "EndpointBlocked",
          Code: "ENDPOINT_BLOCKED",
          $metadata: { httpStatusCode: 403 },
        });
      }
    },
  };
}
