// Where a browser flow may send the user back to in the web app (after signing in, or after
// "Connect Gmail" started from the consent screen). Only a same-origin relative path is
// accepted: the gateway prefixes it with WEB_APP_URL itself, so a value can never pick the host.
// web-ui/src/utils/returnTo.ts applies the same rules in the browser.

export const MAX_RETURN_PATH_LENGTH = 1024;

// Any base works: it only lets URL() resolve the path, and must still be the origin afterwards.
const PROBE_ORIGIN = "http://return-path.invalid";

/**
 * The normalized path (pathname, query and fragment) when `value` is a safe same-origin
 * relative path, otherwise undefined. Rejected: absolute URLs (`https://evil.com`),
 * protocol-relative ones (`//evil.com`), anything with a backslash (`/\evil.com`, which
 * browsers treat as `//`), control characters or whitespace, and values that do not start
 * with a single `/`.
 */
export function safeReturnPath(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RETURN_PATH_LENGTH) {
    return undefined;
  }
  if (!value.startsWith("/") || value.startsWith("//")) return undefined;
  // Browsers turn "\" into "/" in http(s) URLs and drop tabs and newlines, so "/\evil.com" and
  // "/\t/evil.com" would become "//evil.com".
  // eslint-disable-next-line no-control-regex
  if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return undefined;

  let url: URL;
  try {
    url = new URL(value, PROBE_ORIGIN);
  } catch {
    return undefined;
  }
  if (url.origin !== PROBE_ORIGIN) return undefined;
  const path = `${url.pathname}${url.search}${url.hash}`;
  // Dot segments can collapse "/.//evil.com" into "//evil.com".
  return path.startsWith("//") ? undefined : path;
}
