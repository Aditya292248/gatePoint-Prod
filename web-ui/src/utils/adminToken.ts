const ADMIN_TOKEN_COOKIE = 'adminToken';
const DEFAULT_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

const buildCookieString = (token: string, maxAgeSeconds: number) => {
  const encodedToken = encodeURIComponent(token);
  const attributes = [
    `${ADMIN_TOKEN_COOKIE}=${encodedToken}`,
    'path=/',
    `max-age=${maxAgeSeconds}`,
    'sameSite=Strict',
  ];

  if (window.location.protocol === 'https:') {
    attributes.push('secure');
  }

  return attributes.join('; ');
};

export const setAdminTokenCookie = (token: string, maxAgeSeconds: number = DEFAULT_MAX_AGE_SECONDS) => {
  document.cookie = buildCookieString(token, maxAgeSeconds);
};

export const getAdminTokenCookie = () => {
  const cookies = document.cookie ? document.cookie.split('; ') : [];
  for (const cookie of cookies) {
    const [name, ...rest] = cookie.split('=');
    if (name === ADMIN_TOKEN_COOKIE) {
      const value = rest.join('=');
      return decodeURIComponent(value);
    }
  }
  return '';
};

export const clearAdminTokenCookie = () => {
  document.cookie = `${ADMIN_TOKEN_COOKIE}=; path=/; max-age=0; sameSite=Strict`;
};
