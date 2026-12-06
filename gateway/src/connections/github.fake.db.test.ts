// "Connect GitHub" in CONNECTOR_MODE=fake: no GitHub App, no vault key and no network. /start goes
// straight back to the gateway's callback, which stores a demo connection with no credential, like
// the demo Gmail connection. The state is still bound to the user and the browser.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
for (const name of ["GITHUB_APP_ID", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_SLUG"]) {
  process.env[name] = "";
}
process.env.GITHUB_REDIRECT_URI = "http://localhost:3000/v1/connections/github/callback";
process.env.WEB_APP_URL = "http://web.test";
// Empty, not deleted, so a key in a local gateway/.env cannot come back.
for (const name of Object.keys(process.env).filter((key) => key.startsWith("VAULT_KEK_"))) {
  process.env[name] = "";
}
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const github = await import("./github");
const { connectAvailable } = await import("./providers");

describe.skipIf(!databaseUrl)("GitHub connections in CONNECTOR_MODE=fake", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  const as = (token: string) => ({ "X-Root-Admin-Token": token });

  beforeAll(async () => {
    app = createApp();
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "github-fake");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("is available to connect without a vault key", () => {
    expect(connectAvailable("github")).toBe(true);
  });

  async function start(query: Record<string, string> = {}) {
    const response = await request(app).get("/v1/connections/github/start").query(query).set(as(t.tokens.viewer));
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    const location = new URL(response.headers.location);
    const cookie = ([] as string[]).concat(response.headers["set-cookie"] ?? [])[0].split(";")[0];
    return { location, cookie };
  }

  it("connects a demo account without a GitHub App, a vault key or the network, and disconnects it", async () => {
    const { location, cookie } = await start();
    expect(`${location.origin}${location.pathname}`).toBe("http://localhost:3000/v1/connections/github/callback");

    const callback = await request(app)
      .get(location.pathname + location.search)
      .set(as(t.tokens.viewer))
      .set("Cookie", cookie);
    expect(callback.headers.location).toBe("http://web.test/connections?connected=github");

    const connection = await prisma.connection.findFirstOrThrow({
      where: { tenantId: t.tenantId, connectorId: "github" },
    });
    expect(connection).toMatchObject({
      userId: t.userIds.viewer,
      externalAccountId: github.FAKE_GITHUB_ACCOUNT.id,
      externalEmail: github.FAKE_GITHUB_ACCOUNT.login,
      status: "ACTIVE",
    });
    expect(connection.grantedScopes).toEqual(github.permissionScopes([github.FAKE_GITHUB_PERMISSIONS]));
    expect(await prisma.vaultedCredential.count({ where: { ownerId: connection.id } })).toBe(0);
    await expect(
      github.getGitHubAccessToken({ tenantId: t.tenantId, connectionId: connection.id }),
    ).rejects.toMatchObject({ code: "fake_mode" });
    // The fake code works once.
    const replay = await request(app)
      .get(location.pathname + location.search)
      .set(as(t.tokens.viewer))
      .set("Cookie", cookie);
    expect(replay.headers.location).toBe("http://web.test/connections?error=invalid_state&connector=github");

    const removed = await request(app).delete(`/v1/dashboard/connections/${connection.id}`).set(as(t.tokens.viewer));
    expect(removed.body).toEqual({ revoked: true, status: "REVOKED", upstream_revoked: true });
  });

  it("Connect GitHub from the consent screen comes back to the same consent request", async () => {
    const { location, cookie } = await start({ return_to: "/connect/consent?request=req-gh-1" });
    const callback = await request(app)
      .get(location.pathname + location.search)
      .set(as(t.tokens.viewer))
      .set("Cookie", cookie);
    expect(callback.headers.location).toBe("http://web.test/connect/consent?request=req-gh-1&connected=github");
  });

  it("still refuses the callback from another browser", async () => {
    const before = await prisma.connection.count({ where: { tenantId: t.tenantId, connectorId: "github" } });
    const { location } = await start();
    const callback = await request(app)
      .get(location.pathname + location.search)
      .set(as(t.tokens.viewer));
    expect(callback.headers.location).toBe("http://web.test/connections?error=invalid_state&connector=github");
    expect(await prisma.connection.count({ where: { tenantId: t.tenantId, connectorId: "github" } })).toBe(before);
  });
});
