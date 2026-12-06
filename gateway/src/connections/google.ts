/**
 * Google as a connect provider ("Connect Gmail", "Connect Google Calendar"): a definition on the
 * generic OAuth 2.0 helper (oauth2.ts). One Google connection per Google account serves every
 * connector whose manifest connects through "google"; connecting another of them asks Google for
 * its scopes with include_granted_scopes, so the account's grant grows (incremental consent) and
 * the callback stores the union Google reports.
 *
 * Google specifics: PKCE, offline access with a fresh refresh token on every connect (prompt=consent),
 * and the account read from the id_token. Access tokens are cached in this process's memory only and
 * never written to the database or logs; agents never see any of these tokens.
 */
import { z } from "zod";

import type { Logger } from "../lib/logger";
import { providerConfig } from "../providers/credentials";
import {
  createOAuth2Provider,
  OAuth2AuthorizationError,
  OAuth2ConnectionError,
  type AccessToken,
  type CompletedAuthorization,
  type OAuth2AuthorizationErrorCode,
  type OAuth2CallbackQuery,
  type OAuth2ConnectionErrorCode,
} from "./oauth2";

export { ACCESS_TOKEN_EXPIRY_MARGIN_MS, ACCESS_TOKEN_MAX_CACHE_MS, OAUTH_STATE_TTL_MS } from "./oauth2";

/** Connection.connectorId of a Google connection: the provider, shared by its connectors. */
export const GOOGLE_PROVIDER_ID = "google";

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
// Tolerated clock difference when checking the id_token's exp.
const CLOCK_SKEW_MS = 60_000;

const idTokenClaimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  azp: z.string().optional(),
  exp: z.number(),
  sub: z.string().min(1).max(255),
  email: z.string().email().max(320),
  email_verified: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
});

/**
 * Reads the Google account from the id_token. The token came straight from Google's token endpoint
 * over TLS in this request, so (OpenID Connect Core 3.1.3.7) TLS authenticates the issuer and the
 * signature is not checked; iss, aud/azp, exp and email_verified are.
 */
function readIdToken(idToken: unknown, clientId: string): { sub: string; email: string } {
  const payload = typeof idToken === "string" ? idToken.split(".")[1] : undefined;
  let claims: unknown;
  try {
    claims = payload ? JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) : undefined;
  } catch {
    claims = undefined;
  }

  const parsed = idTokenClaimsSchema.safeParse(claims);
  if (!parsed.success) {
    throw new OAuth2AuthorizationError("invalid_id_token", "Google's id_token is missing or malformed.");
  }
  const { iss, aud, azp, exp, sub, email, email_verified } = parsed.data;
  const audiences = Array.isArray(aud) ? aud : [aud];

  if (!GOOGLE_ISSUERS.has(iss)) {
    throw new OAuth2AuthorizationError("invalid_id_token", "The id_token was not issued by Google.");
  }
  if (!audiences.includes(clientId) || (audiences.length > 1 && azp !== clientId)) {
    throw new OAuth2AuthorizationError("invalid_id_token", "The id_token was issued to a different client.");
  }
  if (exp * 1000 + CLOCK_SKEW_MS <= Date.now()) {
    throw new OAuth2AuthorizationError("invalid_id_token", "The id_token has expired.");
  }
  if (email_verified !== true && email_verified !== "true") {
    throw new OAuth2AuthorizationError("invalid_id_token", "The Google account's email address is not verified.");
  }
  return { sub, email: email.toLowerCase() };
}

export const googleProvider = createOAuth2Provider({
  id: GOOGLE_PROVIDER_ID,
  name: "Google",
  // Env or dashboard (providers/credentials.ts), read on every request: a save applies at once.
  client: () => providerConfig("google"),
  notConfigured: "set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET",
  // `openid email` tells which Google account this is.
  identityScopes: ["openid", "email"],
  pkce: true,
  clientAuth: "body",
  authorizeParams: {
    // A refresh token, and a fresh one on every connect (Google only returns one with consent).
    access_type: "offline",
    prompt: "consent",
    // Keeps the account's earlier grants: connecting Calendar after Gmail adds to one grant.
    include_granted_scopes: "true",
  },
  identifyAccount: (tokens, client) => {
    const account = readIdToken(tokens.body.id_token, client.clientId);
    return { externalAccountId: account.sub, externalEmail: account.email };
  },
  refreshToken: "required",
});

/** The scopes "Connect" asks Google for: `openid email` plus every scope of the connectors it serves. */
export const googleOAuthScopes = (connectorId?: string): Promise<string[]> => googleProvider.scopesFor(connectorId);

export type GoogleAuthorizationErrorCode = OAuth2AuthorizationErrorCode;
export const GoogleAuthorizationError = OAuth2AuthorizationError;
export type GoogleAuthorizationError = OAuth2AuthorizationError;
export type GoogleConnectionErrorCode = OAuth2ConnectionErrorCode;
export const GoogleConnectionError = OAuth2ConnectionError;
export type GoogleConnectionError = OAuth2ConnectionError;
export type GoogleCallbackQuery = OAuth2CallbackQuery;
export type GoogleAccessToken = AccessToken;
export type { CompletedAuthorization };

export const startGoogleAuthorization = (input: {
  tenantId: string;
  userId: string;
  returnPath?: string;
  connectorId?: string;
}): Promise<string> => googleProvider.start(input);

export const completeGoogleAuthorization = (input: {
  tenantId: string;
  userId: string;
  query: OAuth2CallbackQuery;
  log?: Logger;
}): Promise<CompletedAuthorization> => googleProvider.complete(input);

export const getGoogleAccessToken = (
  ref: { tenantId: string; connectionId: string },
  options: { log?: Logger; forceRefresh?: boolean } = {},
): Promise<AccessToken> => googleProvider.getAccessToken(ref, options);

/** Drops a connection's cached access token (after a reconnect or revoke). */
export const forgetGoogleAccessToken = (connectionId: string): void => googleProvider.forgetAccessToken(connectionId);

/** Empties the access token cache (tests). */
export const clearGoogleAccessTokenCache = (): void => googleProvider.clearAccessTokenCache();

/** Disconnects a Google connection (see OAuth2Provider.revoke). */
export const revokeConnection: typeof googleProvider.revoke = (connection, log, actor) =>
  googleProvider.revoke(connection, log, actor);
