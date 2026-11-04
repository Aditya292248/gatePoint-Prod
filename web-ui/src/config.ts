// Gateway base URL, set at build time with VITE_API_URL (see .env.example).
// An unset or empty value falls back to the default, and any trailing slash is dropped
// so callers can append paths that start with `/`.
export const API_BASE_URL: string = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/+$/, '');
