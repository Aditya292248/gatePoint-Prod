// The OAuthServerProvider behind the SDK's /authorize, /token and /revoke handlers, backed by
// Postgres. The SDK parses and validates the protocol (client and redirect_uri checks, PKCE
// S256 only, grant types, error responses); this file decides and stores.
//
// - /authorize: the resource (RFC 8707) must be this gateway's /mcp URL. The request is stored
//   as an OAuthAuthorizationRequest and the browser goes to the web app's consent screen,
//   which approves or denies it through routes/oauth/consent.ts (consent.ts issues the code).
// - authorization_code: one use. The code's client, redirect_uri and resource must match; a
//   second exchange revokes every token issued from the first (the token family).
// - refresh_token: rotated on every use. Presenting one that was already rotated means it
//   leaked (or the client lost a response), so the whole family is revoked.
// - Access tokens last an hour and are bound to /mcp; refresh tokens last 30 days.
import type { Response } from "express";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { OAuthTokenKind, type OAuthToken, type Prisma } from "@prisma/client";

import type { Logger } from "../lib/logger";
import { prisma } from "../prisma";
import { workspaceIsOpen } from "../utils/workspaceAccess";
import { AUDIT_EVENTS, logAuditEventAsync } from "../services/auditLog";
import { currentAuditContext } from "./auditContext";
import type { PrismaClientsStore } from "./clientsStore";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTHORIZATION_REQUEST_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  generateAccessToken,
  generateAuthorizationRequestId,
  generateRefreshToken,
  isAccessTokenFormat,
  isRefreshTokenFormat,
  secondsFromNow,
  sha256Hex,
} from "./secrets";
import { isSameResource, type OAuthUrls } from "./urls";

// A PKCE S256 challenge is base64url(sha256(verifier)): exactly 43 characters.
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const MAX_STATE_LENGTH = 2048;

/** Who an authorization (code, token family) acts for. */
export interface OAuthSubject {
  clientId: string;
  tenantId: string;
  userId: string;
  agentId: string;
  grantId: string;
}

export type FamilyRevocationReason = "auth_code_reuse" | "refresh_token_reuse" | "revoked_by_client";

/**
 * True while the authorization behind a code or token still stands: its grant is not revoked,
 * its agent still exists in the tenant, its user is still a member of the tenant and the
 * workspace's access has not ended (an expired or retired demo).
 *
 * `db` is the client to read with, and has no default on purpose: inside a transaction it must be
 * the transaction's client, or the reads wait for a second pool connection while the transaction
 * holds one (with a small pool, until they time out). The reads take no locks, so a grant revoked
 * just after an exchange checked it can still get tokens issued; what keeps those tokens from
 * working is that every use re-checks this (mcp/auth.ts, verifyAccessToken).
 */
export async function authorizationIsActive(
  subject: Omit<OAuthSubject, "clientId">,
  db: Prisma.TransactionClient,
): Promise<boolean> {
  const [grant, agent, membership, open] = await Promise.all([
    db.agentUserGrant.findUnique({ where: { id: subject.grantId }, select: { revokedAt: true, tenantId: true } }),
    db.agent.findFirst({ where: { id: subject.agentId, tenantId: subject.tenantId }, select: { id: true } }),
    db.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId: subject.tenantId, userId: subject.userId } },
      select: { id: true },
    }),
    workspaceIsOpen(subject.tenantId, db),
  ]);
  return Boolean(grant && !grant.revokedAt && grant.tenantId === subject.tenantId && agent && membership && open);
}

// The key space of the token family locks, so they never share a lock with the one-key advisory
// locks used elsewhere (audit/chain.ts).
const TOKEN_FAMILY_LOCK_SPACE = 0x4f415446; // "OATF"

/**
 * Takes the token family's lock: a transaction-scoped advisory lock, released at commit or
 * rollback. Everything that issues tokens into a family (code exchange, refresh) or revokes it
 * takes it first, so a revocation never misses tokens a rotation is about to commit: under Read
 * Committed, its UPDATE would not see rows inserted by a transaction still in flight.
 */
async function lockTokenFamily(tx: Prisma.TransactionClient, familyId: string): Promise<void> {
  // hashtext() is int4; collisions between families only make them share a lock.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TOKEN_FAMILY_LOCK_SPACE}::int4, hashtext(${familyId}))`;
}

/** The stored access token for `token`, if it is a live access token for `resource`. */
export async function findLiveAccessToken(token: string, resource: URL): Promise<OAuthToken | null> {
  if (!isAccessTokenFormat(token)) return null;
  const row = await prisma.oAuthToken.findUnique({ where: { tokenHash: sha256Hex(token) } });
  if (!row || row.kind !== OAuthTokenKind.ACCESS || row.revokedAt || row.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  // The audience: a token issued for another resource (or another PUBLIC_BASE_URL) is refused.
  if (!isSameResource(row.resource, resource)) return null;
  return row;
}

export interface GatepointOAuthProviderOptions {
  urls: OAuthUrls;
  clientsStore: PrismaClientsStore;
  log: Logger;
}

export class GatepointOAuthProvider implements OAuthServerProvider {
  constructor(private readonly options: GatepointOAuthProviderOptions) {}

  get clientsStore(): PrismaClientsStore {
    return this.options.clientsStore;
  }

  private requireMcpResource(resource: URL | undefined, what: string): void {
    const expected = this.options.urls.resource.href;
    if (!resource) {
      throw new InvalidTargetError(`The resource parameter is required ${what}; use ${expected}.`);
    }
    if (!isSameResource(resource, this.options.urls.resource)) {
      throw new InvalidTargetError(`This authorization server only issues tokens for ${expected}.`);
    }
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.requireMcpResource(params.resource, "in the authorization request");
    if (!S256_CHALLENGE.test(params.codeChallenge)) {
      throw new InvalidRequestError("code_challenge must be a base64url-encoded SHA-256 digest (S256).");
    }
    if (params.state !== undefined && params.state.length > MAX_STATE_LENGTH) {
      throw new InvalidRequestError("state is too long.");
    }

    this.sweepExpired();

    const id = generateAuthorizationRequestId();
    await prisma.oAuthAuthorizationRequest.create({
      data: {
        id,
        clientId: client.client_id,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state ?? null,
        scopes: params.scopes ?? [],
        resource: this.options.urls.resource.href,
        expiresAt: secondsFromNow(AUTHORIZATION_REQUEST_TTL_SECONDS),
      },
    });

    const consent = new URL(this.options.urls.consentPage);
    consent.searchParams.set("request", id);
    res.redirect(302, consent.href);
  }

  /** Deletes expired pending requests, codes and tokens. Best effort, off the request path. */
  private sweepExpired(): void {
    const now = new Date();
    void Promise.all([
      prisma.oAuthAuthorizationRequest.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.oAuthAuthCode.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.oAuthToken.deleteMany({ where: { expiresAt: { lt: now } } }),
    ]).catch((error: unknown) =>
      this.options.log.warn({ err: error instanceof Error ? error.name : "unknown" }, "OAuth sweep failed"),
    );
  }

  private async findCode(client: OAuthClientInformationFull, code: string) {
    const row = await prisma.oAuthAuthCode.findUnique({ where: { codeHash: sha256Hex(code) } });
    if (!row || row.clientId !== client.client_id) {
      throw new InvalidGrantError("The authorization code is invalid.");
    }
    if (row.usedAt) {
      await this.revokeFamily(row.familyId, "auth_code_reuse", row);
      throw new InvalidGrantError("The authorization code was already used.");
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      throw new InvalidGrantError("The authorization code has expired.");
    }
    return row;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return (await this.findCode(client, authorizationCode)).codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    // The SDK has already checked the code_verifier against challengeForAuthorizationCode.
    const row = await this.findCode(client, authorizationCode);
    if (redirectUri !== undefined && redirectUri !== row.redirectUri) {
      throw new InvalidGrantError("redirect_uri does not match the authorization request.");
    }
    this.requireMcpResource(resource, "in the token request");
    if (!isSameResource(resource, new URL(row.resource))) {
      throw new InvalidTargetError("resource does not match the authorization request.");
    }

    return prisma
      .$transaction(async (tx) => {
        await lockTokenFamily(tx, row.familyId);
        const consumed = await tx.oAuthAuthCode.updateMany({
          where: { codeHash: row.codeHash, usedAt: null },
          data: { usedAt: new Date() },
        });
        if (consumed.count === 0) {
          // Exchanged concurrently: treat it like any other reuse (after this transaction).
          throw new CodeRaceError(row);
        }
        if (!(await authorizationIsActive(row, tx))) {
          throw new InvalidGrantError("The authorization was revoked.");
        }
        return this.issueTokens(tx, row, row.familyId, row.scopes);
      })
      .catch(async (error: unknown) => {
        if (error instanceof CodeRaceError) {
          await this.revokeFamily(row.familyId, "auth_code_reuse", row);
          throw new InvalidGrantError("The authorization code was already used.");
        }
        throw error;
      });
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const row = isRefreshTokenFormat(refreshToken)
      ? await prisma.oAuthToken.findUnique({ where: { tokenHash: sha256Hex(refreshToken) } })
      : null;
    if (!row || row.kind !== OAuthTokenKind.REFRESH || row.clientId !== client.client_id) {
      throw new InvalidGrantError("The refresh token is invalid.");
    }
    if (row.revokedAt) {
      throw new InvalidGrantError("The refresh token was revoked.");
    }
    if (row.usedAt) {
      await this.revokeFamily(row.familyId, "refresh_token_reuse", row);
      throw new InvalidGrantError("The refresh token was already used; this authorization is now revoked.");
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      throw new InvalidGrantError("The refresh token has expired.");
    }
    // Clients should send resource on refresh too; when they do, it must be the same audience.
    if (resource !== undefined && !isSameResource(resource, new URL(row.resource))) {
      throw new InvalidTargetError("resource does not match the original authorization.");
    }
    const requestedScopes = scopes?.filter(Boolean) ?? [];
    if (requestedScopes.some((scope) => !row.scopes.includes(scope))) {
      throw new InvalidScopeError("A refresh can only narrow the original scopes.");
    }

    return prisma
      .$transaction(async (tx) => {
        await lockTokenFamily(tx, row.familyId);
        const rotated = await tx.oAuthToken.updateMany({
          where: { id: row.id, usedAt: null, revokedAt: null },
          data: { usedAt: new Date() },
        });
        if (rotated.count === 0) {
          // Revoked since it was read (the client logged out, or the family was revoked): the
          // family is already revoked, and this is not a reuse.
          const current = await tx.oAuthToken.findUnique({ where: { id: row.id }, select: { revokedAt: true } });
          if (!current || current.revokedAt) throw new InvalidGrantError("The refresh token was revoked.");
          // Rotated concurrently: treat it like any other reuse (after this transaction).
          throw new RefreshRaceError(row);
        }
        if (!(await authorizationIsActive(row, tx))) {
          throw new InvalidGrantError("The authorization was revoked.");
        }
        return this.issueTokens(tx, row, row.familyId, requestedScopes.length > 0 ? requestedScopes : row.scopes);
      })
      .catch(async (error: unknown) => {
        if (error instanceof RefreshRaceError) {
          await this.revokeFamily(row.familyId, "refresh_token_reuse", row);
          throw new InvalidGrantError("The refresh token was already used; this authorization is now revoked.");
        }
        throw error;
      });
  }

  private async issueTokens(
    tx: Prisma.TransactionClient,
    subject: OAuthSubject & { resource: string },
    familyId: string,
    scopes: string[],
  ): Promise<OAuthTokens> {
    const accessToken = generateAccessToken();
    const refreshToken = generateRefreshToken();
    const base = {
      familyId,
      clientId: subject.clientId,
      tenantId: subject.tenantId,
      userId: subject.userId,
      agentId: subject.agentId,
      grantId: subject.grantId,
      resource: subject.resource,
      scopes,
    };
    await tx.oAuthToken.createMany({
      data: [
        {
          ...base,
          kind: OAuthTokenKind.ACCESS,
          tokenHash: sha256Hex(accessToken),
          expiresAt: secondsFromNow(ACCESS_TOKEN_TTL_SECONDS),
        },
        {
          ...base,
          kind: OAuthTokenKind.REFRESH,
          tokenHash: sha256Hex(refreshToken),
          expiresAt: secondsFromNow(REFRESH_TOKEN_TTL_SECONDS),
        },
      ],
    });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      ...(scopes.length > 0 ? { scope: scopes.join(" ") } : {}),
    };
  }

  /**
   * Revokes every token (and any unused code) of a family, and records why. Holds the family's
   * lock, so an exchange issuing into the family finishes first and its tokens are revoked too.
   */
  async revokeFamily(familyId: string, reason: FamilyRevocationReason, subject: OAuthSubject): Promise<void> {
    const now = new Date();
    const tokens = await prisma.$transaction(async (tx) => {
      await lockTokenFamily(tx, familyId);
      const revoked = await tx.oAuthToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.oAuthAuthCode.updateMany({ where: { familyId, usedAt: null }, data: { usedAt: now } });
      return revoked;
    });
    if (reason !== "revoked_by_client") {
      this.options.log.warn(
        { clientId: subject.clientId, tenantId: subject.tenantId, familyId, reason, revokedCount: tokens.count },
        "OAuth credential reuse detected; token family revoked",
      );
    }
    logAuditEventAsync(
      AUDIT_EVENTS.OAUTH_TOKEN_FAMILY_REVOKED,
      {
        tenantId: subject.tenantId,
        userId: subject.userId,
        agentId: subject.agentId,
        success: true,
        metadata: {
          clientId: subject.clientId,
          grantId: subject.grantId,
          familyId,
          reason,
          revokedCount: tokens.count,
        },
      },
      currentAuditContext(),
    );
  }

  /** For the SDK's requireBearerAuth; /mcp uses findLiveAccessToken through mcp/auth.ts instead. */
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const row = await findLiveAccessToken(token, this.options.urls.resource);
    if (!row || !(await authorizationIsActive(row, prisma))) {
      throw new InvalidTokenError("The access token is invalid, expired or revoked.");
    }
    return {
      token,
      clientId: row.clientId,
      scopes: row.scopes,
      expiresAt: Math.floor(row.expiresAt.getTime() / 1000),
      resource: new URL(row.resource),
      extra: { tenantId: row.tenantId, userId: row.userId, agentId: row.agentId },
    };
  }

  /**
   * RFC 7009. Revoking a refresh token ends the whole authorization (its family); revoking an
   * access token ends just that token. Unknown tokens and other clients' tokens are ignored.
   */
  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    if (!isAccessTokenFormat(request.token) && !isRefreshTokenFormat(request.token)) return;
    const row = await prisma.oAuthToken.findUnique({ where: { tokenHash: sha256Hex(request.token) } });
    if (!row || row.clientId !== client.client_id || row.revokedAt) return;
    if (row.kind === OAuthTokenKind.REFRESH) {
      await this.revokeFamily(row.familyId, "revoked_by_client", row);
    } else {
      await prisma.oAuthToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    }
  }
}

class CodeRaceError extends Error {
  constructor(readonly subject: OAuthSubject) {
    super("authorization code exchanged concurrently");
  }
}

class RefreshRaceError extends Error {
  constructor(readonly subject: OAuthSubject) {
    super("refresh token rotated concurrently");
  }
}
