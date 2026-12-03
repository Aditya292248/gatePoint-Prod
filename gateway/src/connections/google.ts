/**
 * Delegated Google OAuth for user connections ("Connect Gmail").
 *
 * A signed-in dashboard user starts an authorization code flow with PKCE; the callback
 * exchanges the code, stores the refresh token in the credential vault and records a
 * Connection. Later, getGoogleAccessToken() turns the vaulted refresh token into a
 * short-lived access token for the gateway's own Gmail calls. Access tokens are cached in
 * this process's memory only and are never written to the database or logs; agents never
 * see any of these tokens.
 */
import { createHash, randomBytes } from "crypto";
import { gmailConnector } from "@gatepoint/connectors";
import { ConnectionStatus, type Connection } from "@prisma/client";
import { z } from "zod";

import { appendDecisionBestEffort } from "../audit/chain";
import { getConfig, type GoogleOAuthConfig } from "../config";
import { HttpError } from "../lib/errors";
import { logger as defaultLogger, type Logger } from "../lib/logger";
import { safeReturnPath } from "../lib/returnPath";
import { expiredStateSweepCutoff } from "../lib/stateSweep";
import { prisma } from "../prisma";
import { deleteCredential, getCredential, putCredential, type CredentialRef } from "../vault";

export const GMAIL_CONNECTOR_ID = gmailConnector.id;

/** How long a "connect" click stays valid: the user has this long to finish Google's consent screen. */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/** Access tokens are cached until their expiry minus this margin, and never for longer than the cap. */
export const ACCESS_TOKEN_EXPIRY_MARGIN_MS = 2 * 60 * 1000;
export const ACCESS_TOKEN_MAX_CACHE_MS = 50 * 60 * 1000;

const HTTP_TIMEOUT_MS = 10_000;
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
// Tolerated clock difference when checking the id_token's exp.
const CLOCK_SKEW_MS = 60_000;

/**
 * The scopes requested on "Connect Gmail": `openid email` (to learn which Google account
 * this is) plus every Gmail scope an action in the connector manifest needs.
 */
export function gmailOAuthScopes(): string[] {
  const actionScopes = new Set(gmailConnector.actions.flatMap((action) => action.scopes));
  return ["openid", "email", ...[...actionScopes].sort()];
}

/** The Google OAuth settings, or 503 google_oauth_not_configured when GOOGLE_CLIENT_ID/SECRET are unset. */
export function requireGoogleConfig(): GoogleOAuthConfig {
  const google = getConfig().google;
  if (!google) {
    throw new HttpError(
      503,
      "google_oauth_not_configured",
      "Google OAuth is not configured on this gateway: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
    );
  }
  return google;
}

export type GoogleAuthorizationErrorCode =
  | "invalid_state"
  | "state_expired"
  | "access_denied"
  | "google_error"
  | "token_exchange_failed"
  | "no_refresh_token"
  | "invalid_id_token"
  | "scope_not_granted";

/**
 * Why the OAuth callback refused to create a connection. The route sends the browser back
 * to the web UI with `?error=<code>`; nothing was stored. Messages never contain tokens.
 * `returnPath` is the stored return path of the flow, set only once the state was found to
 * belong to this session (a forged or foreign state never picks where the browser goes).
 */
export class GoogleAuthorizationError extends Error {
  returnPath: string | null = null;

  constructor(
    readonly code: GoogleAuthorizationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GoogleAuthorizationError";
  }
}

export type GoogleConnectionErrorCode =
  | "not_configured"
  | "connection_not_found"
  | "connection_inactive"
  | "credential_missing"
  | "invalid_grant"
  | "token_refresh_failed";

/**
 * getGoogleAccessToken() could not produce an access token. `invalid_grant` (the user
 * revoked access, or the refresh token expired) and `credential_missing` also mark the
 * Connection ERROR; `token_refresh_failed` is treated as transient and changes nothing.
 */
export class GoogleConnectionError extends Error {
  constructor(
    readonly code: GoogleConnectionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GoogleConnectionError";
  }
}

const hashState = (state: string) => createHash("sha256").update(state).digest("hex");

const credentialRef = (connection: Pick<Connection, "tenantId" | "id">): CredentialRef => ({
  tenantId: connection.tenantId,
  ownerType: "connection",
  ownerId: connection.id,
});

/** What the vault holds for a Google connection. */
const vaultedTokenSchema = z.object({ refreshToken: z.string().min(1), scope: z.string().optional() });

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  id_token: z.string().optional(),
});

const tokenErrorSchema = z.object({ error: z.string(), error_description: z.string().optional() });

const idTokenClaimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  azp: z.string().optional(),
  exp: z.number(),
  sub: z.string().min(1).max(255),
  email: z.string().email().max(320),
  email_verified: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
});

async function postForm(url: string, params: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON; callers only look at the status then.
  }
  return { status: response.status, body };
}

function oauthErrorOf(body: unknown): { error: string; description?: string } | undefined {
  const parsed = tokenErrorSchema.safeParse(body);
  return parsed.success
    ? { error: parsed.data.error.slice(0, 64), description: parsed.data.error_description?.slice(0, 200) }
    : undefined;
}

/**
 * Starts "Connect Gmail" for a signed-in user: stores a one-time state bound to the user and
 * tenant (with the PKCE verifier and where to return to) and returns Google's authorization URL
 * to redirect to. `returnPath` must be a same-origin relative path in the web app (400
 * invalid_return_to otherwise); without one the callback returns to the Connections page.
 */
export async function startGoogleAuthorization(input: {
  tenantId: string;
  userId: string;
  returnPath?: string;
}): Promise<string> {
  const google = requireGoogleConfig();
  const returnPath = input.returnPath === undefined ? null : safeReturnPath(input.returnPath);
  if (returnPath === undefined) {
    throw new HttpError(400, "invalid_return_to", "return_to must be a relative path in the web app.");
  }
  const state = randomBytes(32).toString("base64url");
  // 64 characters, inside RFC 7636's 43-128.
  const codeVerifier = randomBytes(48).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const now = Date.now();

  // Abandoned flows leave rows behind; sweep them here rather than on a timer. Only rows past the
  // grace go (lib/stateSweep.ts), so a just-expired state still answers state_expired.
  await prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: expiredStateSweepCutoff(now) } } });
  await prisma.oAuthState.create({
    data: {
      stateHash: hashState(state),
      tenantId: input.tenantId,
      userId: input.userId,
      connectorId: GMAIL_CONNECTOR_ID,
      codeVerifier,
      returnPath,
      createdAt: new Date(now),
      expiresAt: new Date(now + OAUTH_STATE_TTL_MS),
    },
  });

  const url = new URL(google.authUrl);
  url.search = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: google.redirectUri,
    response_type: "code",
    scope: gmailOAuthScopes().join(" "),
    // A refresh token, and a fresh one on every connect (Google only returns one with consent).
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

/**
 * Deletes the state row (so it can be used once, even by a failing attempt), then checks
 * that it was issued to this tenant and user and has not expired. Returns the PKCE verifier and
 * the stored return path.
 */
async function consumeState(
  state: string | undefined,
  tenantId: string,
  userId: string,
): Promise<{ codeVerifier: string; returnPath: string | null }> {
  if (!state || state.length > 256) {
    throw new GoogleAuthorizationError("invalid_state", "The OAuth state is missing.");
  }

  const rows = await prisma.oAuthState.findMany({ where: { stateHash: hashState(state) }, take: 1 });
  const row = rows[0];
  // deleteMany's count tells whether this request removed it; a concurrent replay gets 0.
  const { count } = row ? await prisma.oAuthState.deleteMany({ where: { stateHash: row.stateHash } }) : { count: 0 };

  if (!row || count === 0) {
    throw new GoogleAuthorizationError("invalid_state", "The OAuth state is unknown or was already used.");
  }
  if (row.tenantId !== tenantId || row.userId !== userId || row.connectorId !== GMAIL_CONNECTOR_ID) {
    throw new GoogleAuthorizationError("invalid_state", "The OAuth state was issued to a different session.");
  }
  // Checked again here: the column is only ever written by startGoogleAuthorization.
  const returnPath = row.returnPath === null ? null : (safeReturnPath(row.returnPath) ?? null);
  if (row.expiresAt.getTime() <= Date.now()) {
    const error = new GoogleAuthorizationError("state_expired", "The OAuth state has expired; start again.");
    error.returnPath = returnPath;
    throw error;
  }
  return { codeVerifier: row.codeVerifier, returnPath };
}

/**
 * Reads the Google account from the id_token. The token came straight from Google's token
 * endpoint over TLS in this request, so (OpenID Connect Core 3.1.3.7) TLS authenticates the
 * issuer and the signature is not checked; iss, aud/azp, exp and email_verified are.
 */
function readIdToken(idToken: string | undefined, clientId: string): { sub: string; email: string } {
  const payload = idToken?.split(".")[1];
  let claims: unknown;
  try {
    claims = payload ? JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) : undefined;
  } catch {
    claims = undefined;
  }

  const parsed = idTokenClaimsSchema.safeParse(claims);
  if (!parsed.success) {
    throw new GoogleAuthorizationError("invalid_id_token", "Google's id_token is missing or malformed.");
  }
  const { iss, aud, azp, exp, sub, email, email_verified } = parsed.data;
  const audiences = Array.isArray(aud) ? aud : [aud];

  if (!GOOGLE_ISSUERS.has(iss)) {
    throw new GoogleAuthorizationError("invalid_id_token", "The id_token was not issued by Google.");
  }
  if (!audiences.includes(clientId) || (audiences.length > 1 && azp !== clientId)) {
    throw new GoogleAuthorizationError("invalid_id_token", "The id_token was issued to a different client.");
  }
  if (exp * 1000 + CLOCK_SKEW_MS <= Date.now()) {
    throw new GoogleAuthorizationError("invalid_id_token", "The id_token has expired.");
  }
  if (email_verified !== true && email_verified !== "true") {
    throw new GoogleAuthorizationError("invalid_id_token", "The Google account's email address is not verified.");
  }
  return { sub, email: email.toLowerCase() };
}

export interface GoogleCallbackQuery {
  code?: string;
  state?: string;
  error?: string;
}

export interface CompletedAuthorization {
  connection: Connection;
  created: boolean;
  /** Where the flow was started from (the stored return path), or null for the Connections page. */
  returnPath: string | null;
}

interface CallbackInput {
  tenantId: string;
  userId: string;
  query: GoogleCallbackQuery;
  log?: Logger;
}

/**
 * Finishes "Connect Gmail": validates the state, exchanges the code (with the PKCE verifier),
 * identifies the Google account, then upserts the Connection and vaults `{ refreshToken, scope }`.
 * Throws GoogleAuthorizationError, with nothing stored, when any step fails; once the state is
 * known to be this session's, the error carries its return path.
 */
export async function completeGoogleAuthorization(input: CallbackInput): Promise<CompletedAuthorization> {
  const google = requireGoogleConfig();
  const log = (input.log ?? defaultLogger).child({ component: "google-oauth" });
  const { codeVerifier, returnPath } = await consumeState(input.query.state, input.tenantId, input.userId);

  try {
    return { ...(await exchangeAndSave(google, log, input, codeVerifier)), returnPath };
  } catch (error) {
    if (error instanceof GoogleAuthorizationError) error.returnPath = returnPath;
    throw error;
  }
}

async function exchangeAndSave(
  google: GoogleOAuthConfig,
  log: Logger,
  input: CallbackInput,
  codeVerifier: string,
): Promise<Omit<CompletedAuthorization, "returnPath">> {
  if (input.query.error) {
    const code = input.query.error === "access_denied" ? "access_denied" : "google_error";
    throw new GoogleAuthorizationError(code, `Google returned an error: ${input.query.error.slice(0, 64)}.`);
  }
  if (!input.query.code) {
    throw new GoogleAuthorizationError("google_error", "Google's callback has no authorization code.");
  }

  const { status, body } = await postForm(google.tokenUrl, {
    grant_type: "authorization_code",
    code: input.query.code,
    code_verifier: codeVerifier,
    redirect_uri: google.redirectUri,
    client_id: google.clientId,
    client_secret: google.clientSecret,
  });
  const tokens = tokenResponseSchema.safeParse(body);
  if (status !== 200 || !tokens.success) {
    log.warn({ status, oauthError: oauthErrorOf(body)?.error }, "Google code exchange failed");
    throw new GoogleAuthorizationError("token_exchange_failed", `Google's token endpoint answered ${status}.`);
  }

  // Never store or keep the access token from the exchange; tokens are fetched on use.
  const { refresh_token: refreshToken, scope, id_token: idToken } = tokens.data;
  if (!refreshToken) {
    throw new GoogleAuthorizationError(
      "no_refresh_token",
      "Google did not return a refresh token, so the gateway could not act for this account later.",
    );
  }

  const account = readIdToken(idToken, google.clientId);
  const grantedScopes = [...new Set((scope ?? "").split(" ").filter(Boolean))].sort();
  const connectorScopes = new Set(gmailConnector.actions.flatMap((action) => action.scopes));
  if (!grantedScopes.some((granted) => connectorScopes.has(granted))) {
    throw new GoogleAuthorizationError(
      "scope_not_granted",
      "No Gmail permission was granted on Google's consent screen.",
    );
  }

  const result = await saveConnection({
    tenantId: input.tenantId,
    userId: input.userId,
    externalAccountId: account.sub,
    externalEmail: account.email,
    grantedScopes,
    refreshToken,
    log,
  });
  log.info(
    { tenantId: input.tenantId, connectionId: result.connection.id, created: result.created, grantedScopes },
    "Google connection stored",
  );
  return result;
}

async function saveConnection(input: {
  tenantId: string;
  userId: string;
  externalAccountId: string;
  externalEmail: string;
  grantedScopes: string[];
  refreshToken: string;
  log: Logger;
}): Promise<Omit<CompletedAuthorization, "returnPath">> {
  const secret = { refreshToken: input.refreshToken, scope: input.grantedScopes.join(" ") };
  const fields = {
    externalEmail: input.externalEmail,
    grantedScopes: input.grantedScopes,
    status: ConnectionStatus.ACTIVE,
    lastError: null,
  };
  const existing = await prisma.connection.findUnique({
    where: {
      tenantId_userId_connectorId_externalAccountId: {
        tenantId: input.tenantId,
        userId: input.userId,
        connectorId: GMAIL_CONNECTOR_ID,
        externalAccountId: input.externalAccountId,
      },
    },
  });

  // Recorded after the connection is stored, best effort: the user granted access at Google
  // whatever the log says, so a log failure must not fail the connect. The Google account
  // itself is not recorded (connectionId identifies it; the log cannot be erased).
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
    // Reconnecting the same account: replace the token first, so a failed token write leaves
    // the old token and row as they were.
    await putCredential({ ...credentialRef(existing), secret });
    forgetGoogleAccessToken(existing.id);
    const connection = await prisma.connection.update({ where: { id: existing.id }, data: fields });
    await recordAdded(connection, true);
    return { connection, created: false };
  }

  const connection = await prisma.connection.create({
    data: {
      tenantId: input.tenantId,
      userId: input.userId,
      connectorId: GMAIL_CONNECTOR_ID,
      externalAccountId: input.externalAccountId,
      ...fields,
    },
  });
  try {
    await putCredential({ ...credentialRef(connection), secret });
  } catch (error) {
    // No connection without its credential.
    await prisma.connection.delete({ where: { id: connection.id } }).catch(() => undefined);
    throw error;
  }
  await recordAdded(connection, false);
  return { connection, created: true };
}

/** Revokes a token at Google. Best effort: returns false (and logs the status) on any failure. */
async function revokeAtGoogle(google: GoogleOAuthConfig, token: string, log: Logger): Promise<boolean> {
  try {
    const { status } = await postForm(google.revokeUrl, { token });
    if (status === 200) {
      return true;
    }
    log.warn({ status }, "Google token revocation was refused");
  } catch (error) {
    log.warn({ err: error instanceof Error ? error.message : String(error) }, "Google token revocation failed");
  }
  return false;
}

/**
 * Disconnects: marks the Connection REVOKED, revokes its refresh token at Google (best
 * effort, so a Google outage cannot keep a credential in the vault), deletes the vaulted
 * credential and drops any cached access token.
 */
export async function revokeConnection(
  connection: Pick<Connection, "id" | "tenantId" | "connectorId" | "userId">,
  log: Logger = defaultLogger,
  actor: { revokedByUserId: string | null } = { revokedByUserId: null },
): Promise<{ upstreamRevoked: boolean }> {
  const ref = credentialRef(connection);
  const child = log.child({ component: "google-oauth", connectionId: connection.id });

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
  forgetGoogleAccessToken(connection.id);

  let upstreamRevoked = false;
  const google = getConfig().google;
  try {
    const stored = vaultedTokenSchema.safeParse(await getCredential(ref));
    if (stored.success && google) {
      upstreamRevoked = await revokeAtGoogle(google, stored.data.refreshToken, child);
    }
  } catch (error) {
    // An undecryptable credential is deleted below all the same.
    child.warn({ err: error instanceof Error ? error.name : "unknown" }, "Could not read the credential to revoke it");
  }

  await deleteCredential(ref);
  return { upstreamRevoked };
}

interface CachedAccessToken {
  tenantId: string;
  accessToken: string;
  expiresAt: number;
}

// Process memory only. Keyed by connection id; the tenant is checked on every hit.
const accessTokens = new Map<string, CachedAccessToken>();
const refreshes = new Map<string, Promise<GoogleAccessToken>>();

export interface GoogleAccessToken {
  accessToken: string;
  /** When the cache stops handing this token out (before Google's own expiry). */
  expiresAt: Date;
}

/** Drops a connection's cached access token (after a reconnect or revoke). */
export function forgetGoogleAccessToken(connectionId: string): void {
  accessTokens.delete(connectionId);
}

/** Empties the access token cache (tests). */
export function clearGoogleAccessTokenCache(): void {
  accessTokens.clear();
}

/**
 * A Google access token for an ACTIVE connection in this tenant, from the in-memory cache or
 * by refreshing the vaulted refresh token. Concurrent calls for one connection share a single
 * refresh. Throws GoogleConnectionError; on invalid_grant the Connection is marked ERROR.
 */
export async function getGoogleAccessToken(
  ref: { tenantId: string; connectionId: string },
  options: { log?: Logger } = {},
): Promise<GoogleAccessToken> {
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
  forgetGoogleAccessToken(connection.id);
  await prisma.connection.updateMany({
    where: { id: connection.id, tenantId: connection.tenantId, status: ConnectionStatus.ACTIVE },
    data: { status: ConnectionStatus.ERROR, lastError },
  });
}

async function refreshAccessToken(
  ref: { tenantId: string; connectionId: string },
  baseLog: Logger,
): Promise<GoogleAccessToken> {
  const google = getConfig().google;
  if (!google) {
    throw new GoogleConnectionError("not_configured", "Google OAuth is not configured on this gateway.");
  }
  const log = baseLog.child({ component: "google-oauth", connectionId: ref.connectionId });

  const connection = await prisma.connection.findFirst({ where: { id: ref.connectionId, tenantId: ref.tenantId } });
  if (!connection) {
    throw new GoogleConnectionError("connection_not_found", "No such connection in this tenant.");
  }
  if (connection.status !== ConnectionStatus.ACTIVE) {
    throw new GoogleConnectionError("connection_inactive", `The connection is ${connection.status}; reconnect it.`);
  }

  const stored = vaultedTokenSchema.safeParse(await getCredential(credentialRef(connection)));
  if (!stored.success) {
    await markConnectionError(connection, "credential_missing: no refresh token in the vault");
    throw new GoogleConnectionError("credential_missing", "The connection has no stored refresh token; reconnect it.");
  }

  const startedAt = Date.now();
  const { status, body } = await postForm(google.tokenUrl, {
    grant_type: "refresh_token",
    refresh_token: stored.data.refreshToken,
    client_id: google.clientId,
    client_secret: google.clientSecret,
  });

  const oauthError = oauthErrorOf(body);
  if (oauthError?.error === "invalid_grant") {
    // Revoked by the user, expired (7 days for apps in Testing mode), or the password changed.
    const lastError = oauthError.description ? `invalid_grant: ${oauthError.description}` : "invalid_grant";
    await markConnectionError(connection, lastError);
    log.warn({ status }, "Google refresh token rejected; connection marked ERROR");
    throw new GoogleConnectionError("invalid_grant", "Google rejected the refresh token; the user must reconnect.");
  }

  const tokens = tokenResponseSchema.safeParse(body);
  if (status !== 200 || !tokens.success) {
    log.warn({ status, oauthError: oauthError?.error }, "Google token refresh failed");
    throw new GoogleConnectionError("token_refresh_failed", `Google's token endpoint answered ${status}.`);
  }

  if (tokens.data.refresh_token && tokens.data.refresh_token !== stored.data.refreshToken) {
    // Google rotated the refresh token: keep the new one.
    await putCredential({
      ...credentialRef(connection),
      secret: { refreshToken: tokens.data.refresh_token, scope: tokens.data.scope ?? stored.data.scope ?? "" },
    });
  }

  const lifetimeMs = (tokens.data.expires_in ?? 3600) * 1000 - ACCESS_TOKEN_EXPIRY_MARGIN_MS;
  const expiresAt = startedAt + Math.max(0, Math.min(lifetimeMs, ACCESS_TOKEN_MAX_CACHE_MS));
  accessTokens.set(connection.id, { tenantId: connection.tenantId, accessToken: tokens.data.access_token, expiresAt });
  log.debug({ expiresAt: new Date(expiresAt).toISOString() }, "Google access token refreshed");
  return { accessToken: tokens.data.access_token, expiresAt: new Date(expiresAt) };
}
