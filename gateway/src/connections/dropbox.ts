/**
 * Dropbox as a connect provider ("Connect Dropbox"): a definition on the generic OAuth 2.0 helper
 * (oauth2.ts). One Dropbox connection per Dropbox account.
 *
 * Dropbox specifics: an app with scoped access, PKCE, and token_access_type=offline, so Dropbox returns
 * a refresh token next to a short-lived (about four hours) access token. Dropbox does not rotate the
 * refresh token on refresh. The account is read from users/get_current_account with the new access
 * token (account_info.read, which Dropbox grants every app), and checked against the account_id the
 * token response named. Access tokens are cached in this process's memory only; agents never see them.
 *
 * The app's key and secret come from the dashboard's Gateway setup or DROPBOX_APP_KEY and
 * DROPBOX_APP_SECRET (providers/setup.ts, providers/credentials.ts). The callback is
 * <PUBLIC_BASE_URL>/v1/connections/dropbox/callback, registered as a redirect URI of the app.
 *
 * Disconnect calls Dropbox's /2/auth/token/revoke with a fresh access token as a Bearer header, which
 * disables the refresh token behind it too. The user can also remove the app at
 * dropbox.com/account/connected_apps.
 */
import { DROPBOX_API_BASE_URL } from "@gatepoint/connectors";
import { z } from "zod";

import type { Config } from "../config";
import { providerCredentials } from "../providers/credentials";
import { createOAuth2Provider, OAuth2AuthorizationError, revokeRequest, type OAuth2ClientConfig } from "./oauth2";
import { OUTBOUND_HTTP_TIMEOUT_MS } from "../lib/http";
import { connectCallbackPath } from "../providers/callbackPaths";

/** Connection.connectorId of a Dropbox connection. */
export const DROPBOX_PROVIDER_ID = "dropbox";
export const DROPBOX_CALLBACK_PATH = connectCallbackPath("dropbox");

export const DROPBOX_ENDPOINT_DEFAULTS = Object.freeze({
  authUrl: "https://www.dropbox.com/oauth2/authorize",
  tokenUrl: `${DROPBOX_API_BASE_URL}/oauth2/token`,
  apiUrl: DROPBOX_API_BASE_URL,
});

/**
 * Where the flow talks to Dropbox. Tests (and staging) point these at a stand-in with
 * DROPBOX_AUTH_URL, DROPBOX_TOKEN_URL and DROPBOX_API_URL; nothing else should set them.
 */
function endpoints(): { authUrl: string; tokenUrl: string; apiUrl: string } {
  const env = (name: string) => process.env[name]?.trim() || undefined;
  return {
    authUrl: env("DROPBOX_AUTH_URL") ?? DROPBOX_ENDPOINT_DEFAULTS.authUrl,
    tokenUrl: env("DROPBOX_TOKEN_URL") ?? DROPBOX_ENDPOINT_DEFAULTS.tokenUrl,
    apiUrl: (env("DROPBOX_API_URL") ?? DROPBOX_ENDPOINT_DEFAULTS.apiUrl).replace(/\/+$/, ""),
  };
}

// One client object per set of values, so the helper sees the same client until a save changes it.
let cachedClient: { key: string; client: OAuth2ClientConfig } | null = null;

/** The Dropbox app on this gateway, or null when its key and secret are not set. */
export function dropboxClient(config: Config): OAuth2ClientConfig | null {
  const values = providerCredentials(DROPBOX_PROVIDER_ID);
  if (!values?.appKey || !values.appSecret) return null;
  const { authUrl, tokenUrl } = endpoints();
  const redirectUri = `${config.oauth.publicBaseUrl}${DROPBOX_CALLBACK_PATH}`;
  const key = JSON.stringify([values.appKey, values.appSecret, redirectUri, authUrl, tokenUrl]);
  if (cachedClient?.key !== key) {
    cachedClient = {
      key,
      client: Object.freeze({
        clientId: values.appKey,
        clientSecret: values.appSecret,
        redirectUri,
        authUrl,
        tokenUrl,
      }),
    };
  }
  return cachedClient.client;
}

const currentAccountSchema = z.object({
  account_id: z.string().min(1).max(255),
  email: z.string().email().max(320),
  email_verified: z.boolean().optional(),
});

/** Which Dropbox account signed in: users/get_current_account with the new access token. */
async function currentAccount(accessToken: string, expectedAccountId: unknown) {
  let body: unknown;
  try {
    const response = await fetch(`${endpoints().apiUrl}/2/users/get_current_account`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(OUTBOUND_HTTP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body = await response.json();
  } catch {
    throw new OAuth2AuthorizationError("account_lookup_failed", "Could not read the Dropbox account.");
  }
  const parsed = currentAccountSchema.safeParse(body);
  if (!parsed.success) {
    throw new OAuth2AuthorizationError("account_lookup_failed", "Dropbox's account answer is malformed.");
  }
  if (typeof expectedAccountId === "string" && expectedAccountId !== parsed.data.account_id) {
    throw new OAuth2AuthorizationError("account_lookup_failed", "The Dropbox account does not match the token.");
  }
  return { externalAccountId: parsed.data.account_id, externalEmail: parsed.data.email.toLowerCase() };
}

/** Revokes a Dropbox access token and the refresh token it came from. True when Dropbox accepted it. */
export function revokeDropboxToken(accessToken: string, fetchImpl?: typeof fetch): Promise<boolean> {
  return revokeRequest(
    `${endpoints().apiUrl}/2/auth/token/revoke`,
    { method: "POST", headers: { Authorization: `Bearer ${accessToken}` } },
    fetchImpl,
  );
}

export const dropboxProvider = createOAuth2Provider({
  id: DROPBOX_PROVIDER_ID,
  name: "Dropbox",
  // Env or dashboard (providers/credentials.ts), read on every request: a save applies at once.
  client: dropboxClient,
  notConfigured: "set DROPBOX_APP_KEY and DROPBOX_APP_SECRET, or save them in Gateway setup",
  identityScopes: ["account_info.read"],
  pkce: true,
  clientAuth: "body",
  // A refresh token next to the short-lived access token.
  authorizeParams: { token_access_type: "offline" },
  identifyAccount: (tokens) => currentAccount(tokens.accessToken, tokens.body.account_id),
  refreshToken: "required",
  revokeToken: { with: "access_token", revoke: (token) => revokeDropboxToken(token) },
});
