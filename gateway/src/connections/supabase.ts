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
 *   granted, and leaves it out when nothing was, which the callback refuses as lacking
 *   projects:read (required_scope_missing), the scope it needs first;
 * - access tokens are short-lived (read `expires_in`) and come with a refresh token; a refresh token
 *   Supabase no longer knows gets a 404 (not in the OpenAPI document; seen on staging), read as
 *   invalid_grant so the connection is marked ERROR and the person is asked to reconnect;
 * - disconnect revokes the refresh token at <api>/v1/oauth/revoke (JSON: client id, secret, token);
 * - the token response names no organization, and GET /v1/profile has no OAuth scope: the account is
 *   the organization the granted projects belong to (GET /v1/projects, projects:read).
 *
 * The connection is an OAuth grant, never a project API key: an agent never sees a Supabase key, and
 * this gateway never asks for the service_role (or sb_secret_) key, which bypasses Row Level Security.
 *
 * Credentials come from SUPABASE_CLIENT_ID and SUPABASE_CLIENT_SECRET, or the dashboard's Gateway
 * setup (SUPABASE_SETUP), read on every request so a save applies at once. The API address is
 * SUPABASE_API_URL (config.supabase).
 */
import { SUPABASE_SCOPES } from "@gatepoint/connectors";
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

// One entry of GET /v1/projects (scope projects:read), read leniently: only what names the
// organization matters here, and an entry without it is skipped rather than failing the whole list.
const projectEntrySchema = z
  .object({
    ref: z.string().min(1).max(64),
    organization_slug: z.string().min(1).max(255).nullish(),
    // Deprecated in favour of organization_slug; read only when no entry has a slug.
    organization_id: z.string().min(1).max(255).nullish(),
  })
  .passthrough();

const HTTP_TIMEOUT_MS = 10_000;

/** Supabase's own error text ({"message": ...}), one bounded line, or "" when it sent none. */
async function supabaseMessage(response: Response): Promise<string> {
  try {
    const text = (await response.text()).slice(0, 2_000);
    const parsed: unknown = JSON.parse(text);
    const message =
      typeof parsed === "object" && parsed !== null ? (parsed as { message?: unknown }).message : undefined;
    return typeof message === "string" ? message.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  } catch {
    return "";
  }
}

/**
 * Which Supabase organization an access token is for, from what its own scopes can read. The token
 * response names no organization, and GET /v1/profile has no OAuth scope (an OAuth app's token is
 * not meant to call it), so the organization comes from the granted projects (GET /v1/projects,
 * projects:read): their organization_slug, or the deprecated organization_id when Supabase sends no
 * slug. The slug is both the account id and the label, so reconnecting the same organization updates
 * the same connection. Every failure says what Supabase answered (never a token or a project's
 * data), which the callback logs.
 *
 * Reading the projects needs projects:read. A grant without it (the scope is not saved on the OAuth
 * app, or was added after the person first authorized, which keeps the old grant) is refused as
 * required_scope_missing before any call; Supabase documents a 403 as the answer to a call whose scope
 * the grant lacks, so a 403 is refused the same way, with Supabase's own message.
 */
export async function identifySupabaseAccount(
  accessToken: string,
  options: {
    apiUrl: string;
    fetch?: typeof fetch;
    /** The scopes the token response granted; checked for projects:read before any call. */
    grantedScopes?: readonly string[];
    /** The token response's project_refs: null for every project, else the granted ones. */
    projectRefs?: unknown;
  },
): Promise<OAuth2Account> {
  const fail = (reason: string): never => {
    throw new OAuth2AuthorizationError("account_lookup_failed", reason);
  };
  // What the grant holds, for the log line of a refusal: scopes and project refs are not secrets.
  const granted = () => {
    const scopes = options.grantedScopes?.length ? options.grantedScopes.join(" ") : "none reported";
    const refs = Array.isArray(options.projectRefs) ? `${options.projectRefs.length} project(s)` : "all projects";
    return `The grant's scopes: ${scopes}; it covers ${refs}.`;
  };
  if (options.grantedScopes && !options.grantedScopes.includes(SUPABASE_SCOPES.projectsRead)) {
    throw new OAuth2AuthorizationError(
      "required_scope_missing",
      `The grant lacks ${SUPABASE_SCOPES.projectsRead}, which reading its projects needs. ${granted()} Give the OAuth app Projects: read, then remove Gatepoint under the organization's Authorized apps and connect again.`,
    );
  }
  const url = `${options.apiUrl}/v1/projects`;
  let response: Response | undefined;
  try {
    response = await (options.fetch ?? fetch)(url, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch {
    fail("Could not reach Supabase to read the projects of this grant (GET /v1/projects).");
  }
  if (!response!.ok) {
    const status = response!.status;
    const said = await supabaseMessage(response!);
    const reason = `Supabase answered HTTP ${status} to GET /v1/projects${said ? `: "${said}"` : ""}, so the grant's organization is unknown. ${granted()}`;
    if (status === 403) throw new OAuth2AuthorizationError("required_scope_missing", reason);
    fail(reason);
  }
  let body: unknown;
  try {
    body = await response!.json();
  } catch {
    fail("Supabase's answer to GET /v1/projects is not JSON.");
  }
  if (!Array.isArray(body)) {
    const shape =
      typeof body === "object" && body !== null
        ? `an object with ${Object.keys(body).slice(0, 5).join(", ")}`
        : typeof body;
    return fail(`Supabase's answer to GET /v1/projects is not a list (it is ${shape}).`);
  }
  if (body.length === 0) {
    fail(
      "The Supabase grant holds no project: choose the organization's projects on Supabase's consent screen, or create a project first.",
    );
  }
  const entries = body.flatMap((entry) => {
    const parsed = projectEntrySchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  const slugs = entries.flatMap((entry) => (entry.organization_slug ? [entry.organization_slug.toLowerCase()] : []));
  const ids = entries.flatMap((entry) => (entry.organization_id ? [entry.organization_id.toLowerCase()] : []));
  const organizations = [...new Set(slugs.length ? slugs : ids)].sort();
  if (organizations.length === 0) {
    fail(`None of the ${body.length} projects Supabase listed for this grant names its organization.`);
  }
  const organization = organizations.join(",");
  return { externalAccountId: organization, externalEmail: organization };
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
    identifyAccount: (tokens) =>
      identifySupabaseAccount(tokens.accessToken, {
        apiUrl: endpoints().apiUrl,
        grantedScopes: supabaseGrantedScopes(tokens),
        projectRefs: tokens.body.project_refs,
      }),
    refreshToken: "required",
    // Supabase checks the client first (422 "Unrecognized client_id"), then answers a refresh token it
    // no longer knows (revoked under Authorized apps, or replaced by a newer grant) with 404.
    refreshError: (status, body) => {
      if (status !== 404) return undefined;
      const message = typeof body === "object" && body !== null ? (body as { message?: unknown }).message : undefined;
      return {
        error: "invalid_grant",
        ...(typeof message === "string" ? { description: message.replace(/\s+/g, " ").trim().slice(0, 200) } : {}),
      };
    },
    revokeToken: {
      with: "refresh_token",
      revoke: (token, oauthClient) => revokeSupabaseToken(token, oauthClient, endpoints().revokeUrl),
    },
  };
}

export const supabaseProvider = createOAuth2Provider(supabaseDefinition());
