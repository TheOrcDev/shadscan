import { isIP } from "node:net";

/**
 * Rate limits are keyed by client network rather than by raw address. IPv4
 * clients keep their single address. IPv6 subscribers are commonly delegated
 * at least one /64, so every address inside that /64 shares one identity;
 * IPv4-mapped IPv6 addresses are treated as the embedded IPv4 address.
 * Anything that does not parse as an IP address shares the "unknown" bucket.
 */
const UNKNOWN_CLIENT_NETWORK = "unknown";
const IPV6_HEXTET_COUNT = 8;
const IPV6_PREFIX_HEXTETS = 4;
const IPV4_MAPPED_MARKER = 0xff_ff;
const IPV4_MAPPED_MARKER_INDEX = 5;
const BYTE_RANGE = 256;
const BRACKETED_ADDRESS_PATTERN = /^\[([^\]]+)\](?::\d{1,5})?$/;
const IPV4_WITH_PORT_PATTERN = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/;
const HEX_RADIX = 16;

const stripAddressDecorations = (value: string): string => {
  const bracketed = BRACKETED_ADDRESS_PATTERN.exec(value);
  if (bracketed?.[1]) {
    return bracketed[1];
  }
  const ipv4WithPort = IPV4_WITH_PORT_PATTERN.exec(value);
  if (ipv4WithPort?.[1]) {
    return ipv4WithPort[1];
  }
  return value;
};

const stripZoneId = (value: string): string => {
  const zoneIndex = value.indexOf("%");
  return value.includes(":") && zoneIndex !== -1
    ? value.slice(0, zoneIndex)
    : value;
};

const parseHextetGroups = (value: string): number[] =>
  value === ""
    ? []
    : value.split(":").map((group) => Number.parseInt(group, HEX_RADIX));

/** Expands a validated IPv6 address into its eight 16-bit groups. */
const toIpv6Hextets = (address: string): number[] => {
  let text = address.toLowerCase();
  const embeddedIpv4: number[] = [];
  const lastColonIndex = text.lastIndexOf(":");
  const lastGroup = text.slice(lastColonIndex + 1);
  if (lastGroup.includes(".")) {
    const [first = 0, second = 0, third = 0, fourth = 0] = lastGroup
      .split(".")
      .map(Number);
    embeddedIpv4.push(first * BYTE_RANGE + second, third * BYTE_RANGE + fourth);
    text = text.slice(0, lastColonIndex + 1);
    if (!text.endsWith("::")) {
      text = text.slice(0, -1);
    }
  }

  const compressionIndex = text.indexOf("::");
  if (compressionIndex === -1) {
    return [...parseHextetGroups(text), ...embeddedIpv4];
  }

  const head = parseHextetGroups(text.slice(0, compressionIndex));
  const tail = [
    ...parseHextetGroups(text.slice(compressionIndex + 2)),
    ...embeddedIpv4,
  ];
  const zeroCount = IPV6_HEXTET_COUNT - head.length - tail.length;
  if (zeroCount < 0) {
    return [];
  }
  return [...head, ...Array.from({ length: zeroCount }, () => 0), ...tail];
};

const isIpv4Mapped = (hextets: readonly number[]): boolean =>
  hextets.slice(0, IPV4_MAPPED_MARKER_INDEX).every((group) => group === 0) &&
  hextets[IPV4_MAPPED_MARKER_INDEX] === IPV4_MAPPED_MARKER;

const formatMappedIpv4 = (hextets: readonly number[]): string => {
  const high = hextets[6] ?? 0;
  const low = hextets[7] ?? 0;
  return [
    Math.floor(high / BYTE_RANGE),
    high % BYTE_RANGE,
    Math.floor(low / BYTE_RANGE),
    low % BYTE_RANGE,
  ].join(".");
};

/**
 * Returns the canonical rate-limit network for a client address: the IPv4
 * address itself, or the IPv6 /64 prefix written as `a:b:c:d::/64` with
 * lowercase, unpadded groups.
 */
const normalizeClientNetwork = (clientAddress: string): string => {
  const candidate = stripZoneId(stripAddressDecorations(clientAddress.trim()));
  const family = isIP(candidate);
  if (family === 4) {
    return candidate;
  }
  if (family !== 6) {
    return UNKNOWN_CLIENT_NETWORK;
  }

  const hextets = toIpv6Hextets(candidate);
  if (
    hextets.length !== IPV6_HEXTET_COUNT ||
    hextets.some((group) => !Number.isInteger(group))
  ) {
    return UNKNOWN_CLIENT_NETWORK;
  }
  if (isIpv4Mapped(hextets)) {
    return formatMappedIpv4(hextets);
  }

  const prefix = hextets
    .slice(0, IPV6_PREFIX_HEXTETS)
    .map((group) => group.toString(HEX_RADIX))
    .join(":");
  return `${prefix}::/64`;
};

export { normalizeClientNetwork, UNKNOWN_CLIENT_NETWORK };
