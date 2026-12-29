/**
 * SSRF guard for server-side fetches of user-supplied URLs.
 *
 * Blocks: non-http(s) schemes, localhost / *.local hostnames, and
 * private/loopback/link-local/metadata IP literals (IPv4, IPv6 and
 * IPv4-mapped IPv6 forms). This stops the obvious attacks (127.0.0.1,
 * 169.254.169.254, RFC1918 ranges, ::ffff:127.0.0.1); DNS-name targets
 * that resolve into private ranges require egress controls at the platform
 * level and are out of scope here. Callers must also avoid automatic
 * redirects (see safeFetch.ts).
 */
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "0.0.0.0",
  "::1",
  "[::1]",
  "::",
  "[::]",
]);

const PRIVATE_IPV4 =
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

function isPrivateIpv4(host: string): boolean {
  return PRIVATE_IPV4.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^192\.0\.0\./.test(host) ||
    /^198\.1[89]\./.test(host) ||
    /^22[4-9]\.|^23\d\./.test(host) ||
    /^24\d\.|^25[0-5]\./.test(host);
}

/** Parse an IPv4 literal (dotted quad) into 4 octets, or null. */
function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

/** Convert a hex IPv4-mapped IPv6 board (e.g. "::ffff:7f00:1") to dotted IPv4. */
function ipv4FromMappedHex(h: string): string | null {
  const m = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!m) return null;
  const hi = parseInt(m[1], 16);
  const lo = parseInt(m[2], 16);
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

function isPrivateIpv6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "::1" || h === "::") return true;
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("fec0")) return true;

  // IPv4-mapped IPv6: ::ffff:127.0.0.1 or URL-normalized ::ffff:7f00:1
  if (h.startsWith("::ffff:")) {
    const suffix = h.slice("::ffff:".length);
    if (suffix.includes(".")) {
      return parseIpv4(suffix) ? isPrivateIpv4(suffix) : true;
    }
    const mapped = ipv4FromMappedHex(h);
    if (mapped) return isPrivateIpv4(mapped);
    return true; // unknown mapped form — fail closed
  }

  // IPv4-compatible IPv6 (deprecated): ::127.0.0.1
  if (h.startsWith("::") && h.slice(2).includes(".")) {
    const suffix = h.slice(2);
    return parseIpv4(suffix) ? isPrivateIpv4(suffix) : true;
  }

  return false;
}

/** Returns a normalized URL string, or throws when the URL is not allowed. */
export function assertSafeFetchUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http(s) URLs are allowed");
  }

  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("URL host is not allowed");
  }
  if (host.includes(":") || host.startsWith("[")) {
    if (isPrivateIpv6(host)) throw new Error("URL host resolves to a private network");
  } else if (parseIpv4(host) && isPrivateIpv4(host)) {
    throw new Error("URL host resolves to a private network");
  }

  return parsed.toString();
}
