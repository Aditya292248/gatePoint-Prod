// The OAuth code and refresh-token exchanges on a pool of one database connection (audit #19).
// Each exchange runs in an interactive transaction that holds that connection, so every query on
// its path, the authorization checks included, must go through the transaction client: a query
// on the global client would wait for a second connection and fail after pool_timeout.
//
// Negative cases, on the same pool: a reused refresh token still revokes its whole family; a
// revoked grant, a closed workspace and a removed member are still refused at the code exchange
// (and a revoked grant at refresh). Real concurrency, which one connection cannot show, is in
// provider.race.db.test.ts.
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { useTestDatabase } from "../test/db";
import { sha256Hex } from "./secrets";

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

const { prisma: gatewayPrisma } = await import("../prisma");
const { createLogger } = await import("../lib/logger");
const { createOAuthProviderFixture } = await import("../test/oauthProvider");
type Fixture = Awaited<ReturnType<typeof createOAuthProviderFixture>>;

describe.skipIf(!pool)("OAuth token exchanges on a one-connection pool", () => {
  const db = pool!;
  let f: Fixture;

  beforeAll(async () => {
    f = await createOAuthProviderFixture(db, "oauth-pool", createLogger({ level: "silent" }));
  }, 60_000);

  afterAll(async () => {
    await f?.cleanup();
    await db.$disconnect();
    delete globalThis.prisma;
  });

  it("runs the gateway on the one-connection client", () => {
    // Otherwise every test below would pass on the default pool whatever the provider does.
    expect(gatewayPrisma).toBe(pool);
  });

  it("completes the authorization code exchange", async () => {
    const { code, familyId } = await f.issueCode(await f.createGrant());

    const tokens = await f.exchangeCode(code);

    expect(tokens.access_token).toMatch(/^gp_oat_/);
    expect(tokens.refresh_token).toMatch(/^gp_ort_/);
    expect(await f.liveTokensOf(familyId)).toBe(2);
    expect((await db.oAuthAuthCode.findUniqueOrThrow({ where: { codeHash: sha256Hex(code) } })).usedAt).not.toBeNull();
  });

  it("completes the refresh token exchange", async () => {
    const { code, familyId } = await f.issueCode(await f.createGrant());
    const first = await f.exchangeCode(code);

    const second = await f.refresh(first.refresh_token!);

    expect(second.refresh_token).toMatch(/^gp_ort_/);
    expect(second.refresh_token).not.toBe(first.refresh_token);
    const old = await db.oAuthToken.findUniqueOrThrow({ where: { tokenHash: sha256Hex(first.refresh_token!) } });
    expect(old.usedAt).not.toBeNull();
    expect(old.revokedAt).toBeNull();
    expect(await f.liveTokensOf(familyId)).toBe(4);
  });

  it("revokes the whole family when a rotated refresh token is presented again", async () => {
    const { code, familyId } = await f.issueCode(await f.createGrant());
    const first = await f.exchangeCode(code);
    const second = await f.refresh(first.refresh_token!);

    await expect(f.refresh(first.refresh_token!)).rejects.toThrow(/already used/);

    expect(await f.liveTokensOf(familyId)).toBe(0);
    // The token issued by the legitimate rotation is gone too.
    await expect(f.refresh(second.refresh_token!)).rejects.toThrow(/revoked/);
  });

  it("refuses a code whose grant was revoked", async () => {
    const grant = await f.createGrant();
    const { code, familyId } = await f.issueCode(grant);
    await db.agentUserGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date() } });

    await expect(f.exchangeCode(code)).rejects.toThrow("The authorization was revoked.");

    expect(await db.oAuthToken.count({ where: { familyId } })).toBe(0);
  });

  it("refuses a refresh once the grant was revoked", async () => {
    const grant = await f.createGrant();
    const { code, familyId } = await f.issueCode(grant);
    const first = await f.exchangeCode(code);
    await db.agentUserGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date() } });

    await expect(f.refresh(first.refresh_token!)).rejects.toThrow("The authorization was revoked.");

    // The refused rotation rolled back: the refresh token is not marked used and nothing new was issued.
    const old = await db.oAuthToken.findUniqueOrThrow({ where: { tokenHash: sha256Hex(first.refresh_token!) } });
    expect(old.usedAt).toBeNull();
    expect(await db.oAuthToken.count({ where: { familyId } })).toBe(2);
  });

  it("refuses a code once the workspace's access has ended", async () => {
    const { code, familyId } = await f.issueCode(await f.createGrant());
    await db.tenant.update({ where: { id: f.tenant.tenantId }, data: { accessEndsAt: new Date(Date.now() - 1000) } });
    try {
      await expect(f.exchangeCode(code)).rejects.toThrow("The authorization was revoked.");
    } finally {
      await db.tenant.update({ where: { id: f.tenant.tenantId }, data: { accessEndsAt: null } });
    }

    expect(await db.oAuthToken.count({ where: { familyId } })).toBe(0);
  });

  // A deleted agent or a removed member cannot reach the "revoked" check: deleting either deletes
  // the grants (a grant belongs to its membership), and with them their codes and tokens, so the
  // exchange finds no code at all.
  it("refuses a code once its user is no longer a member of the workspace", async () => {
    const grant = await f.createMemberGrant();
    const { code, familyId } = await f.issueCode(grant);
    await db.tenantMembership.delete({
      where: { tenantId_userId: { tenantId: f.tenant.tenantId, userId: grant.userId } },
    });

    await expect(f.exchangeCode(code)).rejects.toThrow("The authorization code is invalid.");

    expect(await db.agentUserGrant.count({ where: { id: grant.id } })).toBe(0);
    expect(await db.oAuthToken.count({ where: { familyId } })).toBe(0);
  });
});
