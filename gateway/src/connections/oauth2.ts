/**
 * The generic OAuth 2.0 "Connect account" flow: one helper for every provider whose sign-in is a
 * plain authorization code grant (the entries in connections/providers.ts). A provider is a definition (OAuth2ProviderDefinition): its endpoints and client from the gateway
 * config, the scopes it always asks for, PKCE or not, how its client authenticates at the token
 * endpoint, how to read its token response, and how to learn which account signed in. The helper
 * does the rest the same way for each:
 *
 * - start: a one-time OAuthState bound to the signed-in user and tenant (sha256 of the state, the
 *   PKCE verifier, the return path) and the provider's authorization URL. The scopes asked for are
 *   the provider's identity scopes plus those of the connector being connected (?connector=), or of
 *   every connector that runs through the provider. Earlier grants are kept by the provider
 *   (incremental consent), so connecting Calendar after Gmail adds Calendar's scopes to one account.
 * - callback: the state is consumed once and checked against the session, the code is exchanged,
 *   the account is identified, and one Connection per provider account (Connection.connectorId is
 *   the provider id) is upserted with what the provider says it granted. The refresh token (or a
 *   long-lived access token, for a provider without refresh) goes to the credential vault only.
 * - getAccessToken: a short-lived access token from the vaulted credential, cached in process
 *   memory, one refresh at a time per connection; invalid_grant marks the connection ERROR.
 * - revoke: REVOKED first, then a best-effort revoke at the provider, then the vault row is deleted.
 *
 * Tokens are never written to the database or logs, and agents never see them. GitHub is not on
 * this helper: it connects through a GitHub App (installations, user-to-server tokens).
 */
import { randomBytes } from "crypto";
import { connectorScopes, scopeCovers, type ConnectorManifest, type ConnectProvider } from "@gatepoint/connectors";
import { ConnectionStatus, type Connection } from "@prisma/client";
import { z } from "zod";

import { appendDecisionBestEffort } from "../audit/chain";
import { getConfig, type Config } from "../config";
import { HttpError } from "../lib/errors";
import { logger as defaultLogger, type Logger } from "../lib/logger";
import { safeReturnPath } from "../lib/returnPath";
import { expiredStateSweepCutoff, OAUTH_STATE_TTL_MS } from "../lib/stateSweep";
import { currentConnectorRegistry } from "../pipeline/connectorRegistry";
import { connectionKeysOf, providerOfConnectionKey } from "./keys";
import { setupErrorOf, type SetupErrorCode } from "./setupErrors";
import { prisma } from "../prisma";
import { deleteCredential, getCredential, putCredential, type CredentialRef } from "../vault";
import { OUTBOUND_HTTP_TIMEOUT_MS } from "../lib/http";
import { sha256Hex, pkceChallenge } from "../lib/hash";
import { constantTimeCompare } from "../utils/security";

/** How long a "connect" click stays valid: the user has this long to finish the consent screen. */
export { OAUTH_STATE_TTL_MS };

/** Access tokens are cached until their expiry minus this margin, and never for longer than the cap. */
export const ACCESS_TOKEN_EXPIRY_MARGIN_MS = 2 * 60 * 1000;
export const ACCESS_TOKEN_MAX_CACHE_MS = 50 * 60 * 1000;
/** A token response without expires_in is taken to last this long. */
const DEFAULT_TOKEN_LIFETIME_S = 3600;

/** One provider's OAuth client on this gateway: from the config, never from a request. */
export interface OAuth2ClientConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  /** The callback, exactly as registered with the provider. */
  readonly redirectUri: string;
  readonly authUrl: string;
  readonly tokenUrl: string;
  /** Where to revoke a token on disconnect; without one, disconnect only forgets it here. */
  readonly revokeUrl?: string;
}

/** A token endpoint's answer, read by the provider's parseTokens. Only the vault ever keeps a token. */
export interface OAuth2TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresInSeconds?: number;
  /** The granted scopes as the provider reports them (space separated), when it does. */
  scope?: string;
  /** The whole response body, for identifyAccount (an id_token, a workspace id). */
  body: Record<string, unknown>;
}

/** Who signed in: the provider's stable account id, and what the dashboard shows for it. */
export interface OAuth2Account {
  externalAccountId: string;
  /** An email address, or another label (a workspace name) for a provider without one. */
  externalEmail: string;
}

export interface OAuth2ProviderDefinition {
  id: ConnectProvider;
  /** "Google", in log lines and messages. */
  name: string;
  /** This gateway's client for the provider, or null when it is not configured. */
  client(config: Config): OAuth2ClientConfig | null;
  /** The 503 message when client() is null, e.g. "set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET". */
  notConfigured: string;
  /** Scopes asked for on every connect, before the connectors' own (e.g. ["openid", "email"]). */
  identityScopes?: readonly string[];
  /** RFC 7636 PKCE with S256. */
  pkce: boolean;
  /** How the client authenticates at the token and revoke endpoints: form fields, or HTTP Basic. */
  clientAuth: "body" | "basic";
  /** Token and revoke requests as a form (RFC 6749) or as JSON (Notion). Default "form". */
  requestFormat?: "form" | "json";
  /** Extra headers on token and revoke requests (e.g. an API version). */
  tokenHeaders?: Readonly<Record<string, string>>;
  /** Extra authorization URL parameters (Google's access_type=offline, prompt=consent, ...). */
  authorizeParams?: Readonly<Record<string, string>>;
  /**
   * The authorization URL parameter that carries the scopes, and how they are joined. Default
   * "scope", space separated (RFC 6749). Slack asks for user-token scopes as user_scope, comma separated.
   */
  scopeParam?: string;
  scopeSeparator?: string;
  /**
   * false: no scope parameter on the authorization URL, for a provider whose app is given its scopes
   * in the provider's own settings (Supabase, which deprecated the parameter). The connectors' scopes
   * are still what the callback checks the granted ones against. Default true.
   */
  scopesInAuthorizeUrl?: boolean;
  /** Reads the token response. Default: RFC 6749 §5.1 (access_token, refresh_token, expires_in, scope). */
  parseTokens?(body: unknown): OAuth2TokenSet | undefined;
  /**
   * The RFC 6749 §5.2 error a refused refresh stands for, for a provider that answers without one:
   * Supabase answers an unknown refresh token with 404 and {"message"}, which would otherwise read as
   * a passing failure and leave a dead connection ACTIVE.
   */
  refreshError?(status: number, body: unknown): { error: string; description?: string } | undefined;
  /**
   * Which account signed in, from the token response (or an API call with its access token).
   * Throws OAuth2AuthorizationError("account_lookup_failed" or a provider code) when it cannot tell.
   */
  identifyAccount(tokens: OAuth2TokenSet, client: OAuth2ClientConfig): OAuth2Account | Promise<OAuth2Account>;
  /**
   * The scopes the connection was granted. Default: the response's `scope`, or (RFC 6749 §5.1, an
   * omitted scope means the requested one) the scopes asked for. A provider without scopes (Notion)
   * returns the fixed capabilities its integration was set up with.
   */
  grantedScopes?(tokens: OAuth2TokenSet, requested: readonly string[]): string[];
  /**
   * "required": a connect without a refresh token is refused (no_refresh_token), and tokens are
   * refreshed on use. "optional": the access token is vaulted when no refresh token comes back, and
   * used until the provider refuses it.
   */
  refreshToken: "required" | "optional";
  /**
   * Revokes a connection's grant on disconnect, for a provider whose revoke endpoint is not the RFC
   * 7009 form revokeUrl sends (a DELETE, or the token as a Bearer header). `with` says which token it
   * needs: for "access_token" the helper first trades the vaulted refresh token for a fresh one.
   * Returns whether the provider accepted it. Best effort: a failure is logged and disconnect goes on.
   */
  revokeToken?: {
    with: "access_token" | "refresh_token";
    revoke(token: string, client: OAuth2ClientConfig): Promise<boolean>;
  };
}

/** A fetch for a provider's own revoke endpoint, with the helper's timeout; true for a 2xx answer. */
export async function revokeRequest(url: string, init: RequestInit, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(OUTBOUND_HTTP_TIMEOUT_MS) });
  return response.ok;
}

/**
 * A provider API call that says which account a new token is for (identifyAccount), with the helper's
 * timeout. A network failure, a non-2xx answer or a body that is not JSON is account_lookup_failed.
 */
export async function fetchAccountJson(
  url: string,
  init: RequestInit,
  failure: string,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  try {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(OUTBOUND_HTTP_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch {
    throw new OAuth2AuthorizationError("account_lookup_failed", failure);
  }
}

export type OAuth2AuthorizationErrorCode =
  | "invalid_state"
  | "state_expired"
  | "access_denied"
  | `${string}_error`
  | "token_exchange_failed"
  | "no_refresh_token"
  | "invalid_id_token"
  | "account_lookup_failed"
  /** The provider granted the connect, but without a scope reading the account needs (Supabase's projects:read). */
  | "required_scope_missing"
  | "scope_not_granted"
  | SetupErrorCode;

/**
 * Why the OAuth callback refused to create a connection. The route sends the browser back to the
 * web UI with `?error=<code>`; nothing was stored. Messages never contain tokens. `returnPath` is the
 * stored return path of the flow, set only once the state was found to belong to this session (a
 * forged or foreign state never picks where the browser goes); `connectorId` is the connector the
 * flow was started for, likewise.
 */
export class OAuth2AuthorizationError extends Error {
  returnPath: string | null = null;
  connectorId: string | null = null;

  constructor(
    readonly code: OAuth2AuthorizationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OAuth2AuthorizationError";
  }
}

export type OAuth2ConnectionErrorCode =
  | "not_configured"
  | "connection_not_found"
  | "connection_inactive"
  | "credential_missing"
  | "invalid_grant"
  | "client_rejected"
  | "client_changed"
  | "token_refresh_failed";

/**
 * getAccessToken() could not produce an access token. `invalid_grant` (the user revoked access, or
 * the refresh token expired) and `credential_missing` also mark the Connection ERROR;
 * `token_refresh_failed` is treated as transient and changes nothing. `client_rejected` (the provider
 * does not know the gateway's client, or its secret is wrong) changes nothing either: the connection
 * works again once an instance admin fixes the setup. `client_changed` (the client is valid but the
 * refresh token was issued to another one: the setup moved to another app) marks the Connection ERROR,
 * since only reconnecting through the new app fixes it.
 */
export class OAuth2ConnectionError extends Error {
  constructor(
    readonly code: OAuth2ConnectionErrorCode,
    message: string,
    readonly provider?: string,
  ) {
    super(message);
    this.name = "OAuth2ConnectionError";
  }
}

// A token error that means the connection itself is broken: only reconnecting fixes it.
const BROKEN_CONNECTION_CODES: ReadonlySet<OAuth2ConnectionErrorCode> = new Set([
  "invalid_grant",
  "credential_missing",
  "connection_inactive",
  "connection_not_found",
  "client_changed",
]);

/** Whether a token error means the user must reconnect (rather than try again later). */
export const isBrokenConnection = (error: OAuth2ConnectionError): boolean => BROKEN_CONNECTION_CODES.has(error.code);

export interface OAuth2CallbackQuery {
  code?: string;
  state?: string;
  error?: string;
}

export interface CompletedAuthorization {
  connection: Connection;
  created: boolean;
  /** Where the flow was started from (the stored return path), or null for the Connections page. */
  returnPath: string | null;
  /** The connector the flow was started for, for ?connected=<connector id>. */
  connectorId: string;
}

export interface AccessToken {
  accessToken: string;
  /** When the cache stops handing this token out (before the provider's own expiry). */
  expiresAt: Date;
}

export interface OAuth2Provider {
  readonly definition: OAuth2ProviderDefinition;
  readonly id: ConnectProvider;
  /** The client, or 503 <id>_oauth_not_configured. */
  requireClient(): OAuth2ClientConfig;
  /** The scopes "Connect" asks for: identity scopes plus the connector's (or all the provider's connectors'). */
  scopesFor(connectorId?: string): Promise<string[]>;
  /** Starts a connect for a signed-in user; returns the provider's authorization URL. */
  start(input: { tenantId: string; userId: string; returnPath?: string; connectorId?: string }): Promise<string>;
  /**
   * Finishes a connect from the callback's query. `boundState` is the state the browser that
   * started it holds (a cookie set by /start); without a match nothing is stored. Throws
   * OAuth2AuthorizationError with nothing stored.
   */
  complete(input: {
    tenantId: string;
    userId: string;
    query: OAuth2CallbackQuery;
    boundState: string | undefined;
    log?: Logger;
  }): Promise<CompletedAuthorization>;
  /** An access token for an ACTIVE connection in the tenant. Throws OAuth2ConnectionError. */
  getAccessToken(
    ref: { tenantId: string; connectionId: string },
    options?: { log?: Logger; forceRefresh?: boolean },
  ): Promise<AccessToken>;
  forgetAccessToken(connectionId: string): void;
  clearAccessTokenCache(): void;
  /** Disconnects: REVOKED, best-effort revoke at the provider, vault row deleted. */
  revoke(
    connection: Pick<Connection, "id" | "tenantId" | "connectorId" | "userId">,
    log?: Logger,
    actor?: { revokedByUserId: string | null },
  ): Promise<{ upstreamRevoked: boolean }>;
}

const credentialRef = (connection: Pick<Connection, "tenantId" | "id">): CredentialRef => ({
  tenantId: connection.tenantId,
  ownerType: "connection",
  ownerId: connection.id,
});

/**
 * What the vault holds for a connection: the refresh token, or for a provider without refresh the
 * access token itself, and the granted scopes as the provider reported them.
 */
const vaultedTokenSchema = z
  .object({
    refreshToken: z.string().min(1).optional(),
    accessToken: z.string().min(1).optional(),
    scope: z.string().optional(),
  })
  .refine((secret) => Boolean(secret.refreshToken || secret.accessToken));
type VaultedToken = z.infer<typeof vaultedTokenSchema>;

const standardTokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).nullish(),
  scope: z.string().optional(),
});

/** RFC 6749 §5.1. */
export function parseStandardTokens(body: unknown): OAuth2TokenSet | undefined {
  const parsed = standardTokenSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const { access_token, expires_in, refresh_token, scope } = parsed.data;
  return {
    accessToken: access_token,
    ...(refresh_token ? { refreshToken: refresh_token } : {}),
    ...(expires_in === undefined ? {} : { expiresInSeconds: expires_in }),
    ...(scope === undefined ? {} : { scope }),
    body: body as Record<string, unknown>,
  };
}

const tokenErrorSchema = z.object({ error: z.string(), error_description: z.string().optional() });

function oauthErrorOf(body: unknown): { error: string; description?: string } | undefined {
  const parsed = tokenErrorSchema.safeParse(body);
  return parsed.success
    ? { error: parsed.data.error.slice(0, 64), description: parsed.data.error_description?.slice(0, 200) }
    : undefined;
}

const splitScopes = (scope: string | undefined) => [...new Set((scope ?? "").split(" ").filter(Boolean))].sort();

/** The connectors of the gateway's registry that connect through `provider`, in registry order. */
async function providerConnectors(provider: ConnectProvider): Promise<readonly ConnectorManifest[]> {
  // Loaded on use, so it is built: the registry's adapters import the providers built on this module.
  await import("../pipeline/connectors");
  return currentConnectorRegistry()
    .connectorsOf(provider)
    .map((connector) => connector.manifest);
}

/** Builds a provider's connect flow, token getter and revoke from its definition. */
export function createOAuth2Provider(definition: OAuth2ProviderDefinition): OAuth2Provider {
  const { id } = definition;
  const component = `${id}-oauth`;

  function clientOrNull(): OAuth2ClientConfig | null {
    return definition.client(getConfig());
  }

  function requireClient(): OAuth2ClientConfig {
    const client = clientOrNull();
    if (!client) {
      throw new HttpError(
        503,
        `${id}_oauth_not_configured`,
        `${definition.name} OAuth is not configured on this gateway: ${definition.notConfigured}.`,
      );
    }
    return client;
  }

  async function post(url: string, params: Record<string, string>, client: OAuth2ClientConfig, auth: boolean) {
    const headers: Record<string, string> = { Accept: "application/json", ...definition.tokenHeaders };
    const fields = { ...params };
    if (auth && definition.clientAuth === "basic") {
      headers.Authorization = `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString("base64")}`;
    } else if (auth) {
      fields.client_id = client.clientId;
      fields.client_secret = client.clientSecret;
    }
    const json = definition.requestFormat === "json";
    headers["Content-Type"] = json ? "application/json" : "application/x-www-form-urlencoded";
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: json ? JSON.stringify(fields) : new URLSearchParams(fields),
      signal: AbortSignal.timeout(OUTBOUND_HTTP_TIMEOUT_MS),
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // Not JSON; callers only look at the status then.
    }
    return { status: response.status, body };
  }

  const parseTokens = (body: unknown) => (definition.parseTokens ?? parseStandardTokens)(body);

  async function connectorsFor(connectorId?: string): Promise<readonly ConnectorManifest[]> {
    const all = await providerConnectors(id);
    if (connectorId === undefined) return all;
    const one = all.filter((manifest) => manifest.id === connectorId);
    if (one.length === 0) {
      throw new HttpError(400, "invalid_connector", `${connectorId} does not connect through ${definition.name}.`);
    }
    return one;
  }

  async function scopesFor(connectorId?: string): Promise<string[]> {
    const identity = definition.identityScopes ?? [];
    const own = connectorScopes(await connectorsFor(connectorId)).filter((scope) => !identity.includes(scope));
    return [...identity, ...own];
  }

  async function start(input: {
    tenantId: string;
    userId: string;
    returnPath?: string;
    connectorId?: string;
  }): Promise<string> {
    const client = requireClient();
    const returnPath = input.returnPath === undefined ? null : safeReturnPath(input.returnPath);
    if (returnPath === undefined) {
      throw new HttpError(400, "invalid_return_to", "return_to must be a relative path in the web app.");
    }
    // A provider that serves several connectors (Google: Gmail, Calendar, Drive, Sheets) is connected
    // one connector at a time, so a bare link cannot ask for all of them at once (full Drive access
    // included) and land the user on a consent screen for more than they meant to connect.
    if (input.connectorId === undefined) {
      const served = await connectorsFor();
      if (served.length > 1) {
        throw new HttpError(
          400,
          "connector_required",
          `${definition.name} serves ${served.map((manifest) => manifest.id).join(", ")}: name one with ?connector=.`,
        );
      }
    }
    const scopes = await scopesFor(input.connectorId);
    const state = randomBytes(32).toString("base64url");
    // 64 characters, inside RFC 7636's 43-128. Stored even without PKCE (the column is required).
    const codeVerifier = randomBytes(48).toString("base64url");
    const now = Date.now();

    // Abandoned flows leave rows behind; sweep the expired ones here rather than on a timer. Rows only
    // go once past the grace (lib/stateSweep.ts), so a just-expired state still answers state_expired.
    await prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: expiredStateSweepCutoff(now) } } });
    await prisma.oAuthState.create({
      data: {
        stateHash: sha256Hex(state),
        tenantId: input.tenantId,
        userId: input.userId,
        // The connector being connected, or the provider for "every connector it serves".
        connectorId: input.connectorId ?? id,
        codeVerifier,
        returnPath,
        createdAt: new Date(now),
        expiresAt: new Date(now + OAUTH_STATE_TTL_MS),
      },
    });

    const url = new URL(client.authUrl);
    url.search = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      response_type: "code",
      ...(scopes.length && definition.scopesInAuthorizeUrl !== false
        ? { [definition.scopeParam ?? "scope"]: scopes.join(definition.scopeSeparator ?? " ") }
        : {}),
      ...definition.authorizeParams,
      state,
      ...(definition.pkce
        ? {
            code_challenge: pkceChallenge(codeVerifier),
            code_challenge_method: "S256",
          }
        : {}),
    }).toString();
    return url.toString();
  }

  /**
   * Deletes the state row (so it can be used once, even by a failing attempt), then checks that it
   * was issued to this tenant and user for this provider and has not expired.
   */
  async function consumeState(
    state: string | undefined,
    tenantId: string,
    userId: string,
    boundState: string | undefined,
  ): Promise<{ codeVerifier: string; returnPath: string | null; connectorId: string | null }> {
    if (!state || state.length > 256) {
      throw new OAuth2AuthorizationError("invalid_state", "The OAuth state is missing.");
    }

    const rows = await prisma.oAuthState.findMany({ where: { stateHash: sha256Hex(state) }, take: 1 });
    const row = rows[0];
    // deleteMany's count tells whether this request removed it; a concurrent replay gets 0.
    const { count } = row ? await prisma.oAuthState.deleteMany({ where: { stateHash: row.stateHash } }) : { count: 0 };

    if (!row || count === 0) {
      throw new OAuth2AuthorizationError("invalid_state", "The OAuth state is unknown or was already used.");
    }
    const connectorIds = new Set((await providerConnectors(id)).map((manifest) => manifest.id));
    if (
      row.tenantId !== tenantId ||
      row.userId !== userId ||
      (row.connectorId !== id && !connectorIds.has(row.connectorId))
    ) {
      throw new OAuth2AuthorizationError("invalid_state", "The OAuth state was issued to a different session.");
    }
    // A connect link opened in another browser (sent to someone, or forged) carries a state its
    // browser never got from /start, so it cannot be completed there.
    if (!boundState || !constantTimeCompare(boundState, state)) {
      throw new OAuth2AuthorizationError("invalid_state", "The connection was not started in this browser.");
    }
    // Checked again here: the column is only ever written by start().
    const returnPath = row.returnPath === null ? null : (safeReturnPath(row.returnPath) ?? null);
    const connectorId = row.connectorId === id ? null : row.connectorId;
    if (row.expiresAt.getTime() <= Date.now()) {
      const error = new OAuth2AuthorizationError("state_expired", "The OAuth state has expired; start again.");
      error.returnPath = returnPath;
      error.connectorId = connectorId;
      throw error;
    }
    return { codeVerifier: row.codeVerifier, returnPath, connectorId };
  }

  async function complete(input: {
    tenantId: string;
    userId: string;
    query: OAuth2CallbackQuery;
    boundState: string | undefined;
    log?: Logger;
  }): Promise<CompletedAuthorization> {
    const client = requireClient();
    const log = (input.log ?? defaultLogger).child({ component });
    const firstConnectorId = async () => (await providerConnectors(id))[0]?.id ?? id;
    let state: Awaited<ReturnType<typeof consumeState>>;
    try {
      state = await consumeState(input.query.state, input.tenantId, input.userId, input.boundState);
    } catch (error) {
      // Not this session's state (or an expired one): the error names the provider's first connector.
      if (error instanceof OAuth2AuthorizationError) error.connectorId ??= await firstConnectorId();
      throw error;
    }
    const { codeVerifier, returnPath, connectorId } = state;
    // A connector the registry no longer has falls back to every connector of the provider.
    const connectors = connectorId
      ? await connectorsFor(connectorId).catch(() => providerConnectors(id))
      : await providerConnectors(id);
    const shownConnectorId = connectorId ?? (await firstConnectorId());

    try {
      const saved = await exchangeAndSave(client, log, input, codeVerifier, connectors);
      return { ...saved, returnPath, connectorId: shownConnectorId };
    } catch (error) {
      if (error instanceof OAuth2AuthorizationError) {
        error.returnPath = returnPath;
        error.connectorId = shownConnectorId;
      }
      throw error;
    }
  }

  async function exchangeAndSave(
    client: OAuth2ClientConfig,
    log: Logger,
    input: { tenantId: string; userId: string; query: OAuth2CallbackQuery },
    codeVerifier: string,
    connectors: readonly ConnectorManifest[],
  ): Promise<Omit<CompletedAuthorization, "returnPath" | "connectorId">> {
    if (input.query.error) {
      const code =
        input.query.error === "access_denied"
          ? "access_denied"
          : (setupErrorOf(input.query.error) ?? (`${id}_error` as const));
      throw new OAuth2AuthorizationError(
        code,
        `${definition.name} returned an error: ${input.query.error.slice(0, 64)}.`,
      );
    }
    if (!input.query.code) {
      throw new OAuth2AuthorizationError(`${id}_error`, `${definition.name}'s callback has no authorization code.`);
    }

    const { status, body } = await post(
      client.tokenUrl,
      {
        grant_type: "authorization_code",
        code: input.query.code,
        redirect_uri: client.redirectUri,
        ...(definition.pkce ? { code_verifier: codeVerifier } : {}),
      },
      client,
      true,
    );
    const tokens = parseTokens(body);
    if (status !== 200 || !tokens) {
      const oauthError = oauthErrorOf(body)?.error;
      log.warn({ status, oauthError }, `${definition.name} code exchange failed`);
      throw new OAuth2AuthorizationError(
        setupErrorOf(oauthError) ?? "token_exchange_failed",
        `${definition.name}'s token endpoint answered ${status}.`,
      );
    }

    // The access token from the exchange is kept only for a provider without refresh tokens.
    if (!tokens.refreshToken && definition.refreshToken === "required") {
      throw new OAuth2AuthorizationError(
        "no_refresh_token",
        `${definition.name} did not return a refresh token, so the gateway could not act for this account later.`,
      );
    }

    const account = await definition.identifyAccount(tokens, client);
    const requested = connectorScopes(connectors);
    const grantedScopes = [
      ...new Set(
        definition.grantedScopes?.(tokens, requested) ??
          (tokens.scope === undefined ? requested : splitScopes(tokens.scope)),
      ),
    ].sort();
    // Refused only when nothing the requested connectors need came back: a partial grant is a
    // connection whose other actions say "reconnect to allow".
    if (requested.length > 0 && !requested.some((needed) => grantedScopes.some((have) => scopeCovers(have, needed)))) {
      throw new OAuth2AuthorizationError(
        "scope_not_granted",
        `No ${connectors.map((manifest) => manifest.name).join(" or ")} permission was granted on ${definition.name}'s consent screen.`,
      );
    }

    const secret: VaultedToken = tokens.refreshToken
      ? { refreshToken: tokens.refreshToken, scope: grantedScopes.join(" ") }
      : { accessToken: tokens.accessToken, scope: grantedScopes.join(" ") };
    const result = await saveConnection({
      tenantId: input.tenantId,
      userId: input.userId,
      account,
      grantedScopes,
      secret,
      log,
    });
    log.info(
      { tenantId: input.tenantId, connectionId: result.connection.id, created: result.created, grantedScopes },
      `${definition.name} connection stored`,
    );
    return result;
  }

  async function saveConnection(input: {
    tenantId: string;
    userId: string;
    account: OAuth2Account;
    grantedScopes: string[];
    secret: VaultedToken;
    log: Logger;
  }): Promise<Omit<CompletedAuthorization, "returnPath" | "connectorId">> {
    const fields = {
      externalEmail: input.account.externalEmail,
      grantedScopes: input.grantedScopes,
      status: ConnectionStatus.ACTIVE,
      lastError: null,
      connectedAt: new Date(),
    };
    // The account's row, keyed by this provider, or by a legacy key (healed below); the current key wins.
    const keys = connectionKeysOf(id);
    const rows = await prisma.connection.findMany({
      where: {
        tenantId: input.tenantId,
        userId: input.userId,
        connectorId: { in: keys },
        externalAccountId: input.account.externalAccountId,
      },
    });
    const existing = rows.sort((a, b) => keys.indexOf(a.connectorId) - keys.indexOf(b.connectorId))[0];

    // Recorded after the connection is stored, best effort: the user granted access at the provider
    // whatever the log says, so a log failure must not fail the connect. The account itself is not
    // recorded (connectionId identifies it; the log cannot be erased).
    const recordAdded = (connection: Connection, reconnected: boolean) =>
      appendDecisionBestEffort(
        {
          tenantId: input.tenantId,
          kind: "connection.added",
          payload: {
            connectionId: connection.id,
            connectorId: connection.connectorId,
            ownerUserId: connection.userId,
            grantedScopes: connection.grantedScopes,
            reconnected,
          },
        },
        { log: input.log },
      );

    if (existing) {
      // Reconnecting (or connecting another connector of) the same account: replace the token
      // first, so a failed token write leaves the old token and row as they were.
      await putCredential({ ...credentialRef(existing), secret: input.secret });
      forgetAccessToken(existing.id);
      const connection = await prisma.connection.update({
        where: { id: existing.id },
        data: { ...fields, connectorId: id },
      });
      await recordAdded(connection, true);
      return { connection, created: false };
    }

    const connection = await prisma.connection.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        connectorId: id,
        externalAccountId: input.account.externalAccountId,
        ...fields,
      },
    });
    try {
      await putCredential({ ...credentialRef(connection), secret: input.secret });
    } catch (error) {
      // No connection without its credential.
      await prisma.connection.delete({ where: { id: connection.id } }).catch(() => undefined);
      throw error;
    }
    await recordAdded(connection, false);
    return { connection, created: true };
  }

  // The token a definition's own revokeToken needs: the refresh token, or a fresh access token traded
  // for it (the vaulted access token, for a provider without refresh tokens).
  async function tokenToRevoke(
    client: OAuth2ClientConfig,
    stored: { accessToken?: string; refreshToken?: string },
    needs: "access_token" | "refresh_token",
  ): Promise<string | undefined> {
    if (needs === "refresh_token") return stored.refreshToken;
    if (!stored.refreshToken) return stored.accessToken;
    const { status, body } = await post(
      client.tokenUrl,
      { grant_type: "refresh_token", refresh_token: stored.refreshToken },
      client,
      true,
    );
    // The refresh failed (the grant may already be gone): the vaulted access token, if any, may still work.
    return (status === 200 ? parseTokens(body)?.accessToken : undefined) ?? stored.accessToken;
  }

  async function revokeUpstream(
    client: OAuth2ClientConfig,
    stored: { accessToken?: string; refreshToken?: string },
    log: Logger,
  ): Promise<boolean> {
    const own = definition.revokeToken;
    if (own) {
      try {
        const token = await tokenToRevoke(client, stored, own.with);
        if (token && (await own.revoke(token, client))) return true;
        log.warn(`${definition.name} token revocation was refused`);
      } catch (error) {
        log.warn(
          { err: error instanceof Error ? error.message : String(error) },
          `${definition.name} token revocation failed`,
        );
      }
      return false;
    }
    const token = stored.refreshToken ?? stored.accessToken;
    if (!client.revokeUrl || !token) return false;
    try {
      const { status } = await post(client.revokeUrl, { token }, client, definition.clientAuth === "basic");
      if (status === 200) return true;
      log.warn({ status }, `${definition.name} token revocation was refused`);
    } catch (error) {
      log.warn(
        { err: error instanceof Error ? error.message : String(error) },
        `${definition.name} token revocation failed`,
      );
    }
    return false;
  }

  async function revoke(
    connection: Pick<Connection, "id" | "tenantId" | "connectorId" | "userId">,
    log: Logger = defaultLogger,
    actor: { revokedByUserId: string | null } = { revokedByUserId: null },
  ): Promise<{ upstreamRevoked: boolean }> {
    const ref = credentialRef(connection);
    const child = log.child({ component, connectionId: connection.id });

    const { count } = await prisma.connection.updateMany({
      where: { id: connection.id, tenantId: connection.tenantId, status: { not: ConnectionStatus.REVOKED } },
      data: { status: ConnectionStatus.REVOKED, lastError: null },
    });
    // Only the request that actually revoked it records the revocation. Best effort: a user must
    // always be able to disconnect, whatever state the decision log is in.
    if (count > 0) {
      await appendDecisionBestEffort(
        {
          tenantId: connection.tenantId,
          kind: "connection.revoked",
          payload: {
            connectionId: connection.id,
            connectorId: connection.connectorId,
            ownerUserId: connection.userId,
            revokedByUserId: actor.revokedByUserId,
          },
        },
        { log: child },
      );
    }
    forgetAccessToken(connection.id);

    let upstreamRevoked = false;
    const client = clientOrNull();
    try {
      const stored = vaultedTokenSchema.safeParse(await getCredential(ref));
      if (stored.success && client) upstreamRevoked = await revokeUpstream(client, stored.data, child);
    } catch (error) {
      // An undecryptable credential is deleted below all the same.
      child.warn(
        { err: error instanceof Error ? error.name : "unknown" },
        "Could not read the credential to revoke it",
      );
    }

    await deleteCredential(ref);
    return { upstreamRevoked };
  }

  // ---- Access tokens ----------------------------------------------------------------------------

  // Process memory only. Keyed by connection id; the tenant is checked on every hit.
  const accessTokens = new Map<string, { tenantId: string; accessToken: string; expiresAt: number }>();
  const refreshes = new Map<string, Promise<AccessToken>>();

  function forgetAccessToken(connectionId: string): void {
    accessTokens.delete(connectionId);
  }

  async function getAccessToken(
    ref: { tenantId: string; connectionId: string },
    options: { log?: Logger; forceRefresh?: boolean } = {},
  ): Promise<AccessToken> {
    if (options.forceRefresh) forgetAccessToken(ref.connectionId);
    const cached = accessTokens.get(ref.connectionId);
    if (cached && cached.tenantId === ref.tenantId && cached.expiresAt > Date.now()) {
      return { accessToken: cached.accessToken, expiresAt: new Date(cached.expiresAt) };
    }

    const key = `${ref.tenantId}|${ref.connectionId}`;
    let pending = refreshes.get(key);
    if (!pending) {
      pending = refreshAccessToken(ref, options.log ?? defaultLogger).finally(() => refreshes.delete(key));
      refreshes.set(key, pending);
    }
    return pending;
  }

  async function markConnectionError(connection: Connection, lastError: string): Promise<void> {
    forgetAccessToken(connection.id);
    await prisma.connection.updateMany({
      where: { id: connection.id, tenantId: connection.tenantId, status: ConnectionStatus.ACTIVE },
      data: { status: ConnectionStatus.ERROR, lastError },
    });
  }

  function cache(connection: Connection, accessToken: string, lifetimeSeconds: number, startedAt: number): AccessToken {
    const lifetimeMs = lifetimeSeconds * 1000 - ACCESS_TOKEN_EXPIRY_MARGIN_MS;
    const expiresAt = startedAt + Math.max(0, Math.min(lifetimeMs, ACCESS_TOKEN_MAX_CACHE_MS));
    accessTokens.set(connection.id, { tenantId: connection.tenantId, accessToken, expiresAt });
    return { accessToken, expiresAt: new Date(expiresAt) };
  }

  async function refreshAccessToken(
    ref: { tenantId: string; connectionId: string },
    baseLog: Logger,
  ): Promise<AccessToken> {
    const client = clientOrNull();
    if (!client) {
      throw new OAuth2ConnectionError(
        "not_configured",
        `${definition.name} is not set up on this gateway; an instance admin can set it up in Gateway setup.`,
        id,
      );
    }
    const log = baseLog.child({ component, connectionId: ref.connectionId });

    const connection = await prisma.connection.findFirst({ where: { id: ref.connectionId, tenantId: ref.tenantId } });
    if (!connection || providerOfConnectionKey(connection.connectorId) !== id) {
      throw new OAuth2ConnectionError("connection_not_found", "No such connection in this tenant.", id);
    }
    if (connection.status !== ConnectionStatus.ACTIVE) {
      throw new OAuth2ConnectionError(
        "connection_inactive",
        `The connection is ${connection.status}; reconnect it.`,
        id,
      );
    }

    const stored = vaultedTokenSchema.safeParse(await getCredential(credentialRef(connection)));
    if (!stored.success) {
      await markConnectionError(connection, "credential_missing: no token in the vault");
      throw new OAuth2ConnectionError("credential_missing", "The connection has no stored token; reconnect it.", id);
    }

    const startedAt = Date.now();
    const { refreshToken } = stored.data;
    if (!refreshToken) {
      // A provider without refresh tokens: the vaulted access token is used until it is refused.
      return cache(connection, stored.data.accessToken!, DEFAULT_TOKEN_LIFETIME_S, startedAt);
    }

    const { status, body } = await post(
      client.tokenUrl,
      { grant_type: "refresh_token", refresh_token: refreshToken },
      client,
      true,
    );

    const oauthError = oauthErrorOf(body) ?? (status === 200 ? undefined : definition.refreshError?.(status, body));
    if (oauthError?.error === "invalid_grant") {
      // A reconnect may have stored a new token while this refresh was out: then the refused one is
      // simply old, and the connection is fine. Try again with what the vault holds now.
      const now = vaultedTokenSchema.safeParse(await getCredential(credentialRef(connection)).catch(() => null));
      if (now.success && now.data.refreshToken !== refreshToken) {
        log.info({ status }, `${definition.name} refused a refresh token that a reconnect had already replaced`);
        throw new OAuth2ConnectionError(
          "token_refresh_failed",
          `${definition.name} refused an old token; the connection was reconnected meanwhile, so try again.`,
          id,
        );
      }
      // Revoked by the user, expired, or the password changed.
      const lastError = oauthError.description ? `invalid_grant: ${oauthError.description}` : "invalid_grant";
      await markConnectionError(connection, lastError);
      log.warn({ status }, `${definition.name} refresh token rejected; connection marked ERROR`);
      throw new OAuth2ConnectionError(
        "invalid_grant",
        `${definition.name} rejected the refresh token; the user must reconnect.`,
        id,
      );
    }

    if (oauthError?.error === "unauthorized_client") {
      // The client is valid (saving checks it with the provider) but this token is not its own.
      await markConnectionError(connection, "unauthorized_client");
      log.warn({ status }, `${definition.name} refused a token issued to another app; connection marked ERROR`);
      throw new OAuth2ConnectionError(
        "client_changed",
        `${definition.name} refused this connection's token: it was issued to another ${definition.name} app than the one this gateway now uses. The user must reconnect.`,
        id,
      );
    }
    if (setupErrorOf(oauthError?.error) === "invalid_client") {
      log.warn({ status, oauthError: oauthError?.error }, `${definition.name} refused the gateway's app credentials`);
      throw new OAuth2ConnectionError(
        "client_rejected",
        `${definition.name} refused this gateway's app credentials; an instance admin must fix ${definition.name} in Gateway setup.`,
        id,
      );
    }

    const tokens = parseTokens(body);
    if (status !== 200 || !tokens) {
      log.warn({ status, oauthError: oauthError?.error }, `${definition.name} token refresh failed`);
      throw new OAuth2ConnectionError(
        "token_refresh_failed",
        `${definition.name}'s token endpoint answered ${status}.`,
        id,
      );
    }

    if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
      // The provider rotated the refresh token: keep the new one.
      await putCredential({
        ...credentialRef(connection),
        secret: { refreshToken: tokens.refreshToken, scope: tokens.scope ?? stored.data.scope ?? "" },
      });
    }

    const token = cache(connection, tokens.accessToken, tokens.expiresInSeconds ?? DEFAULT_TOKEN_LIFETIME_S, startedAt);
    log.debug({ expiresAt: token.expiresAt.toISOString() }, `${definition.name} access token refreshed`);
    return token;
  }

  return Object.freeze({
    definition,
    id,
    requireClient,
    scopesFor,
    start,
    complete,
    getAccessToken,
    forgetAccessToken,
    clearAccessTokenCache: () => accessTokens.clear(),
    revoke,
  });
}

/**
 * What a token error from any provider on this helper means for a tool call: reconnect for a broken
 * connection, try again later otherwise. Undefined for any other error.
 */
export function oauth2ConnectionFailure(
  error: unknown,
): { code: "connection_required" | "upstream_unavailable"; message: string } | undefined {
  if (!(error instanceof OAuth2ConnectionError)) return undefined;
  const message = `${error.message} (${error.code})`;
  return isBrokenConnection(error)
    ? { code: "connection_required", message }
    : { code: "upstream_unavailable", message };
}
