interface HeaderReader {
  get(name: string): string | null;
}

// Vercel sets x-vercel-forwarded-for itself, so it is the only client address
// trusted in production. The generic proxy headers are client-controlled when
// no trusted proxy rewrites them, so they are honored only outside production.
const PRODUCTION_FORWARDED_HEADER_NAMES = ["x-vercel-forwarded-for"] as const;
const FORWARDED_HEADER_NAMES = [
  "x-vercel-forwarded-for",
  "x-forwarded-for",
  "x-real-ip",
] as const;
const FORWARDED_ADDRESS_SEPARATOR = ",";
const MAX_CLIENT_ADDRESS_LENGTH = 128;

const getClientAddress = (
  requestHeaders: HeaderReader,
  environment = process.env.NODE_ENV
): string => {
  const headerNames =
    environment === "production"
      ? PRODUCTION_FORWARDED_HEADER_NAMES
      : FORWARDED_HEADER_NAMES;
  for (const headerName of headerNames) {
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
