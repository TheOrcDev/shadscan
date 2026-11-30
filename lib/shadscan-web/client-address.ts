interface HeaderReader {
  get(name: string): string | null;
}

const FORWARDED_HEADER_NAMES = [
  "x-vercel-forwarded-for",
  "x-forwarded-for",
  "x-real-ip",
] as const;
const FORWARDED_ADDRESS_SEPARATOR = ",";
const MAX_CLIENT_ADDRESS_LENGTH = 128;

const getClientAddress = (requestHeaders: HeaderReader): string => {
  for (const headerName of FORWARDED_HEADER_NAMES) {
    const address = requestHeaders
      .get(headerName)
      ?.split(FORWARDED_ADDRESS_SEPARATOR, 1)[0]
      ?.trim();
    if (address) {
      return address.slice(0, MAX_CLIENT_ADDRESS_LENGTH);
    }
  }

  return "unknown";
};

export type { HeaderReader };
export { getClientAddress };
