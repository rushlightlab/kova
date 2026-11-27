import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Checks whether an IPv4 or IPv6 address is loopback, private (RFC1918 / ULA),
 * link-local (including AWS/GCP/Azure metadata 169.254.169.254), or reserved.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();

  // Strip IPv4-mapped IPv6 prefix ::ffff:
  if (normalized.startsWith("::ffff:")) {
    const v4Part = normalized.slice(7);

    if (isIP(v4Part) === 4) {
      return isPrivateIpv4(v4Part);
    }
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

  const [a, b] = parts;

  if (a === undefined || b === undefined) {
    return true;
  }

  if (a === 0) return true; // 0.0.0.0/8 "this network"

  if (a === 10) return true; // 10.0.0.0/8 RFC1918

  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT

  if (a === 127) return true; // 127.0.0.0/8 loopback

  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata

  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918

  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918

  if (a >= 224) return true; // Multicast & reserved

  return false;
}

function isPrivateIpv6(ip: string): boolean {
  if (ip === "::" || ip === "::1") return true; // Unspecified & loopback

  if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // fc00::/7 ULA

  if (
    ip.startsWith("fe8") ||
    ip.startsWith("fe9") ||
    ip.startsWith("fea") ||
    ip.startsWith("feb")
  ) {
    return true; // fe80::/10 link-local
  }

  if (ip.startsWith("ff")) return true; // Multicast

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
