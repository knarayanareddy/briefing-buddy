import { assertSafeFetchUrl } from "./ssrfGuard.ts";

export interface SafeFetchOptions {
  /** Maximum redirect hops to follow after validating each Location. Default 3. */
  maxRedirects?: number;
}

/**
 * Fetch a user-supplied URL with SSRF protection.
 *
 * - Validates the initial URL with assertSafeFetchUrl.
 * - Uses `redirect: "manual"` so an allowed public URL cannot redirect to a
 *   private/metadata address behind our back.
 * - Resolves and re-validates every redirect target; non-http(s) or private
 *   targets throw.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: SafeFetchOptions = {}
): Promise<Response> {
  const maxRedirects = opts.maxRedirects ?? 3;
  let currentUrl = assertSafeFetchUrl(rawUrl);
  let method = (init.method || "GET").toUpperCase();
  let body: BodyInit | null | undefined = init.body;
  const headers = new Headers(init.headers);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(currentUrl, {
      ...init,
      method,
      body,
      headers,
      redirect: "manual",
    });

    const isRedirect = response.status >= 300 && response.status < 400;
    if (!isRedirect) return response;

    const location = response.headers.get("location");
    if (!location) return response;

    if (hop === maxRedirects) {
      throw new Error("Too many redirects");
    }

    // Discard the redirect body before following it.
    try {
      await response.body?.cancel();
    } catch {
      // ignore
    }

    let nextUrl: string;
    try {
      nextUrl = new URL(location, currentUrl).toString();
    } catch {
      throw new Error("Invalid redirect URL");
    }
    currentUrl = assertSafeFetchUrl(nextUrl);

    // 303 always switches to GET; 301/302 do the same for non-GET/HEAD bodies.
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && method !== "GET" && method !== "HEAD")
    ) {
      method = "GET";
      body = undefined;
      headers.delete("content-type");
      headers.delete("content-length");
    }
  }

  throw new Error("Too many redirects");
}
