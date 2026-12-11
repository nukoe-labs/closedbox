import { describe, expect, it } from "vitest";
import { isAllowed, isPrivateAddress, normalizeHost, parseAllowRule } from "../src/hosts.js";

/** Checks the accepted allowlist entries. */
function readsAllowRules(): void {
  expect(parseAllowRule(" Registry.NPMJS.org ")).toEqual({ host: "registry.npmjs.org", port: 443 });
  expect(parseAllowRule("*.github.com")).toEqual({ host: "*.github.com", port: 443 });
  expect(parseAllowRule("example.com:8080")).toEqual({ host: "example.com", port: 8080 });
  expect(parseAllowRule("10.0.0.1:80")).toEqual({ host: "10.0.0.1", port: 80 });
}

/** Checks that wrong entries are refused. */
function refusesWrongRules(): void {
  expect(parseAllowRule.bind(undefined, "exa mple.com")).toThrow("not a host name");
  expect(parseAllowRule.bind(undefined, "https://example.com/path")).toThrow("is an address: give the host name only");
  expect(parseAllowRule.bind(undefined, "example.com/path")).toThrow("is an address");
  expect(parseAllowRule.bind(undefined, "example.com:0")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "example.com:70000")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "example.com:1e3")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "example.com:0x1bb")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "example.com:+80")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "example.com:8 0")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "example.com:")).toThrow("wrong port");
  expect(parseAllowRule("example.com:08443")).toEqual({ host: "example.com", port: 8443 });
  expect(parseAllowRule.bind(undefined, "[example.com]:443")).toThrow("not a host name");
  expect(parseAllowRule.bind(undefined, "[2001:db8::1")).toThrow("not a host name");
  expect(parseAllowRule.bind(undefined, "[2001:db8::1]:0")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "[2001:db8::1]:x")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "2001:db8::1::")).toThrow("wrong port");
  expect(parseAllowRule.bind(undefined, "*.com")).toThrow("every site under .com");
  expect(parseAllowRule.bind(undefined, " *.COM:8443 ")).toThrow("every site under .com");
  expect(parseAllowRule("*.example.com")).toEqual({ host: "*.example.com", port: 443 });
}

/** Checks that an IPv6 address is read as an address, bare or in brackets with an optional port, and never split into host and port. */
function readsIpv6Rules(): void {
  expect(parseAllowRule("2001:db8::1:2")).toEqual({ host: "2001:db8::1:2", port: 443 });
  expect(parseAllowRule("2001:db8::1")).toEqual({ host: "2001:db8::1", port: 443 });
  expect(parseAllowRule("[2001:db8::1]")).toEqual({ host: "2001:db8::1", port: 443 });
  expect(parseAllowRule("[2001:db8::1]:8443")).toEqual({ host: "2001:db8::1", port: 8443 });
  expect(parseAllowRule(" [2001:DB8:0::1]:8443 ")).toEqual({ host: "2001:db8::1", port: 8443 });
  expect(parseAllowRule("[::1]:443")).toEqual({ host: "::1", port: 443 });
  const rules = [parseAllowRule("[2001:db8::1:2]:8443")];
  expect(isAllowed(rules, "[2001:DB8:0:0:0:0:1:2]", 8443)).toBe(true);
  expect(isAllowed(rules, "2001:db8::1", 2)).toBe(false);
  expect(isAllowed(rules, "2001:db8::1:2", 443)).toBe(false);
}

/** Checks exact names, wildcard domains, ports and look-alike domains. */
function matchesHosts(): void {
  const rules = [parseAllowRule("api.example.com"), parseAllowRule("*.github.com"), parseAllowRule("plain.example:80")];
  expect(isAllowed(rules, "API.example.com.", 443)).toBe(true);
  expect(isAllowed(rules, "api.example.com", 80)).toBe(false);
  expect(isAllowed(rules, "codeload.github.com", 443)).toBe(true);
  expect(isAllowed(rules, "github.com", 443)).toBe(false);
  expect(isAllowed(rules, "evilgithub.com", 443)).toBe(false);
  expect(isAllowed(rules, "plain.example", 80)).toBe(true);
}

/** Checks the private and public addresses, in IPv4 and IPv6. */
function recognizesPrivateAddresses(): void {
  for (const address of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "0:0:0:0:0:0:0:1", "0000:0000:0000:0000:0000:0000:0000:0001", "0::1", "FE80:0:0:0:0:0:0:1", "0:0:0:0:0:0:0:0", "::ffff:7f00:1", "fe80::1%eth0", "64:ff9b::a9fe:a9fe", "64:ff9b::7f00:1", "64:ff9b::a00:1", "64:ff9b::", "64:ff9b::1", "64:ff9b:0:0:0:0:a9fe:a9fe", "64:ff9b::127.0.0.1"]) {
    expect(isPrivateAddress(address), address).toBe(true);
  }
  for (const address of ["1.1.1.1", "172.32.0.1", "2606:4700::1111", "64:ff9b::808:808", "64:ff9b::101:101", "64:ff9b::1:2:3"]) {
    expect(isPrivateAddress(address), address).toBe(false);
  }
  expect(normalizeHost("[::1]")).toBe("::1");
}

/** Checks the reserved ranges (benchmarking, IETF protocol, documentation, future use) and the addresses next to them. */
function recognizesReservedAddresses(): void {
  for (const address of ["192.0.0.8", "192.0.0.170", "192.0.2.1", "198.51.100.7", "203.0.113.9", "240.0.0.1", "255.255.255.255", "::ffff:198.18.0.1", "2001:db8::1", "2001:db8:ffff::1", "224.0.0.1", "239.255.255.255", "192.88.99.1", "192.31.196.1", "192.52.193.1", "192.175.48.1", "2002::1", "2002:7f00:1::", "2002:7F00:0001:0:0:0:0:0", "2001::1", "2001:0:4136:e378::", "2001:0000:4136:e378::", "2001:0:0:0:0:0:0:1", "2001:0000::1", "100::", "100::1", "100:0:0:0:1:2:3:4", "100::1:2:3:4", "fec0::1", "FEC0::1", "feff::1", "ff02::1", "FF00::", "ff0e::1", "fe80::1", "febf::1"]) {
    expect(isPrivateAddress(address), address).toBe(true);
  }
  // 198.18.0.0/15 stays allowed on purpose: fake-ip desktop proxies (Clash, Surge) resolve every domain there.
  for (const address of ["198.18.0.1", "198.19.255.255", "64:ff9b::c612:1", "64:ff9b::198.18.0.1", "8.8.8.8", "198.17.255.255", "198.20.0.0", "192.0.1.1", "192.0.3.1", "198.51.99.1", "198.51.101.1", "203.0.112.1", "203.0.114.1", "2001:db9::1", "2001:db7::1", "223.255.255.255", "192.88.98.1", "192.88.100.1", "192.31.195.1", "192.175.49.1", "2001:4860:4860::8888", "2001:4860::8888", "2001:1::1", "2001:2::1", "2003::1", "100:0:0:1::", "100:0:0:1:5:6:7:8", "100:1::1", "101::1", "fe7f::1"]) {
    expect(isPrivateAddress(address), address).toBe(false);
  }
}

describe("hosts", describeHosts);

/** Groups the host tests. */
function describeHosts(): void {
  it("reads allow rules", readsAllowRules);
  it("refuses wrong rules", refusesWrongRules);
  it("reads IPv6 addresses as addresses, not as a host and a port", readsIpv6Rules);
  it("matches hosts", matchesHosts);
  it("recognizes private addresses", recognizesPrivateAddresses);
  it("recognizes reserved addresses", recognizesReservedAddresses);
}
