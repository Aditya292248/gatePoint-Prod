/**
 * Linear as a connect provider ("Connect Linear"): an OAuth application's authorization code grant on
 * the generic OAuth 2.0 helper (oauth2.ts). One connection per Linear user and workspace.
 *
 * Linear specifics, from its OAuth 2.0 documentation:
 * - authorize at linear.app/oauth/authorize; scopes are comma separated ("read,issues:create");
 * - PKCE, and the client id and secret in the token request's form body;
 * - the token response may report `scope` as a list rather than a string, so it is read here;
 * - newer applications get a refresh token next to a short-lived access token; older ones get a
 *   long-lived access token only, which is kept and used until Linear refuses it ("optional");
 * - disconnect revokes with a fresh access token as a Bearer header to /oauth/revoke (people can also
 *   remove the app under Linear's Settings > Security);
 * - which user and workspace signed in comes from the GraphQL API (viewer, organization).
 *
 * Credentials come from LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET, or the dashboard's Gateway setup
 * (LINEAR_SETUP), read on every request so a save applies at once.
 */
import { LINEAR_GRAPHQL_URL } from "@gatepoint/connectors";
import { z } from "zod";

import { providerCredentials } from "../providers/credentials";
import {
  createOAuth2Provider,
  OAuth2AuthorizationError,
  revokeRequest,
  type OAuth2Account,
  type OAuth2ClientConfig,
  type OAuth2ProviderDefinition,
  type OAuth2TokenSet,
} from "./oauth2";
import { OUTBOUND_HTTP_TIMEOUT_MS } from "../lib/http";
import { connectCallbackPath } from "../providers/callbackPaths";
import { getConfig } from "../config";

/** Connection.connectorId of a Linear connection. */
export const LINEAR_PROVIDER_ID = "linear";
export const LINEAR_CALLBACK_PATH = connectCallbackPath("linear");

export interface LinearEndpoints {
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  graphqlUrl: string;
}

export const LINEAR_ENDPOINTS: LinearEndpoints = Object.freeze({
  authUrl: "https://linear.app/oauth/authorize",
  tokenUrl: "https://api.linear.app/oauth/token",
  revokeUrl: "https://api.linear.app/oauth/revoke",
  graphqlUrl: LINEAR_GRAPHQL_URL,
});

/** This gateway's Linear application, or null when its client id and secret are not set. */
export function linearClient(
  credentials: Readonly<Record<string, string>> | null,
  publicBaseUrl: string,
  endpoints: LinearEndpoints = LINEAR_ENDPOINTS,
  /** Overrides LINEAR_REDIRECT_URI (tests); null means none. */
  redirectUri?: string | null,
): OAuth2ClientConfig | null {
  const clientId = credentials?.clientId?.trim();
  const clientSecret = credentials?.clientSecret?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri:
      (redirectUri === undefined ? getConfig().connectProviders.redirectUris.linear : redirectUri) ??
      `${publicBaseUrl}${LINEAR_CALLBACK_PATH}`,
    authUrl: endpoints.authUrl,
    tokenUrl: endpoints.tokenUrl,
  };
}

const linearTokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).nullish(),
  expires_in: z.number().positive().optional(),
  scope: z.union([z.string(), z.array(z.string())]).optional(),
});

/** RFC 6749 §5.1, with `scope` as a string (space or comma separated) or a list. */
export function parseLinearTokens(body: unknown): OAuth2TokenSet | undefined {
  const parsed = linearTokenSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const { access_token, refresh_token, expires_in, scope } = parsed.data;
  const scopes =
    scope === undefined ? undefined : (Array.isArray(scope) ? scope : scope.split(/[\s,]+/)).filter(Boolean);
  return {
    accessToken: access_token,
    ...(refresh_token ? { refreshToken: refresh_token } : {}),
    ...(expires_in === undefined ? {} : { expiresInSeconds: expires_in }),
    ...(scopes === undefined ? {} : { scope: scopes.join(" ") }),
    body: body as Record<string, unknown>,
  };
}

const viewerSchema = z.object({
  data: z.object({
    viewer: z.object({
      id: z.string().min(1).max(255),
      email: z.string().max(320).nullish(),
      name: z.string().max(255).nullish(),
    }),
    organization: z.object({ id: z.string().min(1).max(255), urlKey: z.string().max(255).nullish() }),
  }),
});

/** Which Linear user and workspace an access token is for. The account id is "<organization>:<user>". */
export async function identifyLinearAccount(
  accessToken: string,
  options: { graphqlUrl?: string; fetch?: typeof fetch } = {},
): Promise<OAuth2Account> {
  let body: unknown;
  try {
    const response = await (options.fetch ?? fetch)(options.graphqlUrl ?? LINEAR_ENDPOINTS.graphqlUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "{ viewer { id email name } organization { id urlKey } }" }),
      signal: AbortSignal.timeout(OUTBOUND_HTTP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    body = await response.json();
  } catch {
    throw new OAuth2AuthorizationError("account_lookup_failed", "Could not read the Linear account.");
  }
  const parsed = viewerSchema.safeParse(body);
  if (!parsed.success) {
    throw new OAuth2AuthorizationError("account_lookup_failed", "Linear's account answer is malformed.");
  }
  const { viewer, organization } = parsed.data.data;
  return {
    externalAccountId: `${organization.id}:${viewer.id}`,
    externalEmail: (viewer.email || viewer.name || viewer.id).toLowerCase(),
  };
}

/** The definition, with its endpoints and client injectable for tests against a local server. */
export function linearDefinition(
  endpoints: LinearEndpoints = LINEAR_ENDPOINTS,
  client: OAuth2ProviderDefinition["client"] = (config) =>
    linearClient(providerCredentials(LINEAR_PROVIDER_ID), config.oauth.publicBaseUrl, endpoints),
): OAuth2ProviderDefinition {
  return {
    id: LINEAR_PROVIDER_ID,
    name: "Linear",
    client,
    notConfigured: "set LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET, or save them under Gateway setup",
    pkce: true,
    clientAuth: "body",
    scopeSeparator: ",",
    authorizeParams: { prompt: "consent" },
    parseTokens: parseLinearTokens,
    identifyAccount: (tokens) => identifyLinearAccount(tokens.accessToken, { graphqlUrl: endpoints.graphqlUrl }),
    refreshToken: "optional",
    revokeToken: {
      with: "access_token",
      revoke: (token) =>
        revokeRequest(endpoints.revokeUrl, { method: "POST", headers: { Authorization: `Bearer ${token}` } }),
    },
  };
}

export const linearProvider = createOAuth2Provider(linearDefinition());
