// A GatepointOAuthProvider over a seeded tenant, with an OAuth client, grants and authorization
// codes written straight to the database, for tests that call the provider's exchanges directly
// rather than through the SDK's /token handler (oauth/provider.*.db.test.ts).
//
// Import it after src/prisma.ts is set up the way the test wants (see useTestDatabase): the
// provider is loaded with a dynamic import() when the fixture is created.
import { randomBytes } from "crypto";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { MembershipRole, OAuthClientRegistration, type PrismaClient } from "@prisma/client";

import type { Logger } from "../lib/logger";
import type { PrismaClientsStore } from "../oauth/clientsStore";
import {
  AUTH_CODE_TTL_SECONDS,
  generateAuthCode,
  generateTokenFamilyId,
  secondsFromNow,
  sha256Hex,
} from "../oauth/secrets";
import { cleanupTenants, seedTenant } from "./db";

const BASE = "http://127.0.0.1:9";
export const OAUTH_TEST_RESOURCE = new URL(`${BASE}/mcp`);
const REDIRECT = "https://client.example.test/oauth/callback";

export interface OAuthTestGrant {
  id: string;
  userId: string;
}

export async function createOAuthProviderFixture(db: PrismaClient, label: string, log: Logger) {
  const { GatepointOAuthProvider } = await import("../oauth/provider");
  const provider = new GatepointOAuthProvider({
    urls: {
      issuer: new URL(`${BASE}/`),
      resource: OAUTH_TEST_RESOURCE,
      protectedResourceMetadata: new URL(`${BASE}/.well-known/oauth-protected-resource/mcp`),
      consentPage: new URL("http://web.example.test/connect/consent"),
    },
    // The exchanges never read the clients store: the SDK resolves the client before calling them.
    clientsStore: {} as PrismaClientsStore,
    log,
  });

  const tenant = await seedTenant(db, label);
  const clientId = `${label}-client-${randomBytes(4).toString("hex")}`;
  const client = { client_id: clientId, redirect_uris: [REDIRECT] } as OAuthClientInformationFull;
  await db.oAuthClient.create({
    data: {
      clientId,
      registration: OAuthClientRegistration.DYNAMIC,
      name: `${label} client`,
      redirectUris: [REDIRECT],
      tokenEndpointAuthMethod: "none",
      metadata: {},
    },
  });

  /** A fresh OAuth grant for the seeded agent: of the tenant's admin, or of `userId`. */
  async function createGrant(userId = tenant.userIds.admin): Promise<OAuthTestGrant> {
    const membership = await db.tenantMembership.findUniqueOrThrow({
      where: { tenantId_userId: { tenantId: tenant.tenantId, userId } },
    });
    const grant = await db.agentUserGrant.create({
      data: {
        tenantId: tenant.tenantId,
        userId,
        membershipId: membership.id,
        agentId: tenant.agentId,
        oauthClientId: clientId,
      },
    });
    return { id: grant.id, userId };
  }

  const memberUserIds: string[] = [];

  /** A new member of the tenant (to remove later) and an OAuth grant of theirs. */
  async function createMemberGrant(): Promise<OAuthTestGrant> {
    const user = await db.portalUser.create({
      data: { email: `member-${randomBytes(4).toString("hex")}@example.test`, passwordHash: "not-a-real-hash" },
    });
    memberUserIds.push(user.id);
    await db.tenantMembership.create({
      data: { tenantId: tenant.tenantId, userId: user.id, role: MembershipRole.VIEWER },
    });
    return createGrant(user.id);
  }

  /** An unused authorization code for `grant`, as the consent step stores it. */
  async function issueCode(grant: OAuthTestGrant): Promise<{ code: string; familyId: string }> {
    const code = generateAuthCode();
    const familyId = generateTokenFamilyId();
    await db.oAuthAuthCode.create({
      data: {
        codeHash: sha256Hex(code),
        clientId,
        tenantId: tenant.tenantId,
        userId: grant.userId,
        agentId: tenant.agentId,
        grantId: grant.id,
        // The SDK checks PKCE before calling the provider; these tests call it directly.
        codeChallenge: "x".repeat(43),
        redirectUri: REDIRECT,
        resource: OAUTH_TEST_RESOURCE.href,
        scopes: [],
        familyId,
        expiresAt: secondsFromNow(AUTH_CODE_TTL_SECONDS),
      },
    });
    return { code, familyId };
  }

  return {
    provider,
    client,
    tenant,
    createGrant,
    createMemberGrant,
    issueCode,
    exchangeCode: (code: string) =>
      provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT, OAUTH_TEST_RESOURCE),
    refresh: (refreshToken: string) =>
      provider.exchangeRefreshToken(client, refreshToken, undefined, OAUTH_TEST_RESOURCE),
    revoke: (token: string) => provider.revokeToken(client, { token }),
    liveTokensOf: (familyId: string) => db.oAuthToken.count({ where: { familyId, revokedAt: null } }),
    /** Deletes the tenant (and with it every grant, code and token) and the client. */
    async cleanup() {
      await cleanupTenants(db, [tenant.tenantId]);
      // Members a test removed are no longer found through the tenant's memberships.
      await db.portalUser.deleteMany({ where: { id: { in: memberUserIds } } });
      await db.oAuthClient.deleteMany({ where: { clientId } });
    },
  };
}

export type OAuthProviderFixture = Awaited<ReturnType<typeof createOAuthProviderFixture>>;
