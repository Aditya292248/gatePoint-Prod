// The URLs of the authorization server and the protected resource (/mcp), all derived from
// PUBLIC_BASE_URL, and how a presented RFC 8707 resource indicator is compared to /mcp.
import type { Config } from "../config";
import { MCP_PATH } from "../mcp/paths";

export const PROTECTED_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";
export const AUTHORIZATION_SERVER_METADATA_PATH = "/.well-known/oauth-authorization-server";
/** Where /authorize sends the browser: the web app's consent screen (M4-3). */
export const CONSENT_PAGE_PATH = "/connect/consent";

export interface OAuthUrls {
  /** The issuer (RFC 8414) and base of every endpoint, e.g. https://gw.example.com/. */
  issuer: URL;
  /** The canonical URI of the MCP server: the audience every access token is bound to. */
  resource: URL;
  /** RFC 9728 metadata for /mcp, at the path-suffixed well-known URL. */
  protectedResourceMetadata: URL;
  /** The consent screen (without the request parameter). */
  consentPage: URL;
}

export function oauthUrlsFrom(config: Pick<Config, "oauth" | "webAppUrl">): OAuthUrls {
  const base = config.oauth.publicBaseUrl;
  return {
    issuer: new URL(`${base}/`),
    resource: new URL(`${base}${MCP_PATH}`),
    protectedResourceMetadata: new URL(`${base}${PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}`),
    consentPage: new URL(`${config.webAppUrl}${CONSENT_PAGE_PATH}`),
  };
}

/**
 * The comparable form of a resource indicator: scheme and host lowercased (URL does that),
 * default port dropped, no trailing slash. Undefined for anything that is not an absolute
 * http(s) URL without a fragment (RFC 8707 forbids fragments).
 */
function canonicalResource(value: string | URL): string | undefined {
  let url: URL;
  try {
    url = new URL(String(value));
  } catch {
    return undefined;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.hash || url.username || url.password) {
    return undefined;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}${url.search}`;
}

/** True when `presented` names the same resource as `expected` (the /mcp URL). */
export function isSameResource(presented: string | URL | undefined, expected: URL): boolean {
  if (presented === undefined) return false;
  const a = canonicalResource(presented);
  return a !== undefined && a === canonicalResource(expected);
}
