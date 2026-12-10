/**
 * HubSpot as a connect provider ("Connect HubSpot"): a public app's authorization code grant on the
 * generic OAuth 2.0 helper (oauth2.ts). One connection per HubSpot user and account (portal).
 *
 * HubSpot specifics (developers.hubspot.com, "Working with OAuth"):
 * - authorize at app.hubspot.com/oauth/authorize; no PKCE; `scope` is space separated and every scope
 *   asked for is required, so the install fails rather than granting part of them;
 * - the token endpoint takes a form with client_id and client_secret in the body, and answers with
 *   access_token, refresh_token and expires_in (30 minutes) but no `scope`, so the granted scopes are
 *   the ones asked for;
 * - which account signed in comes from GET /oauth/v1/access-tokens/<token> (hub_id, user_id, user);
 * - disconnect revokes the refresh token with a DELETE to /oauth/v1/refresh-tokens/<token> (HubSpot's
 *   refresh tokens never expire, so one left valid would outlive the connection).
 *
 * Credentials come from HUBSPOT_CLIENT_ID and HUBSPOT_CLIENT_SECRET, or from the dashboard's Gateway
 * setup (HUBSPOT_SETUP), read on every request so a save applies at once.
 */
import { z } from "zod";

import { providerCredentials } from "../providers/credentials";
import {
  createOAuth2Provider,
  OAuth2AuthorizationError,
  revokeRequest,
  type OAuth2Account,
  type OAuth2ClientConfig,
} from "./oauth2";
import { OUTBOUND_HTTP_TIMEOUT_MS } from "../lib/http";
import { connectCallbackPath } from "../providers/callbackPaths";
import { getConfig } from "../config";

/** Connection.connectorId of a HubSpot connection. */
export const HUBSPOT_PROVIDER_ID = "hubspot";

export const HUBSPOT_CALLBACK_PATH = connectCallbackPath("hubspot");

export const HUBSPOT_ENDPOINTS = Object.freeze({
  authUrl: "https://app.hubspot.com/oauth/authorize",
  tokenUrl: "https://api.hubapi.com/oauth/v1/token",
  // The access token's metadata: which account and user it is for.
  tokenInfoUrl: "https://api.hubapi.com/oauth/v1/access-tokens",
  // DELETE <this>/<refresh token> revokes it.
  refreshTokensUrl: "https://api.hubapi.com/oauth/v1/refresh-tokens",
});

/** Revokes a HubSpot refresh token (and so the app's access through it). True when HubSpot accepted it. */
export function revokeHubSpotToken(
  refreshToken: string,
  options: { refreshTokensUrl?: string; fetch?: typeof fetch } = {},
): Promise<boolean> {
  const url = `${options.refreshTokensUrl ?? HUBSPOT_ENDPOINTS.refreshTokensUrl}/${encodeURIComponent(refreshToken)}`;
  return revokeRequest(url, { method: "DELETE" }, options.fetch);
}

/**
 * This gateway's HubSpot client from the provider's credentials (environment or dashboard), or null
 * when they are not set. HUBSPOT_REDIRECT_URI overrides the callback built from PUBLIC_BASE_URL.
 */
export function hubspotClient(
  credentials: Readonly<Record<string, string>> | null,
  publicBaseUrl: string,
  /** Overrides HUBSPOT_REDIRECT_URI (tests); null means none. */
  redirectUri?: string | null,
): OAuth2ClientConfig | null {
  const clientId = credentials?.clientId?.trim();
  const clientSecret = credentials?.clientSecret?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri:
      (redirectUri === undefined ? getConfig().connectProviders.redirectUris.hubspot : redirectUri) ??
      `${publicBaseUrl}${HUBSPOT_CALLBACK_PATH}`,
    authUrl: HUBSPOT_ENDPOINTS.authUrl,
    tokenUrl: HUBSPOT_ENDPOINTS.tokenUrl,
  };
}

const tokenInfoSchema = z.object({
  hub_id: z.number().int().positive(),
  user_id: z.number().int().positive().optional(),
  user: z.string().min(1).max(320).optional(),
  hub_domain: z.string().max(255).optional(),
});

/**
 * Which HubSpot user and account an access token is for. The account id is "<hub_id>:<user_id>", so
 * two people connecting the same portal get a connection each; the label is the user's email (or the
 * portal's domain). Throws account_lookup_failed when HubSpot does not say.
 */
export async function identifyHubSpotAccount(
  accessToken: string,
  options: { tokenInfoUrl?: string; fetch?: typeof fetch } = {},
): Promise<OAuth2Account> {
  const url = `${options.tokenInfoUrl ?? HUBSPOT_ENDPOINTS.tokenInfoUrl}/${encodeURIComponent(accessToken)}`;
  let body: unknown;
  try {
    const response = await (options.fetch ?? fetch)(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(OUTBOUND_HTTP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`status ${response.status}`);
    body = await response.json();
  } catch {
    throw new OAuth2AuthorizationError("account_lookup_failed", "HubSpot did not say which account signed in.");
  }
  const parsed = tokenInfoSchema.safeParse(body);
  if (!parsed.success) {
    throw new OAuth2AuthorizationError("account_lookup_failed", "HubSpot's account details are missing or malformed.");
  }
  const { hub_id, user_id, user, hub_domain } = parsed.data;
  return {
    externalAccountId: user_id === undefined ? String(hub_id) : `${hub_id}:${user_id}`,
    externalEmail: (user ?? hub_domain ?? `HubSpot account ${hub_id}`).toLowerCase(),
  };
}

export const hubspotProvider = createOAuth2Provider({
  id: HUBSPOT_PROVIDER_ID,
  name: "HubSpot",
  client: (config) => hubspotClient(providerCredentials(HUBSPOT_PROVIDER_ID), config.oauth.publicBaseUrl),
  notConfigured: "set HUBSPOT_CLIENT_ID and HUBSPOT_CLIENT_SECRET",
  // Added to every public app by HubSpot; asking for it keeps the install's scope list explicit.
  identityScopes: ["oauth"],
  pkce: false,
  clientAuth: "body",
  identifyAccount: (tokens) => identifyHubSpotAccount(tokens.accessToken),
  refreshToken: "required",
  revokeToken: { with: "refresh_token", revoke: (token) => revokeHubSpotToken(token) },
});
