// A connection keyed the old way, by connector ("gmail"), after migration
// 20261205120000_connection_provider_key keyed connections by provider ("google"). An older gateway
// writing during a rollout can leave one. It must still be listed under Gmail, serve Gmail's tool
// calls, be healed (not duplicated) when the same Google account reconnects, and be disconnectable
// with its vault token deleted.
import { randomBytes } from "crypto";
import type { Express } from "express";
import { GMAIL_SCOPES } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant, connectStateCookieHeader } from "../test/db";
import { FakeGoogle } from "../test/fakeGoogle";

const CLIENT_ID = "legacy-client.apps.googleusercontent.com";
const CLIENT_SECRET = "legacy-client-secret";
const REDIRECT_URI = "http://localhost:3000/v1/connections/google/callback";

const fake = new FakeGoogle(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
await fake.listen();

process.env.CONNECTOR_MODE = "fake";
process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
process.env.GOOGLE_REDIRECT_URI = REDIRECT_URI;
process.env.GOOGLE_AUTH_URL = `${fake.baseUrl}/auth`;
process.env.GOOGLE_TOKEN_URL = `${fake.baseUrl}/token`;
process.env.GOOGLE_REVOKE_URL = `${fake.baseUrl}/revoke`;
process.env.WEB_APP_URL = "http://web.test";
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

const { createLogger } = await import("../lib/logger");
const { createApp } = await import("../app");
const { executeAction } = await import("../pipeline/executeAction");
const { putCredential } = await import("../vault");

const log = createLogger({ level: "silent" });

describe.skipIf(!databaseUrl)("a legacy gmail-keyed connection (real database, fake Google)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;

  const as = (token = t.tokens.admin) => ({ "X-Root-Admin-Token": token });

  /** A gmail-keyed ACTIVE connection with a vaulted refresh token, as an older gateway wrote it. */
  async function legacyRow(userId: string, sub: string) {
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId,
        connectorId: "gmail",
        externalAccountId: sub,
        externalEmail: `${sub}@acme.example.test`,
        grantedScopes: [GMAIL_SCOPES.readonly],
      },
    });
    await putCredential({
      tenantId: t.tenantId,
      ownerType: "connection",
      ownerId: connection.id,
      secret: { refreshToken: `legacy-refresh-${sub}`, scope: GMAIL_SCOPES.readonly },
    });
    return connection;
  }

  const vaultRows = (connectionId: string) =>
    prisma.vaultedCredential.count({ where: { ownerType: "connection", ownerId: connectionId } });

  beforeAll(async () => {
    app = createApp({ logger: log });
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "legacy-key");
    // Only the legacy rows created below: the seeded Google connection goes.
    await prisma.connection.deleteMany({ where: { tenantId: t.tenantId } });
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    await fake.close();
  });

  it("is listed under Gmail and serves Gmail's tool calls", async () => {
    const row = await legacyRow(t.userIds.reviewer, "legacy-sub-1");

    const listed = await request(app).get("/v1/dashboard/connections").set(as());
    expect(listed.body.connections.find((c: { id: string }) => c.id === row.id)).toMatchObject({
      provider: "google",
      connector_ids: ["gmail"],
    });

    const outcome = await executeAction(
      {
        tenantId: t.tenantId,
        agentId: t.agentId,
        userId: t.userIds.reviewer,
        actionId: "gmail.search_messages",
        args: {},
      },
      { log },
    );
    expect(outcome).toMatchObject({ status: "succeeded" });
    expect(
      await prisma.toolCall.findFirstOrThrow({ where: { tenantId: t.tenantId }, orderBy: { createdAt: "desc" } }),
    ).toMatchObject({
      connectionId: row.id,
    });
  });

  it("can be disconnected, and its vault token is deleted", async () => {
    const row = await legacyRow(t.userIds.viewer, "legacy-sub-2");
    expect(await vaultRows(row.id)).toBe(1);

    const response = await request(app).delete(`/v1/dashboard/connections/${row.id}`).set(as());
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({ revoked: true, status: "REVOKED", upstream_revoked: true });

    expect(await prisma.connection.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "REVOKED" });
    expect(await vaultRows(row.id)).toBe(0);
    expect(fake.revoked).toContain("legacy-refresh-legacy-sub-2");
  });

  it("is healed, not duplicated, when the same Google account reconnects", async () => {
    const sub = "legacy-sub-3";
    const row = await legacyRow(t.userIds.admin, sub);

    const started = await request(app).get("/v1/connections/google/start").query({ connector: "gmail" }).set(as());
    const authUrl = new URL(started.headers.location);
    const code = fake.issueCode({
      codeChallenge: authUrl.searchParams.get("code_challenge")!,
      sub,
      email: `${sub}@acme.example.test`,
      scope: `openid ${GMAIL_SCOPES.readonly} ${GMAIL_SCOPES.compose}`,
    });
    const callback = await request(app)
      .get("/v1/connections/google/callback")
      .query({ code, state: authUrl.searchParams.get("state")! })
      .set(as())
      // The browser that ran /start holds the state cookie.
      .set("Cookie", connectStateCookieHeader(authUrl.searchParams.get("state")!));
    expect(callback.headers.location).toBe("http://web.test/connections?connected=gmail");

    const rows = await prisma.connection.findMany({ where: { tenantId: t.tenantId, userId: t.userIds.admin } });
    expect(rows.map((r) => [r.id, r.connectorId])).toEqual([[row.id, "google"]]);
    expect(rows[0].grantedScopes).toEqual([GMAIL_SCOPES.compose, GMAIL_SCOPES.readonly, "openid"].sort());
  });
});
