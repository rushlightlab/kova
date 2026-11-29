const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEX_GROUP_PATTERN = /^[0-9a-f]{1,4}$/;

function parseIpv4(value: string): number[] | null {
  const match = IPV4_PATTERN.exec(value);

  if (!match) return null;

  const octets = match.slice(1).map(Number);

  return octets.every((octet) => octet <= 255) ? octets : null;
}

function parseHexGroups(part: string): number[] | null {
  if (part === "") return [];

  const groups: number[] = [];

  for (const group of part.split(":")) {
    if (!HEX_GROUP_PATTERN.test(group)) return null;

    groups.push(Number.parseInt(group, 16));
  }

  return groups;
}

/** Eight 16-bit groups for an IPv6 literal (compressed, expanded or with a dotted IPv4 tail). */
function parseIpv6(value: string): number[] | null {
  let text = value;
  const tailStart = text.lastIndexOf(":") + 1;
  const tail = parseIpv4(text.slice(tailStart));

  if (tail) {
    const high = ((tail[0]! << 8) | tail[1]!).toString(16);
    const low = ((tail[2]! << 8) | tail[3]!).toString(16);
    text = `${text.slice(0, tailStart)}${high}:${low}`;
  }

  const halves = text.split("::");

  if (halves.length > 2) return null;

  const left = parseHexGroups(halves[0]!);
  const right = halves.length === 2 ? parseHexGroups(halves[1]!) : [];

  if (!left || !right) return null;

  if (halves.length === 1) return left.length === 8 ? left : null;

  const missing = 8 - left.length - right.length;

  return missing >= 1 ? [...left, ...Array<number>(missing).fill(0), ...right] : null;
}

/** RFC 5952 text: lowercase, no leading zeros, the longest run of 2+ zero groups as `::`. */
function compressIpv6(groups: number[]): string {
  let bestStart = -1;
  let bestLength = 0;

  for (let i = 0; i < groups.length;) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }

    let end = i;

    while (end < groups.length && groups[end] === 0) end++;

    if (end - i > bestLength) {
      bestStart = i;
      bestLength = end - i;
    }

    i = end;
  }

  const hex = groups.map((group) => group.toString(16));

  if (bestLength < 2) return hex.join(":");

  const head = hex.slice(0, bestStart).join(":");
  const rest = hex.slice(bestStart + bestLength).join(":");

  return `${head}::${rest}`;
}

function formatIpv4(octets: number[]): string {
  const text = octets.join(".");

  if (octets.every((octet) => octet === 0)) return "Unknown";

  if (octets[0] === 127) return `Local (${text})`;

  return text;
}

/**
 * Readable text for a stored session or activity IP: "Unknown" for empty or unspecified
 * addresses (`::`, all-zero IPv6, `0.0.0.0`), "Local (127.0.0.1)" / "Local (::1)" for
 * loopback, IPv4-mapped IPv6 as plain IPv4, and other IPv6 in compressed form.
 * Values that are not IP literals are returned trimmed.
 */
export function formatIpAddress(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();

  if (!value || value.toLowerCase() === "unknown") return "Unknown";

  const ipv4 = parseIpv4(value);

  if (ipv4) return formatIpv4(ipv4);

  const ipv6 = parseIpv6(
    value
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/%.*$/, ""),
  );

  if (!ipv6) return value;

  const isMapped = ipv6.slice(0, 5).every((group) => group === 0) && ipv6[5] === 0xffff;

  if (isMapped) {
    return formatIpv4([ipv6[6]! >> 8, ipv6[6]! & 0xff, ipv6[7]! >> 8, ipv6[7]! & 0xff]);
  }

  if (ipv6.every((group) => group === 0)) return "Unknown";

  if (ipv6.slice(0, 7).every((group) => group === 0) && ipv6[7] === 1) return "Local (::1)";

  return compressIpv6(ipv6);
}
