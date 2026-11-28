import { describe, expect, it } from "vitest";
import { formatIpAddress } from "@/lib/ip-address";

describe("formatIpAddress", () => {
  it.each([null, undefined, "", "  ", "unknown"])("reads %j as Unknown", (raw) => {
    expect(formatIpAddress(raw)).toBe("Unknown");
  });

  it.each(["::", "0000:0000:0000:0000:0000:0000:0000:0000", "0.0.0.0", "::ffff:0.0.0.0"])(
    "reads the unspecified address %s as Unknown",
    (raw) => {
      expect(formatIpAddress(raw)).toBe("Unknown");
    },
  );

  it("labels IPv4 loopback as local", () => {
    expect(formatIpAddress("127.0.0.1")).toBe("Local (127.0.0.1)");
  });

  it.each(["::1", "0000:0000:0000:0000:0000:0000:0000:0001", "[::1]"])(
    "labels IPv6 loopback %s as local",
    (raw) => {
      expect(formatIpAddress(raw)).toBe("Local (::1)");
    },
  );

  it.each([
    ["::ffff:127.0.0.1", "Local (127.0.0.1)"],
    ["::ffff:203.0.113.9", "203.0.113.9"],
    ["0000:0000:0000:0000:0000:ffff:cb00:7109", "203.0.113.9"],
  ])("shows the IPv4-mapped address %s as IPv4", (raw, expected) => {
    expect(formatIpAddress(raw)).toBe(expected);
  });

  it("keeps public IPv4 addresses as they are", () => {
    expect(formatIpAddress(" 198.51.100.7 ")).toBe("198.51.100.7");
  });

  it.each([
    ["2001:0DB8:0000:0000:0000:0000:0000:0042", "2001:db8::42"],
    ["2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"],
    ["fe80::1%eth0", "fe80::1"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2:3:4:5:6"],
  ])("compresses IPv6 %s", (raw, expected) => {
    expect(formatIpAddress(raw)).toBe(expected);
  });

  it("returns values that are not IP literals unchanged", () => {
    expect(formatIpAddress("proxy.internal")).toBe("proxy.internal");
    expect(formatIpAddress("1:2:3")).toBe("1:2:3");
  });
});
