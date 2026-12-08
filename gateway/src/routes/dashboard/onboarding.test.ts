// GET /v1/dashboard/onboarding against a real Postgres: the /mcp URL matches the protected-resource
// metadata, and the Gmail and client steps follow the caller's own rows only. Negative cases: a
// user with no connection or grant sees both steps open (another user's rows do not count), a
// grant no client has used yet does not count, a REVOKED connection and a revoked grant do not
// count, and a PAT or the root token gets 403.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";

const databaseUrl = useTestDatabase();

// The onboarding entry for Gmail: one per connector the gateway runs.
const gmailOf = (body: { connectors: { connector_id: string }[] }) =>
  body.connectors.find((connector) => connector.connector_id === "gmail");
process.env.PUBLIC_BASE_URL = "https://gatepoint.example.test";

describe.skipIf(!databaseUrl)("GET /v1/dashboard/onboarding (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    t = await seedTenant(prisma, "onboarding");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("returns the /mcp URL from the protected-resource metadata", async () => {
    const [onboarding, metadata] = await Promise.all([
      request(app).get("/v1/dashboard/onboarding").set(as(t.tokens.viewer)),
      request(app).get("/.well-known/oauth-protected-resource/mcp"),
    ]);

    expect(onboarding.status).toBe(200);
    expect(metadata.status).toBe(200);
    expect(onboarding.body.mcp_url).toBe("https://gatepoint.example.test/mcp");
    expect(onboarding.body.mcp_url).toBe(metadata.body.resource);
  });

  it("does not count a grant no client has used yet", async () => {
    // Like an OAuth consent whose code was never swapped for a token: the grant exists, unused.
    const response = await request(app).get("/v1/dashboard/onboarding").set(as(t.tokens.reviewer));

    expect(response.status).toBe(200);
    expect(gmailOf(response.body)).toMatchObject({ connected: true, email: t.connectionEmail });
    expect(response.body.client).toEqual({ connected: false });
  });

  it("marks Gmail and the client done for a user with an ACTIVE connection and a used grant", async () => {
    await prisma.agentUserGrant.update({ where: { id: t.grantId }, data: { lastUsedAt: new Date() } });

    const response = await request(app).get("/v1/dashboard/onboarding").set(as(t.tokens.reviewer));

    expect(response.status).toBe(200);
    expect(gmailOf(response.body)).toMatchObject({ connected: true, email: t.connectionEmail });
    // A header-token grant has no OAuth client: the agent's name stands in.
    expect(response.body.client).toEqual({ connected: true, name: t.agentName });
  });

  it("leaves both steps open for a user without their own connection or grant", async () => {
    // The seeded connection and grant belong to the REVIEWER, not the VIEWER.
    const response = await request(app).get("/v1/dashboard/onboarding").set(as(t.tokens.viewer));

    expect(response.status).toBe(200);
    expect(gmailOf(response.body)).toMatchObject({ connected: false, email: null });
    expect(response.body.client).toEqual({ connected: false });
    expect(JSON.stringify(response.body)).not.toContain(t.connectionEmail);
  });

  it("does not count a REVOKED connection or a revoked grant", async () => {
    await prisma.connection.update({ where: { id: t.connectionId }, data: { status: "REVOKED" } });
    await prisma.agentUserGrant.update({ where: { id: t.grantId }, data: { revokedAt: new Date() } });

    const response = await request(app).get("/v1/dashboard/onboarding").set(as(t.tokens.reviewer));

    expect(response.status).toBe(200);
    expect(gmailOf(response.body)).toMatchObject({ connected: false, email: null });
    expect(response.body.client).toEqual({ connected: false });
  });

  it.each([
    ["a personal access token", () => as(t.tokens.pat)],
    ["the root token", () => ({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId })],
  ])("refuses %s with 403", async (_label, headers) => {
    const response = await request(app).get("/v1/dashboard/onboarding").set(headers());

    expect(response.status).toBe(403);
  });
});
