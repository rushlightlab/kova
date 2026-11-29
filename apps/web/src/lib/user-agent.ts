export type DeviceKind = "desktop" | "phone" | "tablet" | "unknown";

export interface ParsedUserAgent {
  /** "Chrome", "Safari", "Edge"... or null when unrecognised. */
  browser: string | null;
  /** "Windows", "macOS", "iPhone", "Android"... or null when unrecognised. */
  os: string | null;
  kind: DeviceKind;
}

/** First match wins, so engines that also send `Chrome/` or `Safari/` tokens come first. */
const BROWSER_RULES: Array<[RegExp, string]> = [
  [/\b(?:Edg|EdgA|EdgiOS|Edge)\//, "Edge"],
  [/\b(?:OPR|OPiOS|Opera)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bVivaldi\//, "Vivaldi"],
  [/\bYaBrowser\//, "Yandex Browser"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\b(?:Chrome|CriOS)\//, "Chrome"],
  [/\bChromium\//, "Chromium"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
  [/\bAppleWebKit\/.*\((?:iPhone|iPad|iPod)\b/, "Safari"],
  [/\bcurl\//, "curl"],
  [/\bPostmanRuntime\//, "Postman"],
];

const OS_RULES: Array<[RegExp, string, DeviceKind]> = [
  [/\biPhone\b|\biPod\b/, "iPhone", "phone"],
  [/\biPad\b/, "iPad", "tablet"],
  [/\bAndroid\b.*\bMobile\b/, "Android", "phone"],
  [/\bAndroid\b/, "Android", "tablet"],
  [/\bCrOS\b/, "ChromeOS", "desktop"],
  [/\bWindows Phone\b/, "Windows Phone", "phone"],
  [/\bWindows\b/, "Windows", "desktop"],
  [/\bMac OS X\b|\bMacintosh\b/, "macOS", "desktop"],
  [/\bLinux\b|\bX11\b/, "Linux", "desktop"],
];

/** Browser, operating system and device kind from a User-Agent header, without a library. */
export function parseUserAgent(raw: string | null | undefined): ParsedUserAgent {
  const ua = (raw ?? "").trim();
  const browser = BROWSER_RULES.find(([pattern]) => pattern.test(ua))?.[1] ?? null;
  const os = OS_RULES.find(([pattern]) => pattern.test(ua));

  return { browser, os: os?.[1] ?? null, kind: os?.[2] ?? "unknown" };
}

/** "Chrome on Windows", "Safari on iPhone", "Unknown browser on Linux" or "Unknown browser". */
export function describeUserAgent(raw: string | null | undefined): string {
  const { browser, os } = parseUserAgent(raw);

  if (browser && os) return `${browser} on ${os}`;

  if (browser) return browser;

  return os ? `Unknown browser on ${os}` : "Unknown browser";
}
