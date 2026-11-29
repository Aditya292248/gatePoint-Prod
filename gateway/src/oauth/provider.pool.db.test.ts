// The OAuth code and refresh-token exchanges on a pool of one database connection (audit #19).
// Each exchange runs in an interactive transaction that holds that connection, so every query on
// its path, the authorization checks included, must go through the transaction client: a query
// on the global client would wait for a second connection and fail after pool_timeout.
//
// Negative cases, on the same pool: a reused refresh token still revokes its whole family; two
// concurrent refreshes of one token leave one winner and a revoked family; a revoked grant is
// still refused, at the code exchange and at refresh.
import { randomBytes } from "crypto";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { OAuthClientRegistration, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";
import type { PrismaClientsStore } from "./clientsStore";
import { AUTH_CODE_TTL_SECONDS, generateAuthCode, generateTokenFamilyId, secondsFromNow, sha256Hex } from "./secrets";

const databaseUrl = useTestDatabase();

function withOneConnection(url: string): string {
  const constrained = new URL(url);
  constrained.searchParams.set("connection_limit", "1");
  // A query that needs a second connection gives up after 2s rather than the default 10s.
  constrained.searchParams.set("pool_timeout", "2");
  return constrained.href;
}

// src/prisma.ts reuses globalThis.prisma, so everything the provider imports runs on this pool.
const pool = databaseUrl ? new PrismaClient({ datasourceUrl: withOneConnection(databaseUrl) }) : undefined;
if (pool) globalThis.prisma = pool;

const { GatepointOAuthProvider } = await import("./provider");
const { createLogger } = await import("../lib/logger");

const BASE = "http://127.0.0.1:9";
const RESOURCE = new URL(`${BASE}/mcp`);
const REDIRECT = "https://client.example.test/oauth/callback";

describe.skipIf(!pool)("OAuth token exchanges on a one-connection pool", () => {
  const db = pool!;
  const provider = new GatepointOAuthProvider({
    urls: {
      issuer: new URL(`${BASE}/`),
      resource: RESOURCE,
      protectedResourceMetadata: new URL(`${BASE}/.well-known/oauth-protected-resource/mcp`),
      consentPage: new URL("http://web.example.test/connect/consent"),
    },
    // The exchanges never read the clients store: the SDK resolves the client before calling them.
    clientsStore: {} as PrismaClientsStore,
    log: createLogger({ level: "silent" }),
  });
  const clientId = `pool-client-${randomBytes(4).toString("hex")}`;
  const client = { client_id: clientId, redirect_uris: [REDIRECT] } as OAuthClientInformationFull;
  let t: SeededTenant;

  beforeAll(async () => {
    t = await seedTenant(db, "oauth-pool");
    await db.oAuthClient.create({
      data: {
        clientId,
        registration: OAuthClientRegistration.DYNAMIC,
        name: "Pool test client",
        redirectUris: [REDIRECT],
        tokenEndpointAuthMethod: "none",
        metadata: {},
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (t) await cleanupTenants(db, [t.tenantId]);
    await db.oAuthClient.deleteMany({ where: { clientId } });
    await db.$disconnect();
    delete globalThis.prisma;
  });

  /** A fresh OAuth grant of the admin for the seeded agent. */
  async function createGrant(): Promise<string> {
    const grant = await db.agentUserGrant.create({
      data: { tenantId: t.tenantId, userId: t.userIds.admin, agentId: t.agentId, oauthClientId: clientId },
    });
    return grant.id;
  }

  /** An unused authorization code for `grantId`, as the consent step stores it. */
  async function issueCode(grantId: string): Promise<{ code: string; familyId: string }> {
    const code = generateAuthCode();
    const familyId = generateTokenFamilyId();
    await db.oAuthAuthCode.create({
      data: {
        codeHash: sha256Hex(code),
        clientId,
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        agentId: t.agentId,
        grantId,
        // The SDK checks PKCE before calling the provider; these tests call it directly.
        codeChallenge: "x".repeat(43),
        redirectUri: REDIRECT,
        resource: RESOURCE.href,
        scopes: [],
        familyId,
        expiresAt: secondsFromNow(AUTH_CODE_TTL_SECONDS),
      },
    });
    return { code, familyId };
  }

  const exchangeCode = (code: string) =>
    provider.exchangeAuthorizationCode(client, code, undefined, REDIRECT, RESOURCE);
  const refresh = (refreshToken: string) => provider.exchangeRefreshToken(client, refreshToken, undefined, RESOURCE);

  async function liveTokensOf(familyId: string): Promise<number> {
    return db.oAuthToken.count({ where: { familyId, revokedAt: null } });
  }

  it("completes the authorization code exchange", async () => {
    const { code, familyId } = await issueCode(await createGrant());

    const tokens = await exchangeCode(code);

    expect(tokens.access_token).toMatch(/^gp_oat_/);
    expect(tokens.refresh_token).toMatch(/^gp_ort_/);
    expect(await liveTokensOf(familyId)).toBe(2);
    expect((await db.oAuthAuthCode.findUniqueOrThrow({ where: { codeHash: sha256Hex(code) } })).usedAt).not.toBeNull();
  });

  it("completes the refresh token exchange", async () => {
    const { code, familyId } = await issueCode(await createGrant());
    const first = await exchangeCode(code);

    const second = await refresh(first.refresh_token!);

    expect(second.refresh_token).toMatch(/^gp_ort_/);
    expect(second.refresh_token).not.toBe(first.refresh_token);
    const old = await db.oAuthToken.findUniqueOrThrow({ where: { tokenHash: sha256Hex(first.refresh_token!) } });
    expect(old.usedAt).not.toBeNull();
    expect(old.revokedAt).toBeNull();
    expect(await liveTokensOf(familyId)).toBe(4);
  });

  it("revokes the whole family when a rotated refresh token is presented again", async () => {
    const { code, familyId } = await issueCode(await createGrant());
    const first = await exchangeCode(code);
    const second = await refresh(first.refresh_token!);

    await expect(refresh(first.refresh_token!)).rejects.toThrow(/already used/);

    expect(await liveTokensOf(familyId)).toBe(0);
    // The token issued by the legitimate rotation is gone too.
    await expect(refresh(second.refresh_token!)).rejects.toThrow(/revoked/);
  });

  it("lets one of two concurrent refreshes of a token win and revokes the family", async () => {
    const { code, familyId } = await issueCode(await createGrant());
    const first = await exchangeCode(code);

    const results = await Promise.allSettled([refresh(first.refresh_token!), refresh(first.refresh_token!)]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const [rejected] = results.filter((result) => result.status === "rejected");
    expect(String(rejected?.reason)).toMatch(/already used/);
    expect(await liveTokensOf(familyId)).toBe(0);
  });

  it("refuses a code whose grant was revoked", async () => {
    const grantId = await createGrant();
    const { code, familyId } = await issueCode(grantId);
    await db.agentUserGrant.update({ where: { id: grantId }, data: { revokedAt: new Date() } });

    await expect(exchangeCode(code)).rejects.toThrow("The authorization was revoked.");

    expect(await db.oAuthToken.count({ where: { familyId } })).toBe(0);
  });

  it("refuses a refresh once the grant was revoked", async () => {
    const grantId = await createGrant();
    const { code, familyId } = await issueCode(grantId);
    const first = await exchangeCode(code);
    await db.agentUserGrant.update({ where: { id: grantId }, data: { revokedAt: new Date() } });

    await expect(refresh(first.refresh_token!)).rejects.toThrow("The authorization was revoked.");

    // The refused rotation rolled back: the refresh token is not marked used and nothing new was issued.
    const old = await db.oAuthToken.findUniqueOrThrow({ where: { tokenHash: sha256Hex(first.refresh_token!) } });
    expect(old.usedAt).toBeNull();
    expect(await db.oAuthToken.count({ where: { familyId } })).toBe(2);
  });
});
