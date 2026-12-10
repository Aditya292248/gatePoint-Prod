/**
 * Supabase as a connect provider ("Connect Supabase"): a Supabase OAuth app's authorization code grant
 * on the generic OAuth 2.0 helper (oauth2.ts). The person picks one organization on Supabase's consent
 * screen, and the connection can use the projects that grant holds, through the Management API.
 *
 * Supabase specifics, from "Build a Supabase OAuth integration" and the Management API's OpenAPI
 * document (December 2026):
 * - authorize at <api>/v1/oauth/authorize, exchange at <api>/v1/oauth/token (a form, the client id and
 *   secret as HTTP Basic), PKCE with S256;
 * - the app's scopes are set on the app in the organization's settings, and the authorize URL's
 *   `scope` parameter is deprecated, so none is sent; the token response's `scope` lists what was
 *   granted, and leaves it out when nothing was, which the callback refuses (scope_not_granted);
 * - access tokens are short-lived (read `expires_in`) and come with a refresh token;
 * - disconnect revokes the refresh token at <api>/v1/oauth/revoke (JSON: client id, secret, token);
 * - the token response names no organization: the account is the organization the granted projects
 *   belong to (GET /v1/projects), and the person's email comes from GET /v1/profile when it answers.
 *
 * The connection is an OAuth grant, never a project API key: an agent never sees a Supabase key, and
 * this gateway never asks for the service_role (or sb_secret_) key, which bypasses Row Level Security.
 *
 * Credentials come from SUPABASE_CLIENT_ID and SUPABASE_CLIENT_SECRET, or the dashboard's Gateway
 * setup (SUPABASE_SETUP), read on every request so a save applies at once. The API address is
 * SUPABASE_API_URL (config.supabase).
 */
import { z } from "zod";

import { getConfig } from "../config";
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

/** Connection.connectorId of a Supabase connection. */
export const SUPABASE_PROVIDER_ID = "supabase";
export const SUPABASE_CALLBACK_PATH = "/v1/connections/supabase/callback";

export interface SupabaseEndpoints {
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  apiUrl: string;
}

/** The OAuth and API endpoints under one Management API address. */
export function supabaseEndpoints(apiUrl: string): SupabaseEndpoints {
  const base = apiUrl.replace(/\/+$/, "");
  return {
    authUrl: `${base}/v1/oauth/authorize`,
    tokenUrl: `${base}/v1/oauth/token`,
    revokeUrl: `${base}/v1/oauth/revoke`,
    apiUrl: base,
  };
}

const currentEndpoints = () => supabaseEndpoints(getConfig().supabase.apiUrl);

/** This gateway's Supabase OAuth app, or null when its client id and secret are not set. */
export function supabaseClient(
  credentials: Readonly<Record<string, string>> | null,
  publicBaseUrl: string,
  endpoints: SupabaseEndpoints,
  env: NodeJS.ProcessEnv = process.env,
): OAuth2ClientConfig | null {
  const clientId = credentials?.clientId?.trim();
  const clientSecret = credentials?.clientSecret?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: env.SUPABASE_REDIRECT_URI?.trim() || `${publicBaseUrl}${SUPABASE_CALLBACK_PATH}`,
    authUrl: endpoints.authUrl,
    tokenUrl: endpoints.tokenUrl,
  };
}

/** The granted scopes: the response's space-separated `scope`, and none when it is left out. */
export function supabaseGrantedScopes(tokens: OAuth2TokenSet): string[] {
  return (tokens.scope ?? "").split(/\s+/).filter(Boolean);
}

const projectsSchema = z.array(
  z.object({ ref: z.string().min(1).max(64), organization_slug: z.string().min(1).max(255) }).passthrough(),
);
const profileSchema = z.object({ primary_email: z.string().email().max(320) }).passthrough();

const HTTP_TIMEOUT_MS = 10_000;

async function getJson(url: string, accessToken: string, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/**
 * Which Supabase organization (and person) an access token is for. The account id is the slug of the
 * organization the granted projects belong to, so reconnecting the same organization updates the same
 * connection; the email is the person's when /v1/profile answers, else the slug.
 */
export async function identifySupabaseAccount(
  accessToken: string,
  options: { apiUrl: string; fetch?: typeof fetch },
): Promise<OAuth2Account> {
  const fetchImpl = options.fetch ?? fetch;
  let projects: z.infer<typeof projectsSchema>;
  try {
    const parsed = projectsSchema.safeParse(await getJson(`${options.apiUrl}/v1/projects`, accessToken, fetchImpl));
    if (!parsed.success) throw new Error("malformed");
    projects = parsed.data;
  } catch {
    throw new OAuth2AuthorizationError("account_lookup_failed", "Could not read the Supabase projects of this grant.");
  }
  const slugs = [...new Set(projects.map((project) => project.organization_slug.toLowerCase()))].sort();
  if (slugs.length === 0) {
    throw new OAuth2AuthorizationError("account_lookup_failed", "The Supabase grant holds no project.");
  }
  const organization = slugs.join(",");
  let email: string | undefined;
  try {
    email = profileSchema.parse(await getJson(`${options.apiUrl}/v1/profile`, accessToken, fetchImpl)).primary_email;
  } catch {
    // Optional: the organization identifies the connection; the email only labels it.
  }
  return { externalAccountId: organization, externalEmail: (email ?? organization).toLowerCase() };
}

/** Revokes a refresh token: POST <api>/v1/oauth/revoke with a JSON body, 204 on success. */
export function revokeSupabaseToken(
  refreshToken: string,
  client: Pick<OAuth2ClientConfig, "clientId" | "clientSecret">,
  revokeUrl: string,
  fetchImpl?: typeof fetch,
): Promise<boolean> {
  return revokeRequest(
    revokeUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        refresh_token: refreshToken,
      }),
    },
    fetchImpl,
  );
}

/** The definition, with its endpoints and client injectable for tests against a local server. */
export function supabaseDefinition(
  endpoints: () => SupabaseEndpoints = currentEndpoints,
  client: OAuth2ProviderDefinition["client"] = (config) =>
    supabaseClient(providerCredentials(SUPABASE_PROVIDER_ID), config.oauth.publicBaseUrl, endpoints()),
): OAuth2ProviderDefinition {
  return {
    id: SUPABASE_PROVIDER_ID,
    name: "Supabase",
    client,
    notConfigured: "set SUPABASE_CLIENT_ID and SUPABASE_CLIENT_SECRET, or save them under Gateway setup",
    pkce: true,
    clientAuth: "basic",
    scopesInAuthorizeUrl: false,
    grantedScopes: supabaseGrantedScopes,
    identifyAccount: (tokens) => identifySupabaseAccount(tokens.accessToken, { apiUrl: endpoints().apiUrl }),
    refreshToken: "required",
    revokeToken: {
      with: "refresh_token",
      revoke: (token, oauthClient) => revokeSupabaseToken(token, oauthClient, endpoints().revokeUrl),
    },
  };
}

export const supabaseProvider = createOAuth2Provider(supabaseDefinition());
