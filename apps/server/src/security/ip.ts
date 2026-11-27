import { isIP } from "node:net";

interface CidrRange {
  base: number;
  mask: number;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));

  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }

  return (((parts[0]! << 24) >>> 0) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function parseCidr(entry: string): CidrRange | null {
  const [ipPart, prefixPart] = entry.split("/");

  if (!ipPart) return null;
  const base = ipv4ToInt(ipPart);

  if (base === null) return null;
  const bits = prefixPart ? Number.parseInt(prefixPart, 10) : 32;

  if (Number.isNaN(bits) || bits < 0 || bits > 32) return null;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;

  return { base: (base & mask) >>> 0, mask };
}

export interface ClientIpResolver {
  resolve: (headers: Headers, directPeerIp?: string | null) => string;
}

/**
 * Resolves the real client IP respecting `KOVA_TRUSTED_PROXIES`.
 *
 * By default (empty config), ignores `X-Forwarded-For` and `CF-Connecting-IP`
 * so untrusted callers cannot spoof rate limits or Activity Log IPs.
 *
 * Accepts either:
 * - A positive integer hop count (e.g. `"1"`)
 * - Comma-separated IPs or IPv4 CIDRs (e.g. `"127.0.0.1,10.0.0.0/8,172.16.0.0/12"`)
 */
export function createClientIpResolver(trustedProxiesRaw?: string): ClientIpResolver {
  const raw = trustedProxiesRaw?.trim() ?? "";

  if (!raw) {
    return {
      resolve(_headers, directPeerIp) {
        return normalizeIp(directPeerIp) ?? "unknown";
      },
    };
  }

  const hopCount = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : null;
  const exactIps = new Set<string>();
  const cidrs: CidrRange[] = [];

  if (hopCount === null) {
    for (const part of raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (part.includes("/")) {
        const parsed = parseCidr(part);

        if (parsed) cidrs.push(parsed);
      } else {
        exactIps.add(part.toLowerCase());
      }
    }
  }

  function isTrustedProxy(ip: string): boolean {
    const clean = normalizeIp(ip);

    if (!clean) return false;

    if (exactIps.has(clean.toLowerCase())) return true;
    const ipInt = ipv4ToInt(clean);

    if (ipInt !== null) {
      for (const cidr of cidrs) {
        if ((ipInt & cidr.mask) >>> 0 === cidr.base) return true;
      }
    }

    return false;
  }

  return {
    resolve(headers, directPeerIp) {
      const peer = normalizeIp(directPeerIp) ?? "unknown";

      if (hopCount !== null) {
        const xff = parseXff(headers.get("x-forwarded-for"));

        if (xff.length > 0) {
          const idx = Math.max(0, xff.length - hopCount);

          return xff[idx] ?? peer;
        }

        const cfIp = normalizeIp(headers.get("cf-connecting-ip"));

        return cfIp ?? peer;
      }

      if (!isTrustedProxy(peer)) {
        return peer;
      }

      const cfIp = normalizeIp(headers.get("cf-connecting-ip"));

      if (cfIp) return cfIp;

      const xff = parseXff(headers.get("x-forwarded-for"));

      // Walk right-to-left skipping trusted proxies
      for (let i = xff.length - 1; i >= 0; i--) {
        const candidate = xff[i]!;

        if (!isTrustedProxy(candidate)) {
          return candidate;
        }
      }

      return xff[0] ?? peer;
    },
  };
}

function parseXff(header: string | null): string[] {
  if (!header) return [];

  return header
    .split(",")
    .map((part) => normalizeIp(part))
    .filter((v): v is string => v !== null);
}

function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();

  if (value.startsWith("::ffff:")) {
    value = value.slice(7);
  }

  return isIP(value) !== 0 ? value : null;
}
