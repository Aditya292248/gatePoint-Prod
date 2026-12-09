/**
 * "Connect GitHub" through a GitHub App, with user-to-server tokens.
 *
 * Why a GitHub App and not an OAuth App: at install the user picks which repositories the app can
 * reach, and its user tokens expire (8 h) with a refresh token, whereas an OAuth App's `repo` scope
 * would reach every private repository the user can see.
 *
 * The flow, for a signed-in dashboard user:
 * 1. /start stores a one-time state (bound to the tenant and user here, and to the browser by the
 *    route's cookie) and sends the browser to GitHub's authorize page, with PKCE.
 * 2. The callback exchanges the code, reads the GitHub user and lists the app's installations the
 *    user can reach. With none (the app is not installed yet), it sends the browser on to the app's
 *    install page with a second state, where the user picks the repositories; GitHub then comes back
 *    to the callback with `setup_action=install` and a new code (the app must have "Request user
 *    authorization (OAuth) during installation" on). With at least one, it stores the Connection and
 *    vaults the access token, the refresh token and their expiry.
 * 3. getGitHubAccessToken() hands out the access token, refreshing it when it has expired. GitHub's
 *    refresh tokens are single-use, so each refresh writes the new pair back to the vault.
 *
 * Tokens are cached in this process's memory and the vault only: never in a database column, a log
 * line or a response. Agents never see them.
 */
import { createHash, randomBytes } from "crypto";
import { ConnectionStatus, type Connection } from "@prisma/client";
import { z } from "zod";

import { appendDecisionBestEffort } from "../audit/chain";
import type { GitHubAppConfig } from "../config";
import { providerConfig } from "../providers/credentials";
import { HttpError } from "../lib/errors";
import { logger as defaultLogger, type Logger } from "../lib/logger";
import { safeReturnPath } from "../lib/returnPath";
import { expiredStateSweepCutoff } from "../lib/stateSweep";
import { prisma } from "../prisma";
import { constantTimeCompare } from "../utils/security";
import { setupErrorOf, type SetupErrorCode } from "./setupErrors";
import { deleteCredential, getCredential, putCredential, type CredentialRef } from "../vault";

/** Connection.connectorId and OAuthState.connectorId for GitHub. */
export const GITHUB_CONNECTOR_ID = "github";

/** How long a "connect" click stays valid: the user has this long to finish on GitHub. */
export const GITHUB_STATE_TTL_MS = 10 * 60 * 1000;

/** A vaulted access token is used until its expiry minus this margin, then refreshed. */
export const GITHUB_TOKEN_EXPIRY_MARGIN_MS = 5 * 60 * 1000;

const HTTP_TIMEOUT_MS = 10_000;
const GITHUB_API_VERSION = "2022-11-28";

/** The permissions the demo connection has in CONNECTOR_MODE=fake (what docs/setup/GITHUB_APP.md asks for). */
export const FAKE_GITHUB_PERMISSIONS: Readonly<Record<string, string>> = Object.freeze({
  contents: "write",
  issues: "write",
  metadata: "read",
  pull_requests: "write",
});
export const FAKE_GITHUB_ACCOUNT = Object.freeze({ id: "fake-github-user", login: "gatepoint-demo" });

/** The GitHub App settings, or 503 github_app_not_configured when GITHUB_APP_* are unset. */
export function requireGitHubConfig(): GitHubAppConfig {
  const github = providerConfig("github");
  if (!github) {
    throw new HttpError(
      503,
      "github_app_not_configured",
      "GitHub is not configured on this gateway: set GITHUB_APP_ID, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and GITHUB_APP_SLUG.",
    );
  }
  return github;
}

export type GitHubAuthorizationErrorCode =
  | "invalid_state"
  | "state_expired"
  | "access_denied"
  | "github_error"
  | "token_exchange_failed"
  | "no_refresh_token"
  | "user_lookup_failed"
  | "app_not_installed"
  | "install_requested"
  | SetupErrorCode;

/**
 * Why the callback refused to create a connection. The route sends the browser back to the web UI
 * with `?error=<code>&connector=github`; nothing was stored. Messages never contain tokens.
 * `returnPath` is set only once the state was found to belong to this session and browser.
 */
export class GitHubAuthorizationError extends Error {
  returnPath: string | null = null;

  constructor(
    readonly code: GitHubAuthorizationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GitHubAuthorizationError";
  }
}

export type GitHubConnectionErrorCode =
  | "not_configured"
  | "fake_mode"
  | "connection_not_found"
  | "connection_inactive"
  | "credential_missing"
  | "bad_refresh_token"
  | "client_rejected"
  | "token_refresh_failed";

/**
 * getGitHubAccessToken() could not produce an access token. `bad_refresh_token` (the user revoked
 * the app, or the refresh token expired after six months) and `credential_missing` also mark the
 * Connection ERROR; `token_refresh_failed` is treated as transient and changes nothing, as is
 * `client_rejected` (GitHub refuses the app's client id or secret: an instance admin must fix it).
 */
export class GitHubConnectionError extends Error {
  constructor(
    readonly code: GitHubConnectionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "GitHubConnectionError";
  }
}

const hashState = (state: string) => createHash("sha256").update(state).digest("hex");

const credentialRef = (connection: Pick<Connection, "tenantId" | "id">): CredentialRef => ({
  tenantId: connection.tenantId,
  ownerType: "connection",
  ownerId: connection.id,
});

/** What the vault holds for a GitHub connection. Times are ISO 8601. */
const vaultedTokensSchema = z.object({
  accessToken: z.string().min(1),
  accessTokenExpiresAt: z.string().datetime(),
  refreshToken: z.string().min(1),
  refreshTokenExpiresAt: z.string().datetime().nullable(),
});
type VaultedTokens = z.infer<typeof vaultedTokensSchema>;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().positive().optional(),
});

const tokenErrorSchema = z.object({ error: z.string(), error_description: z.string().optional() });

const userSchema = z.object({ id: z.number().int().positive(), login: z.string().min(1).max(100) });

const installationsSchema = z.object({
  total_count: z.number().int().nonnegative(),
  installations: z.array(
    z.object({
      id: z.number().int(),
      permissions: z.record(z.string()).optional(),
    }),
  ),
});

async function httpJson(url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON (e.g. 204); callers only look at the status then.
  }
  return { status: response.status, body };
}

/** POST to GitHub's token endpoint. GitHub answers OAuth errors with 200 and an `error` field. */
function postToken(github: GitHubAppConfig, params: Record<string, string>) {
  return httpJson(`${github.webUrl}/login/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: github.clientId, client_secret: github.clientSecret, ...params }),
  });
}

function getApi(github: GitHubAppConfig, path: string, accessToken: string) {
  return httpJson(`${github.apiUrl}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${accessToken}`,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    },
  });
}

function oauthErrorOf(body: unknown): string | undefined {
  const parsed = tokenErrorSchema.safeParse(body);
  return parsed.success ? parsed.data.error.slice(0, 64) : undefined;
}

/**
 * The token response as what the vault keeps, or undefined when it has no refresh token or expiry
 * (the app has "Expire user authorization tokens" turned off).
 */
function vaultedTokensOf(body: z.infer<typeof tokenResponseSchema>, issuedAt: number): VaultedTokens | undefined {
  if (!body.refresh_token || !body.expires_in) return undefined;
  return {
    accessToken: body.access_token,
    accessTokenExpiresAt: new Date(issuedAt + body.expires_in * 1000).toISOString(),
    refreshToken: body.refresh_token,
    refreshTokenExpiresAt: body.refresh_token_expires_in
      ? new Date(issuedAt + body.refresh_token_expires_in * 1000).toISOString()
      : null,
  };
}

/**
 * The installations' permissions as scopes, e.g. `contents:read`, `contents:write`, sorted. `write`
 * includes `read` and `admin` includes both, so an action can require just the access it needs.
 */
export function permissionScopes(permissionSets: readonly Readonly<Record<string, string>>[]): string[] {
  const implied: Record<string, string[]> = {
    read: ["read"],
    write: ["read", "write"],
    admin: ["read", "write", "admin"],
  };
  const scopes = new Set<string>();
  for (const permissions of permissionSets) {
    for (const [name, level] of Object.entries(permissions)) {
      for (const each of implied[level] ?? []) scopes.add(`${name}:${each}`);
    }
  }
  return [...scopes].sort();
}

// ---- Starting ---------------------------------------------------------------------------------

/** CONNECTOR_MODE=fake: codes the fake "GitHub" handed out, each usable once, in process memory. */
const fakeCodes = new Set<string>();

type StateStep = "authorize" | "install";

async function storeState(input: {
  tenantId: string;
  userId: string;
  returnPath: string | null;
  codeVerifier: string;
}): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const now = Date.now();
  // Abandoned flows leave rows behind; sweep them here rather than on a timer. Only rows past the
  // grace go (lib/stateSweep.ts), so a just-expired state still answers state_expired.
  await prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: expiredStateSweepCutoff(now) } } });
  await prisma.oAuthState.create({
    data: {
      stateHash: hashState(state),
      tenantId: input.tenantId,
      userId: input.userId,
      connectorId: GITHUB_CONNECTOR_ID,
      // The PKCE verifier of the authorize step. The install step has none (GitHub's install page
      // takes no code_challenge): the column is required, so it holds an empty string.
      codeVerifier: input.codeVerifier,
      returnPath: input.returnPath,
      createdAt: new Date(now),
      expiresAt: new Date(now + GITHUB_STATE_TTL_MS),
    },
  });
  return state;
}

/**
 * Starts "Connect GitHub" for a signed-in user. Returns GitHub's authorize URL to redirect to and
 * the state, which the caller also binds to the browser (the callback cookie). `returnPath` must be
 * a same-origin relative path in the web app (400 invalid_return_to otherwise). In fake mode the URL
 * is the gateway's own callback with a code only this process accepts.
 */
export async function startGitHubAuthorization(input: {
  tenantId: string;
  userId: string;
  returnPath?: string;
}): Promise<{ url: string; state: string }> {
  const github = requireGitHubConfig();
  const returnPath = input.returnPath === undefined ? null : safeReturnPath(input.returnPath);
  if (returnPath === undefined) {
    throw new HttpError(400, "invalid_return_to", "return_to must be a relative path in the web app.");
  }

  const codeVerifier = randomBytes(48).toString("base64url");
  const state = await storeState({ tenantId: input.tenantId, userId: input.userId, returnPath, codeVerifier });

  if (github.mode === "fake") {
    const code = `fake-github-code-${randomBytes(16).toString("hex")}`;
    fakeCodes.add(code);
    const url = new URL(github.redirectUri);
    url.searchParams.set("code", code);
    url.searchParams.set("state", state);
    return { url: url.href, state };
  }

  const url = new URL(`${github.webUrl}/login/oauth/authorize`);
  url.search = new URLSearchParams({
    client_id: github.clientId,
    redirect_uri: github.redirectUri,
    state,
    code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return { url: url.href, state };
}

// ---- Completing -------------------------------------------------------------------------------

/**
 * Deletes the state row (so it works once, even for a failing attempt), then checks that it was
 * issued to this tenant and user, in this browser (`boundState`, from the callback cookie), and
 * has not expired.
 */
async function consumeState(
  state: string | undefined,
  boundState: string | undefined,
  tenantId: string,
  userId: string,
): Promise<{ step: StateStep; codeVerifier: string; returnPath: string | null }> {
  if (!state || state.length > 256) {
    throw new GitHubAuthorizationError("invalid_state", "The OAuth state is missing.");
  }

  const rows = await prisma.oAuthState.findMany({ where: { stateHash: hashState(state) }, take: 1 });
  const row = rows[0];
  // deleteMany's count tells whether this request removed it; a concurrent replay gets 0.
  const { count } = row ? await prisma.oAuthState.deleteMany({ where: { stateHash: row.stateHash } }) : { count: 0 };

  if (!row || count === 0) {
    throw new GitHubAuthorizationError("invalid_state", "The OAuth state is unknown or was already used.");
  }
  if (row.tenantId !== tenantId || row.userId !== userId || row.connectorId !== GITHUB_CONNECTOR_ID) {
    throw new GitHubAuthorizationError("invalid_state", "The OAuth state was issued to a different session.");
  }
  if (!boundState || !constantTimeCompare(boundState, state)) {
    throw new GitHubAuthorizationError("invalid_state", "The connection was not started in this browser.");
  }
  const returnPath = row.returnPath === null ? null : (safeReturnPath(row.returnPath) ?? null);
  if (row.expiresAt.getTime() <= Date.now()) {
    const error = new GitHubAuthorizationError("state_expired", "The OAuth state has expired; start again.");
    error.returnPath = returnPath;
    throw error;
  }
  return { step: row.codeVerifier ? "authorize" : "install", codeVerifier: row.codeVerifier, returnPath };
}

export interface GitHubCallbackQuery {
  code?: string;
  state?: string;
  error?: string;
  /** "install" after the app was installed, "request" when an organization owner must approve it. */
  setupAction?: string;
}

export type CompletedGitHubAuthorization =
  | { kind: "connected"; connection: Connection; created: boolean; returnPath: string | null }
  /** The app is not installed yet: send the browser to `url` and bind `state` to it like /start does. */
  | { kind: "install"; url: string; state: string; returnPath: string | null };

interface CallbackInput {
  tenantId: string;
  userId: string;
  query: GitHubCallbackQuery;
  /** The state from the callback cookie, set by /start (or by the install step) in this browser. */
  boundState: string | undefined;
  log?: Logger;
}

/**
 * Finishes "Connect GitHub" (or moves it on to the install page). Throws GitHubAuthorizationError,
 * with nothing stored, when any step fails; once the state is known to be this session's, the error
 * carries its return path.
 */
export async function completeGitHubAuthorization(input: CallbackInput): Promise<CompletedGitHubAuthorization> {
  const github = requireGitHubConfig();
  const log = (input.log ?? defaultLogger).child({ component: "github-oauth" });
  const state = await consumeState(input.query.state, input.boundState, input.tenantId, input.userId);

  try {
    return await exchangeAndSave(github, log, input, state);
  } catch (error) {
    if (error instanceof GitHubAuthorizationError) error.returnPath = state.returnPath;
    throw error;
  }
}

async function exchangeAndSave(
  github: GitHubAppConfig,
  log: Logger,
  input: CallbackInput,
  state: { step: StateStep; codeVerifier: string; returnPath: string | null },
): Promise<CompletedGitHubAuthorization> {
  const { query } = input;
  if (query.error) {
    const code = query.error === "access_denied" ? "access_denied" : (setupErrorOf(query.error) ?? "github_error");
    throw new GitHubAuthorizationError(code, `GitHub returned an error: ${query.error.slice(0, 64)}.`);
  }
  if (query.setupAction === "request") {
    throw new GitHubAuthorizationError(
      "install_requested",
      "The install was sent to an organization owner for approval; connect again once it is approved.",
    );
  }
  if (!query.code) {
    throw new GitHubAuthorizationError(
      "github_error",
      'GitHub\'s callback has no authorization code. Is "Request user authorization (OAuth) during installation" on?',
    );
  }

  if (github.mode === "fake") {
    if (!fakeCodes.delete(query.code)) {
      throw new GitHubAuthorizationError("token_exchange_failed", "The demo GitHub code is unknown or was used.");
    }
    const result = await saveConnection({
      tenantId: input.tenantId,
      userId: input.userId,
      account: FAKE_GITHUB_ACCOUNT,
      grantedScopes: permissionScopes([FAKE_GITHUB_PERMISSIONS]),
      tokens: null,
      log,
    });
    return { kind: "connected", ...result, returnPath: state.returnPath };
  }

  const issuedAt = Date.now();
  const exchange = await postToken(github, {
    code: query.code,
    redirect_uri: github.redirectUri,
    ...(state.codeVerifier ? { code_verifier: state.codeVerifier } : {}),
  });
  const parsed = tokenResponseSchema.safeParse(exchange.body);
  if (exchange.status !== 200 || !parsed.success) {
    const oauthError = oauthErrorOf(exchange.body);
    log.warn({ status: exchange.status, oauthError }, "GitHub code exchange failed");
    throw new GitHubAuthorizationError(
      setupErrorOf(oauthError) ?? "token_exchange_failed",
      `GitHub's token endpoint answered ${exchange.status}.`,
    );
  }
  const tokens = vaultedTokensOf(parsed.data, issuedAt);
  if (!tokens) {
    throw new GitHubAuthorizationError(
      "no_refresh_token",
      'GitHub returned a token without a refresh token: turn on "Expire user authorization tokens" for the app.',
    );
  }

  const user = await getApi(github, "/user", tokens.accessToken);
  const account = userSchema.safeParse(user.body);
  if (user.status !== 200 || !account.success) {
    log.warn({ status: user.status }, "GitHub user lookup failed");
    throw new GitHubAuthorizationError("user_lookup_failed", `GitHub's /user answered ${user.status}.`);
  }

  const listed = await getApi(github, "/user/installations?per_page=100", tokens.accessToken);
  const installations = installationsSchema.safeParse(listed.body);
  if (listed.status !== 200 || !installations.success) {
    log.warn({ status: listed.status }, "GitHub installation lookup failed");
    throw new GitHubAuthorizationError("user_lookup_failed", `GitHub's /user/installations answered ${listed.status}.`);
  }

  if (installations.data.installations.length === 0) {
    if (state.step === "install") {
      // Back from the install page and still nothing: stop rather than loop.
      throw new GitHubAuthorizationError("app_not_installed", "The GitHub App is not installed on any account.");
    }
    // The token just issued is dropped: the install step brings a new code.
    const installState = await storeState({
      tenantId: input.tenantId,
      userId: input.userId,
      returnPath: state.returnPath,
      codeVerifier: "",
    });
    const url = new URL(`${github.webUrl}/apps/${encodeURIComponent(github.slug)}/installations/new`);
    url.searchParams.set("state", installState);
    log.info({ tenantId: input.tenantId }, "GitHub App not installed yet; sending the user to the install page");
    return { kind: "install", url: url.href, state: installState, returnPath: state.returnPath };
  }

  const grantedScopes = permissionScopes(installations.data.installations.map((each) => each.permissions ?? {}));
  const result = await saveConnection({
    tenantId: input.tenantId,
    userId: input.userId,
    account: { id: String(account.data.id), login: account.data.login },
    grantedScopes,
    tokens,
    log,
  });
  log.info(
    {
      tenantId: input.tenantId,
      connectionId: result.connection.id,
      created: result.created,
      installations: installations.data.installations.length,
      grantedScopes,
    },
    "GitHub connection stored",
  );
  return { kind: "connected", ...result, returnPath: state.returnPath };
}

async function saveConnection(input: {
  tenantId: string;
  userId: string;
  account: { id: string; login: string };
  grantedScopes: string[];
  /** null in fake mode: the demo connection has no credential. */
  tokens: VaultedTokens | null;
  log: Logger;
}): Promise<{ connection: Connection; created: boolean }> {
  const fields = {
    // The column is named for Gmail; for GitHub it holds the login, which the dashboard shows.
    externalEmail: input.account.login,
    grantedScopes: input.grantedScopes,
    status: ConnectionStatus.ACTIVE,
    lastError: null,
    connectedAt: new Date(),
  };
  const existing = await prisma.connection.findUnique({
    where: {
      tenantId_userId_connectorId_externalAccountId: {
        tenantId: input.tenantId,
        userId: input.userId,
        connectorId: GITHUB_CONNECTOR_ID,
        externalAccountId: input.account.id,
      },
    },
  });

  // Best effort, after the connection is stored: the user granted access at GitHub whatever the
  // log says. The GitHub account itself is not recorded (connectionId identifies it).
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
    // Reconnecting the same account: replace the tokens first, so a failed write leaves the old
    // tokens and row as they were.
    if (input.tokens) await putCredential({ ...credentialRef(existing), secret: input.tokens });
    forgetGitHubAccessToken(existing.id);
    const connection = await prisma.connection.update({ where: { id: existing.id }, data: fields });
    await recordAdded(connection, true);
    return { connection, created: false };
  }

  const connection = await prisma.connection.create({
    data: {
      tenantId: input.tenantId,
      userId: input.userId,
      connectorId: GITHUB_CONNECTOR_ID,
      externalAccountId: input.account.id,
      ...fields,
    },
  });
  if (input.tokens) {
    try {
      await putCredential({ ...credentialRef(connection), secret: input.tokens });
    } catch (error) {
      // No connection without its credential.
      await prisma.connection.delete({ where: { id: connection.id } }).catch(() => undefined);
      throw error;
    }
  }
  await recordAdded(connection, false);
  return { connection, created: true };
}

// ---- Revoking ---------------------------------------------------------------------------------

/**
 * Deletes the app's grant for the user at GitHub (DELETE /applications/{client_id}/grant, which
 * also revokes every token of the grant). Best effort: false (and the status logged) on failure.
 */
async function revokeGrantAtGitHub(github: GitHubAppConfig, accessToken: string, log: Logger): Promise<boolean> {
  try {
    const basic = Buffer.from(`${github.clientId}:${github.clientSecret}`).toString("base64");
    const { status } = await httpJson(`${github.apiUrl}/applications/${encodeURIComponent(github.clientId)}/grant`, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
      },
      body: JSON.stringify({ access_token: accessToken }),
    });
    if (status === 204) return true;
    log.warn({ status }, "GitHub grant revocation was refused");
  } catch (error) {
    log.warn({ err: error instanceof Error ? error.message : String(error) }, "GitHub grant revocation failed");
  }
  return false;
}

/**
 * Disconnects: marks the Connection REVOKED, deletes the app's grant at GitHub (best effort, so a
 * GitHub outage cannot keep a credential in the vault), deletes the vaulted tokens and drops any
 * cached access token. The app stays installed on the repositories the user picked; uninstalling it
 * is the user's call on GitHub.
 */
export async function revokeGitHubConnection(
  connection: Pick<Connection, "id" | "tenantId" | "connectorId" | "userId">,
  log: Logger = defaultLogger,
  actor: { revokedByUserId: string | null } = { revokedByUserId: null },
): Promise<{ upstreamRevoked: boolean }> {
  const ref = credentialRef(connection);
  const child = log.child({ component: "github-oauth", connectionId: connection.id });

  const { count } = await prisma.connection.updateMany({
    where: { id: connection.id, tenantId: connection.tenantId, status: { not: ConnectionStatus.REVOKED } },
    data: { status: ConnectionStatus.REVOKED, lastError: null },
  });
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
  forgetGitHubAccessToken(connection.id);

  const github = providerConfig("github");
  if (github?.mode === "fake") {
    // The demo connection has nothing at GitHub and nothing in the vault.
    await deleteCredential(ref);
    return { upstreamRevoked: true };
  }

  let upstreamRevoked = false;
  try {
    const stored = vaultedTokensSchema.safeParse(await getCredential(ref));
    if (stored.success && github) {
      // The grant is deleted with a live access token; an expired one is refreshed first.
      let accessToken: string | undefined = stored.data.accessToken;
      if (!isFresh(stored.data)) {
        const refreshed = await refreshTokens(github, stored.data.refreshToken);
        accessToken = refreshed.kind === "ok" ? refreshed.tokens.accessToken : undefined;
      }
      if (accessToken) upstreamRevoked = await revokeGrantAtGitHub(github, accessToken, child);
    }
  } catch (error) {
    // An undecryptable credential is deleted below all the same.
    child.warn({ err: error instanceof Error ? error.name : "unknown" }, "Could not read the credential to revoke it");
  }

  await deleteCredential(ref);
  return { upstreamRevoked };
}

// ---- Access tokens ----------------------------------------------------------------------------

interface CachedAccessToken {
  tenantId: string;
  accessToken: string;
  expiresAt: number;
}

// Process memory only. Keyed by connection id; the tenant is checked on every hit.
const accessTokens = new Map<string, CachedAccessToken>();
const refreshes = new Map<string, Promise<GitHubAccessToken>>();

export interface GitHubAccessToken {
  accessToken: string;
  /** When the gateway stops using this token (before GitHub's own expiry). */
  expiresAt: Date;
}

/** Drops a connection's cached access token (after a reconnect or revoke). */
export function forgetGitHubAccessToken(connectionId: string): void {
  accessTokens.delete(connectionId);
}

/** Empties the access token cache (tests, and after the GitHub setup is saved or removed). */
export function clearGitHubAccessTokenCache(): void {
  accessTokens.clear();
}

const usableUntil = (tokens: VaultedTokens) =>
  new Date(tokens.accessTokenExpiresAt).getTime() - GITHUB_TOKEN_EXPIRY_MARGIN_MS;
const isFresh = (tokens: VaultedTokens) => usableUntil(tokens) > Date.now();

type RefreshResult =
  | { kind: "ok"; tokens: VaultedTokens }
  | { kind: "bad_refresh_token" }
  | { kind: "failed"; status: number; oauthError?: string };

async function refreshTokens(github: GitHubAppConfig, refreshToken: string): Promise<RefreshResult> {
  const issuedAt = Date.now();
  const { status, body } = await postToken(github, { grant_type: "refresh_token", refresh_token: refreshToken });
  const oauthError = oauthErrorOf(body);
  if (oauthError === "bad_refresh_token") return { kind: "bad_refresh_token" };
  const parsed = tokenResponseSchema.safeParse(body);
  const tokens = parsed.success ? vaultedTokensOf(parsed.data, issuedAt) : undefined;
  if (status !== 200 || !tokens) return { kind: "failed", status, oauthError };
  return { kind: "ok", tokens };
}

/**
 * A GitHub access token for an ACTIVE connection in this tenant: from the in-memory cache, from the
 * vault while it is unexpired, or by refreshing (and vaulting the new single-use refresh token).
 * Concurrent calls for one connection share a single refresh. Throws GitHubConnectionError; on
 * bad_refresh_token the Connection is marked ERROR.
 *
 * `rejectedAccessToken` is a token GitHub just answered 401 to. It is not handed out again from the
 * cache or the vault, so the caller gets a refreshed token (or a newer one another instance vaulted).
 */
export async function getGitHubAccessToken(
  ref: { tenantId: string; connectionId: string },
  options: { log?: Logger; rejectedAccessToken?: string } = {},
): Promise<GitHubAccessToken> {
  const rejected = options.rejectedAccessToken;
  const cached = accessTokens.get(ref.connectionId);
  if (cached && cached.tenantId === ref.tenantId && cached.expiresAt > Date.now() && cached.accessToken !== rejected) {
    return { accessToken: cached.accessToken, expiresAt: new Date(cached.expiresAt) };
  }

  // A load after a 401 does not join an ordinary one, which could still return the rejected token.
  const key = `${ref.tenantId}|${ref.connectionId}${rejected === undefined ? "" : "|after-401"}`;
  let pending = refreshes.get(key);
  if (!pending) {
    pending = loadAccessToken(ref, options.log ?? defaultLogger, rejected).finally(() => refreshes.delete(key));
    refreshes.set(key, pending);
  }
  return pending;
}

async function markConnectionError(connection: Connection, lastError: string): Promise<void> {
  forgetGitHubAccessToken(connection.id);
  await prisma.connection.updateMany({
    where: { id: connection.id, tenantId: connection.tenantId, status: ConnectionStatus.ACTIVE },
    data: { status: ConnectionStatus.ERROR, lastError },
  });
}

function cacheAndReturn(connection: Connection, tokens: VaultedTokens): GitHubAccessToken {
  const expiresAt = usableUntil(tokens);
  accessTokens.set(connection.id, { tenantId: connection.tenantId, accessToken: tokens.accessToken, expiresAt });
  return { accessToken: tokens.accessToken, expiresAt: new Date(expiresAt) };
}

async function loadAccessToken(
  ref: { tenantId: string; connectionId: string },
  baseLog: Logger,
  rejectedAccessToken?: string,
): Promise<GitHubAccessToken> {
  const github = providerConfig("github");
  if (!github) {
    throw new GitHubConnectionError(
      "not_configured",
      "GitHub is not set up on this gateway; an instance admin can set it up in Gateway setup.",
    );
  }
  if (github.mode === "fake") {
    throw new GitHubConnectionError("fake_mode", "CONNECTOR_MODE=fake connections have no GitHub token.");
  }
  const log = baseLog.child({ component: "github-oauth", connectionId: ref.connectionId });

  const connection = await prisma.connection.findFirst({
    where: { id: ref.connectionId, tenantId: ref.tenantId, connectorId: GITHUB_CONNECTOR_ID },
  });
  if (!connection) {
    throw new GitHubConnectionError("connection_not_found", "No such GitHub connection in this tenant.");
  }
  if (connection.status !== ConnectionStatus.ACTIVE) {
    throw new GitHubConnectionError("connection_inactive", `The connection is ${connection.status}; reconnect it.`);
  }

  const stored = vaultedTokensSchema.safeParse(await getCredential(credentialRef(connection)));
  if (!stored.success) {
    await markConnectionError(connection, "credential_missing");
    throw new GitHubConnectionError("credential_missing", "The connection has no stored GitHub token; reconnect it.");
  }
  if (isFresh(stored.data) && stored.data.accessToken !== rejectedAccessToken) {
    return cacheAndReturn(connection, stored.data);
  }

  const result = await refreshTokens(github, stored.data.refreshToken);
  if (result.kind === "ok") {
    // The old refresh token no longer works: the new pair must reach the vault before it is used.
    await putCredential({ ...credentialRef(connection), secret: result.tokens });
    log.debug({ expiresAt: result.tokens.accessTokenExpiresAt }, "GitHub access token refreshed");
    return cacheAndReturn(connection, result.tokens);
  }

  if (result.kind === "bad_refresh_token") {
    // Another gateway instance may have refreshed first (refresh tokens are single-use): if the
    // vault now holds a different, fresh pair, use it.
    const again = vaultedTokensSchema.safeParse(await getCredential(credentialRef(connection)));
    if (again.success && again.data.refreshToken !== stored.data.refreshToken && isFresh(again.data)) {
      return cacheAndReturn(connection, again.data);
    }
    // Revoked by the user, the app was suspended, or six months passed without a refresh.
    await markConnectionError(connection, "bad_refresh_token");
    log.warn("GitHub refresh token rejected; connection marked ERROR");
    throw new GitHubConnectionError("bad_refresh_token", "GitHub rejected the refresh token; the user must reconnect.");
  }

  log.warn({ status: result.status, oauthError: result.oauthError }, "GitHub token refresh failed");
  if (setupErrorOf(result.oauthError) === "invalid_client") {
    throw new GitHubConnectionError(
      "client_rejected",
      "GitHub refused this gateway's app credentials; an instance admin must fix GitHub in Gateway setup.",
    );
  }
  throw new GitHubConnectionError("token_refresh_failed", `GitHub's token endpoint answered ${result.status}.`);
}
