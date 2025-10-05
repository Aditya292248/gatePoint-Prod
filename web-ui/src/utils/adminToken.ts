const ADMIN_TOKEN_COOKIE = 'adminToken';
const DEFAULT_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

let cachedAdminToken: string | null = null;

const isBrowser = () => typeof document !== 'undefined' && typeof window !== 'undefined';

const buildCookieString = (token: string, maxAgeSeconds: number) => {
  const encodedToken = encodeURIComponent(token);
  const attributes = [
    `${ADMIN_TOKEN_COOKIE}=${encodedToken}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'SameSite=Lax',
  ];

  if (isBrowser() && window.location.protocol === 'https:') {
    attributes.push('Secure');
  }

  return attributes.join('; ');
};

const readAdminTokenFromCookies = () => {
  if (!isBrowser() || !document.cookie) {
    return '';
  }

  const cookies = document.cookie.split(';');
  for (const cookie of cookies) {
    const [name, ...rest] = cookie.trim().split('=');
    if (name === ADMIN_TOKEN_COOKIE) {
      const value = rest.join('=');
      return decodeURIComponent(value);
    }
  }
  return '';
};

export const setAdminTokenCookie = (
  token: string,
  maxAgeSeconds: number = DEFAULT_MAX_AGE_SECONDS,
) => {
  if (!isBrowser()) {
    return;
  }

  document.cookie = buildCookieString(token, maxAgeSeconds);
  cachedAdminToken = token;
};

export const getAdminTokenCookie = () => {
  if (cachedAdminToken !== null) {
    return cachedAdminToken;
  }

  cachedAdminToken = readAdminTokenFromCookies();
  return cachedAdminToken;
};

export const refreshAdminTokenCookie = () => {
  cachedAdminToken = readAdminTokenFromCookies();
  return cachedAdminToken;
};

export const clearAdminTokenCookie = () => {
  if (!isBrowser()) {
    return;
  }

  document.cookie = `${ADMIN_TOKEN_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  cachedAdminToken = '';
};
