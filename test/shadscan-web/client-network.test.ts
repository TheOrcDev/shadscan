import { describe, expect, it } from "vitest";
import { normalizeClientNetwork } from "../../lib/shadscan-web/client-network";
import { getClientRateLimitKey } from "../../lib/shadscan-web/rate-limit";

const TEST_SALT = "a-secure-test-rate-limit-salt-value";

const keyFor = (address: string): string =>
  getClientRateLimitKey(address, TEST_SALT, "production");

describe("client network normalization", () => {
  it("keeps IPv4 addresses as single-address identities", () => {
    expect(normalizeClientNetwork("203.0.113.4")).toBe("203.0.113.4");
    expect(normalizeClientNetwork(" 203.0.113.4 ")).toBe("203.0.113.4");
    expect(normalizeClientNetwork("203.0.113.4:8443")).toBe("203.0.113.4");
    expect(keyFor("203.0.113.4")).not.toBe(keyFor("203.0.113.5"));
  });

  it("maps every address inside one IPv6 /64 to the same identity", () => {
    const addresses = [
      "2001:db8:1:2::1",
      "2001:db8:1:2:ffff:ffff:ffff:ffff",
      "2001:0DB8:0001:0002:0000:0000:0000:0001",
      "2001:db8:1:2:0:0:0:abcd",
      "[2001:db8:1:2::42]",
      "[2001:db8:1:2::42]:443",
      "2001:db8:1:2::42%eth0",
      "2001:db8:1:2:a:b:192.0.2.1",
    ];

    for (const address of addresses) {
      expect(normalizeClientNetwork(address)).toBe("2001:db8:1:2::/64");
    }
    expect(new Set(addresses.map(keyFor)).size).toBe(1);
  });

  it("distinguishes different IPv6 /64 prefixes", () => {
    expect(normalizeClientNetwork("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(keyFor("2001:db8:1:2::1")).not.toBe(keyFor("2001:db8:1:3::1"));
    expect(keyFor("2001:db8::1")).not.toBe(keyFor("2001:db8:0:1::1"));
  });

  it("canonicalizes compressed and expanded IPv6 prefixes identically", () => {
    expect(normalizeClientNetwork("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(
      normalizeClientNetwork("2001:0db8:0000:0000:0000:0000:0000:0001")
    ).toBe("2001:db8:0:0::/64");
    expect(normalizeClientNetwork("::1")).toBe("0:0:0:0::/64");
    expect(normalizeClientNetwork("fe80::")).toBe("fe80:0:0:0::/64");
  });

  it("treats IPv4-mapped IPv6 addresses as their IPv4 address", () => {
    expect(normalizeClientNetwork("::ffff:203.0.113.4")).toBe("203.0.113.4");
    expect(normalizeClientNetwork("::FFFF:cb00:7104")).toBe("203.0.113.4");
    expect(normalizeClientNetwork("[::ffff:203.0.113.4]:80")).toBe(
      "203.0.113.4"
    );
    expect(keyFor("::ffff:203.0.113.4")).toBe(keyFor("203.0.113.4"));
    expect(keyFor("::ffff:203.0.113.4")).not.toBe(keyFor("203.0.113.5"));
  });

  it("places empty and invalid input in the shared unknown bucket", () => {
    for (const address of [
      "",
      "   ",
      "unknown",
      "not-an-address",
      "203.0.113.256",
      "203.000.113.4",
      "2001:db8::1::2",
      "2001:db8:1:2:3:4:5:6:7",
      "[2001:db8::1",
      "x".repeat(128),
    ]) {
      expect(normalizeClientNetwork(address)).toBe("unknown");
      expect(keyFor(address)).toBe(keyFor("unknown"));
    }
  });
});
