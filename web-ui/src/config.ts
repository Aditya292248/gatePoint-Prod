// Gateway base URL, set at build time with VITE_API_URL (see .env.example).
// An unset or empty value falls back to the default, and any trailing slash is dropped
// so callers can append paths that start with `/`. "/" therefore means the page's own origin
// (requests go to /v1/...), for when a proxy serves the gateway there.
export const API_BASE_URL: string = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/+$/, '');

/** The project's source repository: the landing page's GitHub links and the docs the app links to. */
export const REPO_URL = 'https://github.com/Aditya292248/gatePoint-Prod';
