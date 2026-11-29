import { describe, expect, it } from "vitest";
import { describeUserAgent, parseUserAgent } from "@/lib/user-agent";

const UA = {
  chromeWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  edgeWindows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  safariMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  safariIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  chromeIphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  safariIpad:
    "Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1",
  firefoxLinux: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
  chromeAndroid:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  samsungAndroid:
    "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  operaMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0",
  chromeOs:
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

describe("describeUserAgent", () => {
  it.each([
    [UA.chromeWindows, "Chrome on Windows"],
    [UA.edgeWindows, "Edge on Windows"],
    [UA.safariMac, "Safari on macOS"],
    [UA.safariIphone, "Safari on iPhone"],
    [UA.chromeIphone, "Chrome on iPhone"],
    [UA.safariIpad, "Safari on iPad"],
    [UA.firefoxLinux, "Firefox on Linux"],
    [UA.chromeAndroid, "Chrome on Android"],
    [UA.samsungAndroid, "Samsung Internet on Android"],
    [UA.operaMac, "Opera on macOS"],
    [UA.chromeOs, "Chrome on ChromeOS"],
  ])("names %s as %s", (ua, expected) => {
    expect(describeUserAgent(ua)).toBe(expected);
  });

  it("names tools without an operating system by the tool alone", () => {
    expect(describeUserAgent("curl/8.7.1")).toBe("curl");
  });

  it("keeps a known operating system when the browser is unknown", () => {
    expect(describeUserAgent("SomeApp/1.0 (Windows NT 10.0)")).toBe("Unknown browser on Windows");
  });

  it.each([null, undefined, "", "phase8-test"])("reads %j as Unknown browser", (ua) => {
    expect(describeUserAgent(ua)).toBe("Unknown browser");
  });
});

describe("parseUserAgent", () => {
  it("tells phones, tablets and desktops apart", () => {
    expect(parseUserAgent(UA.safariIphone).kind).toBe("phone");
    expect(parseUserAgent(UA.chromeAndroid).kind).toBe("phone");
    expect(parseUserAgent(UA.safariIpad).kind).toBe("tablet");
    expect(parseUserAgent(UA.chromeWindows).kind).toBe("desktop");
    expect(parseUserAgent("").kind).toBe("unknown");
  });
});
