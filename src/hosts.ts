import { isIP } from "node:net";

/** The port used when an allowlist entry gives none: HTTPS. */
export const DEFAULT_PORT = 443;

/** One allowlist entry: a host name, or *.domain for every name below that domain, and a port. */
export interface AllowRule {
  host: string;
  port: number;
}

const HOST_NAME = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const HIGHEST_PORT = 65_535;
const DECIMAL_DIGITS = /^\d+$/u;

/** Reads a port written as text and checks that it is a valid TCP port: decimal digits only, so 1e3 or 0x1bb are not ports. */
function readPort(text: string, entry: string): number {
  const port = Number(text);
  const isValidPort = DECIMAL_DIGITS.test(text) && port >= 1 && port <= HIGHEST_PORT;
  if (!isValidPort) {
    throw new RangeError(`"${entry}" has a wrong port: use a number from 1 to 65535.`);
  }
  return port;
}

/** The written form of an IPv6 address in brackets with an optional port, such as [2001:db8::1]:8443. */
const BRACKETED_HOST = /^\[([^\]]*)\](?::(.*))?$/u;

/** Reads the entry of an IPv6 address, bare or in brackets with an optional port, or returns undefined for any other entry. */
function parseIpv6Rule(lowerEntry: string, entry: string): AllowRule | undefined {
  const bracketed = BRACKETED_HOST.exec(lowerEntry);
  const address = bracketed === null ? lowerEntry : (bracketed[1] as string);
  if (isIP(address) !== 6) {
    return undefined;
  }
  const portText = bracketed?.[2];
  return { host: canonicalIpv6(address), port: portText === undefined ? DEFAULT_PORT : readPort(portText, entry) };
}

/** Reads one allowlist entry such as "registry.npmjs.org", "*.github.com", "example.com:8443" or "[2001:db8::1]:8443". */
export function parseAllowRule(entry: string): AllowRule {
  const lowerEntry = entry.trim().toLowerCase();
  if (lowerEntry.includes("/")) {
    throw new RangeError(`"${entry}" is an address: give the host name only, for example example.com.`);
  }
  const ipv6Rule = parseIpv6Rule(lowerEntry, entry);
  if (ipv6Rule !== undefined) {
    return ipv6Rule;
  }
  const separator = lowerEntry.lastIndexOf(":");
  const hasPort = separator > 0;
  const host = hasPort ? lowerEntry.slice(0, separator) : lowerEntry;
  const port = hasPort ? readPort(lowerEntry.slice(separator + 1), entry) : DEFAULT_PORT;
  const isValidHost = HOST_NAME.test(host) || isIP(host) === 4;
  if (!isValidHost) {
    throw new RangeError(`"${entry}" is not a host name, a *.domain pattern or an IP address.`);
  }
  if (host.startsWith("*.") && !host.includes(".", 2)) {
    throw new RangeError(`"${entry}" would allow every site under .${host.slice(2)}: give a domain below it, for example *.example.${host.slice(2)}.`);
  }
  return { host, port };
}

/** Tells whether a host name is covered by one rule host, exactly or below a *.domain pattern. */
function hostMatches(ruleHost: string, host: string): boolean {
  if (ruleHost.startsWith("*.")) {
    return host.endsWith(ruleHost.slice(1));
  }
  return ruleHost === host;
}

/** Tells whether the connection to host:port is allowed by at least one rule. */
export function isAllowed(rules: AllowRule[], host: string, port: number): boolean {
  const lowerHost = normalizeHost(host);
  for (const rule of rules) {
    const isMatch = rule.port === port && hostMatches(rule.host, lowerHost);
    if (isMatch) {
      return true;
    }
  }
  return false;
}

/** Writes a host name in lower case, without a final dot, and an IPv6 address in its short canonical form without brackets. */
export function normalizeHost(host: string): string {
  const lowerHost = host.toLowerCase().replace(/\.$/u, "");
  const withoutBrackets = lowerHost.replace(/^\[(.*)\]$/u, "$1");
  return isIP(withoutBrackets) === 6 ? canonicalIpv6(withoutBrackets) : withoutBrackets;
}

const PRIVATE_IPV4 = [
  /^10\./u,
  /^127\./u,
  /^0\./u,
  /^169\.254\./u,
  /^192\.168\./u,
  /^172\.(?:1[6-9]|2\d|3[01])\./u,
  /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./u,
  /^192\.0\.0\./u,
  /^192\.0\.2\./u,
  /^198\.1[89]\./u,
  /^198\.51\.100\./u,
  /^203\.0\.113\./u,
  /^192\.88\.99\./u,
  /^192\.31\.196\./u,
  /^192\.52\.193\./u,
  /^192\.175\.48\./u,
  /^2(?:2[4-9]|3\d|4\d|5[0-5])\./u,
];
const PRIVATE_IPV6 = [/^::1?$/u, /^f[cd]/u, /^fe[89ab]/u, /^::ffff:/u, /^2001:db8:/u, /^2001:(?::|0:)/u, /^2002:/u, /^100::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,3})?$/u, /^fe[c-f]/u, /^ff/u];

/** Tells whether a text matches a pattern, used to test an address against a list of patterns. */
function matchesPattern(this: string, pattern: RegExp): boolean {
  return pattern.test(this);
}

/** Writes an IPv6 address in its short canonical form, so that 0:0:0:0:0:0:0:1 and ::1 are read the same way. */
function canonicalIpv6(address: string): string {
  try {
    return new URL(`http://[${address}]`).hostname.slice(1, -1);
  } catch {
    return address;
  }
}

/** The prefix of the NAT64 addresses (RFC 6052), which carry an IPv4 address in their last 32 bits. */
const NAT64_PREFIX = "64:ff9b::";

/** The most that a NAT64 address can write after its prefix once canonical: two groups of four hexadecimal digits. */
const NAT64_TAIL = /^(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})?)?$/u;

/** Returns the IPv4 address that a canonical NAT64 address carries, or undefined when the address is not a NAT64 one. */
function embeddedIpv4(canonical: string): string | undefined {
  if (!canonical.startsWith(NAT64_PREFIX)) {
    return undefined;
  }
  const tail = canonical.slice(NAT64_PREFIX.length);
  if (!NAT64_TAIL.test(tail)) {
    return undefined;
  }
  const groups = tail === "" ? [] : tail.split(":");
  const [high = "0", low = "0"] = groups.length === 1 ? ["0", ...groups] : groups;
  const value = Number.parseInt(high, 16) * 0x1_0000 + Number.parseInt(low, 16);
  return [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff].join(".");
}

/**
 * Tells whether an IP address belongs to the computer, the local network or the container network,
 * which the proxy never reaches so that the agent cannot attack local services.
 */
export function isPrivateAddress(address: string): boolean {
  const lowerAddress = address.toLowerCase();
  if (isIP(lowerAddress) === 4) {
    return PRIVATE_IPV4.some(matchesPattern, lowerAddress);
  }
  const canonical = canonicalIpv6(lowerAddress);
  const embedded = embeddedIpv4(canonical);
  if (embedded !== undefined) {
    return isPrivateAddress(embedded);
  }
  return PRIVATE_IPV6.some(matchesPattern, canonical);
}
