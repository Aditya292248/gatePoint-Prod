// The portal session lives in the HttpOnly gp_session cookie, which JavaScript cannot
// read. The gateway also sets a readable gp_csrf cookie with the same lifetime; the UI
// echoes it in X-CSRF-Token on mutating requests (double-submit CSRF protection).
const CSRF_COOKIE = 'gp_csrf';

const readCookie = (name: string) => {
  if (typeof document === 'undefined' || !document.cookie) {
    return '';
  }

  for (const cookie of document.cookie.split(';')) {
    const [cookieName, ...rest] = cookie.trim().split('=');
    if (cookieName === name) {
      return decodeURIComponent(rest.join('='));
    }
  }
  return '';
};

export const getCsrfToken = () => readCookie(CSRF_COOKIE);

// gp_csrf is issued and cleared together with the session cookie, so its presence is
// the client-side "probably signed in" signal. The server remains the authority: a 401
// means the session is gone.
export const hasPortalSession = () => getCsrfToken().length > 0;

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Headers to add to a gateway request: X-CSRF-Token for state-changing methods.
export const csrfHeaders = (method: string | undefined): Record<string, string> => {
  const token = getCsrfToken();
  if (!token || !MUTATING_METHODS.has((method ?? 'GET').toUpperCase())) {
    return {};
  }
  return { 'X-CSRF-Token': token };
};
