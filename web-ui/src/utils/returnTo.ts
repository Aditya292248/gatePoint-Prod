// Where to send the browser after signing in. Same rules as the gateway's safeReturnPath
// (gateway/src/lib/returnPath.ts): only a same-origin relative path, so a crafted
// /dashboard?returnTo=//evil.example link can never send a signed-in user off the site.

export const MAX_RETURN_TO_LENGTH = 1024;

/** The sign-in page. It also creates accounts. */
export const LOGIN_PATH = '/dashboard';

const PROBE_ORIGIN = 'http://return-to.invalid';

/**
 * The normalized path when `value` is a safe same-origin relative path, otherwise undefined.
 * Rejects absolute and protocol-relative URLs, backslashes (browsers read "/\" as "//"),
 * whitespace and control characters, and anything not starting with a single "/".
 */
export function safeReturnTo(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_RETURN_TO_LENGTH) {
    return undefined;
  }
  if (!value.startsWith('/') || value.startsWith('//')) return undefined;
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
  return path.startsWith('//') ? undefined : path;
}

/** The sign-in page, coming back to `returnTo` afterwards (dropped when it is not safe). */
export function loginPathFor(returnTo: string): string {
  const safe = safeReturnTo(returnTo);
  return safe ? `${LOGIN_PATH}?${new URLSearchParams({ returnTo: safe }).toString()}` : LOGIN_PATH;
}
