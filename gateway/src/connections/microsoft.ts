/**
 * Microsoft as a connect provider ("Connect Outlook"): the Microsoft identity platform's authorization
 * code grant (v2.0 endpoints) on the generic OAuth 2.0 helper (oauth2.ts). One connection per Microsoft
 * account serves every connector whose manifest connects through "microsoft" (Outlook Mail and Outlook
 * Calendar); connecting the second one asks for its Graph permissions and the account's grant grows.
 *
 * Microsoft specifics, from the identity platform documentation:
 * - authorize and token endpoints under login.microsoftonline.com/<tenant>/oauth2/v2.0; the tenant is
 *   "common" (work, school and personal accounts) unless MICROSOFT_TENANT names one;
 * - PKCE, and the client secret in the token request's form body;
 * - offline_access gives a refresh token, and refresh tokens rotate: the helper stores the new one;
 * - the token's `scope` lists the delegated Graph permissions granted, sometimes with the
 *   "https://graph.microsoft.com/" prefix, which is dropped so they compare with the actions' scopes;
 * - there is no RFC 7009 revocation endpoint, so disconnecting forgets the token here only (people
 *   remove the app at myapps.microsoft.com or account.live.com/consent/Manage);
 * - which account signed in comes from Graph's /me with the new access token (User.Read).
 *
 * Credentials come from MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET, or the dashboard's Gateway
 * setup (MICROSOFT_SETUP), read on every request so a save applies at once.
 */
import { z } from "zod";

import { providerCredentials } from "../providers/credentials";
import {
  createOAuth2Provider,
  OAuth2AuthorizationError,
  type OAuth2Account,
  type OAuth2ClientConfig,
  type OAuth2ProviderDefinition,
} from "./oauth2";
import { OUTBOUND_HTTP_TIMEOUT_MS } from "../lib/http";
import { connectCallbackPath } from "../providers/callbackPaths";
import { getConfig } from "../config";

/** Connection.connectorId of a Microsoft connection: the provider, shared by its connectors. */
export const MICROSOFT_PROVIDER_ID = "microsoft";
export const MICROSOFT_CALLBACK_PATH = connectCallbackPath("microsoft");

export interface MicrosoftEndpoints {
  authUrl: string;
  tokenUrl: string;
  /** Microsoft Graph's root, for /me. */
  graphUrl: string;
}

const GRAPH_PREFIX = "https://graph.microsoft.com/";

/** The endpoints for a tenant ("common", "organizations", "consumers" or a tenant id or domain). */
export function microsoftEndpoints(tenant = "common"): MicrosoftEndpoints {
  const base = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
  return { authUrl: `${base}/authorize`, tokenUrl: `${base}/token`, graphUrl: "https://graph.microsoft.com/v1.0" };
}

function configuredEndpoints(): MicrosoftEndpoints {
  return microsoftEndpoints(getConfig().connectProviders.microsoftTenant);
}

/** This gateway's Microsoft app, or null when its client id and secret are not set. */
export function microsoftClient(
  credentials: Readonly<Record<string, string>> | null,
  publicBaseUrl: string,
  endpoints?: MicrosoftEndpoints,
  /** Overrides MICROSOFT_REDIRECT_URI (tests); null means none. */
  redirectUri?: string | null,
): OAuth2ClientConfig | null {
  const clientId = credentials?.clientId?.trim();
  const clientSecret = credentials?.clientSecret?.trim();
  if (!clientId || !clientSecret) return null;
  const { authUrl, tokenUrl } = endpoints ?? configuredEndpoints();
  return {
    clientId,
    clientSecret,
    redirectUri:
      (redirectUri === undefined ? getConfig().connectProviders.redirectUris.microsoft : redirectUri) ??
      `${publicBaseUrl}${MICROSOFT_CALLBACK_PATH}`,
    authUrl,
    tokenUrl,
  };
}

/**
 * The granted scopes from a token's `scope`, without Graph's URL prefix, spelled the way the actions
 * spell them when they differ only in case ("mail.read" is Mail.Read). OpenID scopes are dropped.
 */
export function microsoftGrantedScopes(scope: string | undefined, requested: readonly string[]): string[] {
  if (scope === undefined) return [...requested];
  const byLower = new Map(requested.map((name) => [name.toLowerCase(), name]));
  return scope
    .split(" ")
    .filter(Boolean)
    .map((name) => (name.toLowerCase().startsWith(GRAPH_PREFIX) ? name.slice(GRAPH_PREFIX.length) : name))
    .filter((name) => !["openid", "profile", "email"].includes(name.toLowerCase()))
    .map((name) => byLower.get(name.toLowerCase()) ?? name);
}

const meSchema = z.object({
  id: z.string().min(1).max(255),
  mail: z.string().max(320).nullish(),
  userPrincipalName: z.string().max(320).nullish(),
  displayName: z.string().max(255).nullish(),
});

/** Which Microsoft account an access token is for: Graph's /me. */
export async function identifyMicrosoftAccount(
  accessToken: string,
  options: { graphUrl?: string; fetch?: typeof fetch } = {},
): Promise<OAuth2Account> {
  const graphUrl = (options.graphUrl ?? microsoftEndpoints().graphUrl).replace(/\/+$/, "");
  let body: unknown;
  try {
    const response = await (options.fetch ?? fetch)(`${graphUrl}/me?$select=id,mail,userPrincipalName,displayName`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(OUTBOUND_HTTP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body = await response.json();
  } catch {
    throw new OAuth2AuthorizationError("account_lookup_failed", "Could not read the Microsoft account.");
  }
  const parsed = meSchema.safeParse(body);
  if (!parsed.success) {
    throw new OAuth2AuthorizationError("account_lookup_failed", "Microsoft's account answer is malformed.");
  }
  const { id, mail, userPrincipalName, displayName } = parsed.data;
  return { externalAccountId: id, externalEmail: (mail || userPrincipalName || displayName || id).toLowerCase() };
}

/** The definition, with its endpoints and client injectable for tests against a local server. */
export function microsoftDefinition(
  endpoints?: MicrosoftEndpoints,
  client: OAuth2ProviderDefinition["client"] = (config) =>
    microsoftClient(providerCredentials(MICROSOFT_PROVIDER_ID), config.oauth.publicBaseUrl, endpoints),
): OAuth2ProviderDefinition {
  return {
    id: MICROSOFT_PROVIDER_ID,
    name: "Microsoft",
    client,
    notConfigured: "set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET, or save them under Gateway setup",
    // A refresh token, and the signed-in user's profile to tell which account this is.
    identityScopes: ["offline_access", "User.Read"],
    pkce: true,
    clientAuth: "body",
    identifyAccount: (tokens) =>
      identifyMicrosoftAccount(tokens.accessToken, { graphUrl: (endpoints ?? configuredEndpoints()).graphUrl }),
    grantedScopes: (tokens, requested) => microsoftGrantedScopes(tokens.scope, requested),
    refreshToken: "required",
  };
}

export const microsoftProvider = createOAuth2Provider(microsoftDefinition());
