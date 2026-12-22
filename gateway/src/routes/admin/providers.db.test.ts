// /v1/admin/providers end to end against a real Postgres: an instance admin saves Google's OAuth
// client in the dashboard and Connect account uses it on the next request, with no restart.
//
// The environment sets the GitHub App (so GitHub shows "set by environment") and leaves Google and
// Slack to the dashboard. Negative cases: PUT for the env-set GitHub is 409 set_by_environment and
// stores nothing; an ADMIN of another workspace and a VIEWER of the owner workspace get 403; a PAT is
// refused; a cookie PUT without the CSRF header is refused; Remove provider (DELETE) is refused the same
// way and keeps the saved values; invalid values store nothing; values
// Google rejects are 422 provider_rejected and an unreachable Google is 502 provider_unreachable,
// both storing nothing (a local server stands in for Google's token endpoint, GOOGLE_TOKEN_URL);
// GET and the audit entry never hold a secret; a tenant the root admin creates (no users) never becomes the
// instance owner, so the first sign-up after it does.
import { randomBytes } from "crypto";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";

const GITHUB_ENV = {
  GITHUB_APP_ID: "4242",
  GITHUB_APP_CLIENT_ID: "Iv1.fromenv",
  GITHUB_APP_CLIENT_SECRET: "env-github-secret",
  GITHUB_APP_SLUG: "env-gatepoint",
};
Object.assign(process.env, GITHUB_ENV);
for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "GOOGLE_AUTH_URL"]) {
  process.env[name] = "";
}
for (const name of ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_SIGNING_SECRET"]) process.env[name] = "";
for (const name of ["HUBSPOT_CLIENT_ID", "HUBSPOT_CLIENT_SECRET", "HUBSPOT_REDIRECT_URI"]) process.env[name] = "";
process.env.CONNECTOR_MODE = "real";
process.env.PUBLIC_BASE_URL = "http://localhost:3000";
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

const { createApp } = await import("../../app");
const { createLogger } = await import("../../lib/logger");
const credentials = await import("../../providers/credentials");

const GOOGLE_SECRET = `dash-google-secret-${randomBytes(6).toString("hex")}`;
const FIRST_CLIENT = "first-client.apps.googleusercontent.com";
const SECOND_CLIENT = "second-client.apps.googleusercontent.com";
const KNOWN_CLIENTS = new Set([FIRST_CLIENT, SECOND_CLIENT]);

/** Google's token endpoint, answering as Google does a code that cannot exist. */
const tokenRequests: URLSearchParams[] = [];
let googleUrl = "";
const google: Server = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
  req.on("end", () => {
    const body = new URLSearchParams(raw);
    tokenRequests.push(body);
    const [status, answer] = !KNOWN_CLIENTS.has(body.get("client_id") ?? "")
      ? [401, { error: "invalid_client", error_description: "The OAuth client was not found." }]
      : body.get("client_secret") !== GOOGLE_SECRET
        ? [401, { error: "invalid_client", error_description: "The provided client secret is invalid." }]
        : [400, { error: "invalid_grant", error_description: "Malformed auth code." }];
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(answer));
  });
});

describe.skipIf(!databaseUrl)("/v1/admin/providers (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let owner: SeededTenant;
  let other: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });

  beforeAll(async () => {
    await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
    googleUrl = `http://127.0.0.1:${(google.address() as AddressInfo).port}/token`;
    process.env.GOOGLE_TOKEN_URL = googleUrl;
    app = createApp({ logger: createLogger({ level: "silent" }) });
    ({ prisma } = await import("../../prisma"));
    owner = await seedTenant(prisma, "provowner");
    other = await seedTenant(prisma, "provother");
    await prisma.tenant.update({ where: { id: owner.tenantId }, data: { isInstanceOwner: true } });
    await prisma.providerSetting.deleteMany({ where: { provider: { in: ["google", "github", "slack", "hubspot"] } } });
    await credentials.loadProviderSettings(prisma);
  }, 60_000);

  afterAll(async () => {
    google.closeAllConnections();
    google.close();
    if (prisma) {
      await prisma.providerSetting.deleteMany({
        where: { provider: { in: ["google", "github", "slack", "hubspot"] } },
      });
      await prisma.auditLog.deleteMany({
        where: { tenantId: "system", userId: owner?.userIds.admin, eventType: { startsWith: "provider_settings." } },
      });
      await cleanupTenants(prisma, [owner?.tenantId, other?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  const list = (token: string) => request(app).get("/v1/admin/providers").set(as(token));
  const put = (token: string, id: string, values: unknown) =>
    request(app).put(`/v1/admin/providers/${id}`).set(as(token)).send({ values });
  const startGoogle = () =>
    request(app).get("/v1/connections/google/start").query({ connector: "gmail" }).set(as(owner.tokens.admin));
  const providerIn = (body: { providers: Array<{ id: string }> }, id: string) =>
    body.providers.find((provider) => provider.id === id) as Record<string, unknown>;

  it("lists each provider's spec, status, callback URLs and values for an instance admin", async () => {
    const response = await list(owner.tokens.admin);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.vault_configured).toBe(true);
    expect(response.body.providers.map((provider: { id: string }) => provider.id)).toEqual([
      "google",
      "github",
      "dropbox",
      "slack",
      "atlassian",
      "hubspot",
      "microsoft",
      "notion",
      "linear",
      "supabase",
    ]);
    // Each new provider shows its callback URL, so it can be registered with the provider.
    for (const id of ["microsoft", "notion", "linear", "supabase"]) {
      expect(providerIn(response.body, id)).toMatchObject({
        callback_urls: [`http://localhost:3000/v1/connections/${id}/callback`],
        status: { configured: false, source: "none" },
      });
    }
    expect(providerIn(response.body, "hubspot")).toMatchObject({
      name: "HubSpot",
      callback_urls: ["http://localhost:3000/v1/connections/hubspot/callback"],
      status: { configured: false, source: "none" },
      values: { clientId: null, clientSecret: { set: false } },
    });

    expect(providerIn(response.body, "google")).toMatchObject({
      name: "Google",
      fields: [
        { key: "clientId", label: "Client ID", env: "GOOGLE_CLIENT_ID", secret: false },
        { key: "clientSecret", label: "Client secret", env: "GOOGLE_CLIENT_SECRET", secret: true },
      ],
      callback_urls: [
        "http://localhost:3000/v1/connections/google/callback",
        "http://localhost:3000/v1/portal/google/callback",
      ],
      docs_url: "https://console.cloud.google.com/apis/credentials",
      create_app: null,
      status: { configured: false, source: "none" },
      values: { clientId: null, clientSecret: { set: false } },
    });
    expect(providerIn(response.body, "github")).toMatchObject({
      create_app: "github",
      status: { configured: true, source: "env" },
      values: { appId: "4242", clientId: "Iv1.fromenv", clientSecret: { set: true }, slug: "env-gatepoint" },
    });
    expect(JSON.stringify(response.body)).not.toContain(GITHUB_ENV.GITHUB_APP_CLIENT_SECRET);
  });

  it("refuses everyone but an ADMIN session of the instance-owner workspace (negative case)", async () => {
    const otherAdmin = await list(other.tokens.admin);
    expect(otherAdmin.status).toBe(403);
    expect(otherAdmin.body.error.code).toBe("not_instance_admin");

    const viewer = await list(owner.tokens.viewer);
    expect(viewer.status).toBe(403);
    expect(viewer.body.error.code).toBe("insufficient_role");

    const pat = await request(app).get("/v1/admin/providers").set("Authorization", `Bearer ${owner.tokens.pat}`);
    expect([401, 403]).toContain(pat.status);

    const otherPut = await put(other.tokens.admin, "google", { clientId: FIRST_CLIENT, clientSecret: GOOGLE_SECRET });
    expect(otherPut.status).toBe(403);
    expect(await prisma.providerSetting.count({ where: { provider: "google" } })).toBe(0);
  });

  it("refuses a cookie PUT without the CSRF header (negative case)", async () => {
    const response = await request(app)
      .put("/v1/admin/providers/google")
      .set("Cookie", `gp_session=${owner.tokens.admin}; gp_csrf=expected`)
      .send({ values: { clientId: FIRST_CLIENT, clientSecret: GOOGLE_SECRET } });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("csrf_failed");
    expect(await prisma.providerSetting.count({ where: { provider: "google" } })).toBe(0);
  });

  it("refuses PUT for a provider the environment sets, with 409 set_by_environment (negative case)", async () => {
    const response = await put(owner.tokens.admin, "github", {
      appId: "1",
      clientId: "Iv1.dashboard",
      clientSecret: "dashboard-secret",
      slug: "dash",
    });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("set_by_environment");
    expect(await prisma.providerSetting.count({ where: { provider: "github" } })).toBe(0);
    expect(credentials.providerConfig("github")?.clientId).toBe("Iv1.fromenv");
  });

  it("refuses invalid values and stores nothing (negative case)", async () => {
    expect((await put(owner.tokens.admin, "google", { clientId: FIRST_CLIENT })).body.error.code).toBe("missing_field");
    expect(
      (await put(owner.tokens.admin, "google", { clientId: FIRST_CLIENT, clientSecret: "x", extra: "y" })).body.error
        .code,
    ).toBe("unknown_field");
    expect((await put(owner.tokens.admin, "nope", { a: "b" })).status).toBe(404);
    // Not the shape of any Google client id: refused before Google is asked.
    const misshapen = await put(owner.tokens.admin, "google", { clientId: "asdf1234", clientSecret: "qwer5678" });
    expect(misshapen.status).toBe(400);
    expect(misshapen.body.error).toMatchObject({
      code: "invalid_value",
      message: "Client ID doesn't look right. Google client IDs end in .apps.googleusercontent.com.",
    });
    expect(tokenRequests).toHaveLength(0);
    expect(await prisma.providerSetting.count({ where: { provider: "google" } })).toBe(0);
  });

  it("refuses values Google rejects with 422 provider_rejected and stores nothing (negative case)", async () => {
    const unknown = await put(owner.tokens.admin, "google", {
      clientId: "random123.apps.googleusercontent.com",
      clientSecret: GOOGLE_SECRET,
    });
    expect(unknown.status, JSON.stringify(unknown.body)).toBe(422);
    expect(unknown.body.error).toEqual({
      code: "provider_rejected",
      message: "Google has no OAuth client with this client ID.",
      details: { fields: ["clientId"] },
    });

    const wrongSecret = await put(owner.tokens.admin, "google", { clientId: FIRST_CLIENT, clientSecret: "asdf1234" });
    expect(wrongSecret.status).toBe(422);
    expect(wrongSecret.body.error).toMatchObject({
      message: "Google rejected this client secret.",
      details: { fields: ["clientSecret"] },
    });
    expect(JSON.stringify(wrongSecret.body)).not.toContain("asdf1234");

    expect(tokenRequests).toHaveLength(2);
    expect(await prisma.providerSetting.count({ where: { provider: "google" } })).toBe(0);
    expect(credentials.credentialSource("google")).toBe("none");
  });

  it("answers 502 provider_unreachable when Google cannot be reached, and stores nothing (negative case)", async () => {
    process.env.GOOGLE_TOKEN_URL = "http://127.0.0.1:1/token";
    try {
      const response = await put(owner.tokens.admin, "google", { clientId: FIRST_CLIENT, clientSecret: GOOGLE_SECRET });
      expect(response.status, JSON.stringify(response.body)).toBe(502);
      expect(response.body.error).toMatchObject({
        code: "provider_unreachable",
        message: "Couldn't reach Google to check these credentials, so they were not saved. Try again in a minute.",
      });
    } finally {
      process.env.GOOGLE_TOKEN_URL = googleUrl;
    }
    expect(await prisma.providerSetting.count({ where: { provider: "google" } })).toBe(0);
  });

  it("saves Google's client and Connect account uses it on the next request, without a restart", async () => {
    const before = await startGoogle();
    expect(before.status).toBe(503);

    const saved = await put(owner.tokens.admin, "google", { clientId: FIRST_CLIENT, clientSecret: GOOGLE_SECRET });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    // Google was asked first, with the client and a code that cannot exist.
    expect(tokenRequests.at(-1)?.get("client_id")).toBe(FIRST_CLIENT);
    expect(tokenRequests.at(-1)?.get("grant_type")).toBe("authorization_code");
    expect(saved.body.provider).toMatchObject({
      verifies: true,
      status: { configured: true, source: "dashboard" },
      values: { clientId: FIRST_CLIENT, clientSecret: { set: true } },
    });

    const first = await startGoogle();
    expect(first.status, JSON.stringify(first.body)).toBe(302);
    const firstUrl = new URL(first.headers.location);
    expect(firstUrl.origin).toBe("https://accounts.google.com");
    expect(firstUrl.searchParams.get("client_id")).toBe(FIRST_CLIENT);
    expect(firstUrl.searchParams.get("redirect_uri")).toBe("http://localhost:3000/v1/connections/google/callback");

    // A new client id alone: the saved secret is kept, and Google is asked again about the edited values.
    const checksBefore = tokenRequests.length;
    expect((await put(owner.tokens.admin, "google", { clientId: SECOND_CLIENT })).status).toBe(200);
    expect(tokenRequests).toHaveLength(checksBefore + 1);
    expect(tokenRequests.at(-1)?.get("client_id")).toBe(SECOND_CLIENT);
    expect(tokenRequests.at(-1)?.get("client_secret")).toBe(GOOGLE_SECRET);
    const second = await startGoogle();
    expect(new URL(second.headers.location).searchParams.get("client_id")).toBe(SECOND_CLIENT);
    expect(credentials.providerConfig("google")?.clientSecret).toBe(GOOGLE_SECRET);
  });

  it("stores the values encrypted, and GET never returns the secret", async () => {
    const stored = await prisma.providerSetting.findUniqueOrThrow({ where: { provider: "google" } });
    expect(stored.updatedByUserId).toBe(owner.userIds.admin);
    expect(Buffer.from(stored.ciphertext).toString("utf8")).not.toContain(GOOGLE_SECRET);
    expect(credentials.openProviderValues("google", stored)).toEqual({
      clientId: SECOND_CLIENT,
      clientSecret: GOOGLE_SECRET,
    });

    const response = await list(owner.tokens.admin);
    expect(providerIn(response.body, "google").values).toEqual({
      clientId: SECOND_CLIENT,
      clientSecret: { set: true },
    });
    expect(JSON.stringify(response.body)).not.toContain(GOOGLE_SECRET);
  });

  it("writes an ops audit entry per save, naming the provider and no value", async () => {
    const rows = await prisma.auditLog.findMany({
      where: { tenantId: "system", userId: owner.userIds.admin, eventType: "provider_settings.updated" },
    });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ success: true, metadata: { provider: "google", verification: "checked" } });
      const text = JSON.stringify(row);
      expect(text).not.toContain(GOOGLE_SECRET);
      expect(text).not.toContain(FIRST_CLIENT);
      expect(text).not.toContain(SECOND_CLIENT);
    }
  });

  it("shows saved non-secret values for editing, with when they were saved and the connect status", async () => {
    const google = providerIn((await list(owner.tokens.admin)).body, "google");
    expect(google.values).toEqual({ clientId: SECOND_CLIENT, clientSecret: { set: true } });
    const stored = await prisma.providerSetting.findUniqueOrThrow({ where: { provider: "google" } });
    expect(google.updated_at).toBe(stored.updatedAt.toISOString());
    expect(google.connect).toEqual({
      connected: expect.any(Boolean),
      last_attempt_unfinished_at: expect.toSatisfy((value: unknown) => value === null || typeof value === "string"),
    });
    // The environment's GitHub has no dashboard row.
    expect(providerIn((await list(owner.tokens.admin)).body, "github").updated_at).toBeNull();
  });

  it("re-checks an edit with Google, and keeps the saved values when Google refuses it (negative case)", async () => {
    const checksBefore = tokenRequests.length;
    const refused = await put(owner.tokens.admin, "google", { clientId: "edited-typo.apps.googleusercontent.com" });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.error).toMatchObject({ code: "provider_rejected", details: { fields: ["clientId"] } });
    expect(tokenRequests).toHaveLength(checksBefore + 1);
    // The edit was checked with the saved secret, which never left the gateway otherwise.
    expect(tokenRequests.at(-1)?.get("client_secret")).toBe(GOOGLE_SECRET);
    expect(credentials.providerConfig("google")?.clientId).toBe(SECOND_CLIENT);
    expect(providerIn((await list(owner.tokens.admin)).body, "google").values).toEqual({
      clientId: SECOND_CLIENT,
      clientSecret: { set: true },
    });
  });

  it("saves without the live check when asked to, and audits that it was skipped", async () => {
    process.env.GOOGLE_TOKEN_URL = "http://127.0.0.1:1/token";
    try {
      const response = await request(app)
        .put("/v1/admin/providers/google")
        .set(as(owner.tokens.admin))
        .send({ values: { clientId: FIRST_CLIENT }, skip_verification: true });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
    } finally {
      process.env.GOOGLE_TOKEN_URL = googleUrl;
    }
    expect(credentials.providerConfig("google")?.clientId).toBe(FIRST_CLIENT);
    const skipped = await prisma.auditLog.count({
      where: {
        tenantId: "system",
        userId: owner.userIds.admin,
        eventType: "provider_settings.updated",
        metadata: { path: ["verification"], equals: "skipped" },
      },
    });
    expect(skipped).toBe(1);
  });

  it("refuses Remove provider to everyone but an instance admin, and without the CSRF header (negative case)", async () => {
    expect(await prisma.providerSetting.count({ where: { provider: "google" } })).toBe(1);

    const otherAdmin = await request(app).delete("/v1/admin/providers/google").set(as(other.tokens.admin));
    expect(otherAdmin.status).toBe(403);
    expect(otherAdmin.body.error.code).toBe("not_instance_admin");

    const viewer = await request(app).delete("/v1/admin/providers/google").set(as(owner.tokens.viewer));
    expect(viewer.status).toBe(403);
    expect(viewer.body.error.code).toBe("insufficient_role");

    const noCsrf = await request(app)
      .delete("/v1/admin/providers/google")
      .set("Cookie", `gp_session=${owner.tokens.admin}; gp_csrf=expected`);
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe("csrf_failed");

    expect(await prisma.providerSetting.count({ where: { provider: "google" } })).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: {
          tenantId: "system",
          userId: { in: [owner.userIds.admin, owner.userIds.viewer, other.userIds.admin] },
          eventType: "provider_settings.cleared",
        },
      }),
    ).toBe(0);
  });

  it("clears the dashboard's values with DELETE, and Connect account stops at once", async () => {
    const response = await request(app).delete("/v1/admin/providers/google").set(as(owner.tokens.admin));
    expect(response.status).toBe(200);
    expect(response.body.provider.status).toEqual({ configured: false, source: "none" });
    expect(await prisma.providerSetting.count({ where: { provider: "google" } })).toBe(0);
    expect((await startGoogle()).status).toBe(503);
    expect(
      await prisma.auditLog.count({
        where: { tenantId: "system", userId: owner.userIds.admin, eventType: "provider_settings.cleared" },
      }),
    ).toBe(1);
  });

  it("saves HubSpot's client and Connect HubSpot uses it on the next request", async () => {
    const startHubSpot = () =>
      request(app).get("/v1/connections/hubspot/start").query({ connector: "hubspot" }).set(as(owner.tokens.admin));
    expect((await startHubSpot()).status).toBe(503);

    const saved = await put(owner.tokens.admin, "hubspot", { clientId: "hubspot-client", clientSecret: "hs-secret" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const started = await startHubSpot();
    expect(started.status, JSON.stringify(started.body)).toBe(302);
    const url = new URL(started.headers.location);
    expect(url.origin + url.pathname).toBe("https://app.hubspot.com/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("hubspot-client");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/v1/connections/hubspot/callback");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "oauth",
      "crm.objects.companies.read",
      "crm.objects.companies.write",
      "crm.objects.contacts.read",
      "crm.objects.contacts.write",
      "crm.objects.deals.read",
      "crm.objects.deals.write",
    ]);
    expect(url.searchParams.has("code_challenge")).toBe(false);
    expect(started.headers.location).not.toContain("hs-secret");
  });

  it("makes the first workspace created the instance owner, and no later one", async () => {
    const { claimInstanceOwnerIfFirst } = await import("../../providers/instanceOwner");
    const rollback = new Error("rollback");
    const outcome: boolean[] = [];
    // In a transaction that is rolled back, so the shared test database keeps its owner.
    await prisma
      .$transaction(async (tx) => {
        await tx.tenant.updateMany({ where: { isInstanceOwner: true }, data: { isInstanceOwner: false } });
        for (const label of ["first", "second"]) {
          const id = `owner-${label}-${randomBytes(4).toString("hex")}`;
          await tx.tenant.create({ data: { id, name: id } });
          outcome.push(await claimInstanceOwnerIfFirst(tx, id));
        }
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    expect(outcome).toEqual([true, false]);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: owner.tenantId } })).isInstanceOwner).toBe(true);
  });

  it("never makes a root-created tenant the owner: the first sign-up after it is (negative case)", async () => {
    const { insertRootTenant } = await import("../tenants");
    const { insertPortalAccount } = await import("../../portal/accounts");
    const rollback = new Error("rollback");
    const suffix = randomBytes(4).toString("hex");
    const owners: Record<string, boolean> = {};
    // In a transaction that is rolled back, so the shared test database keeps its owner.
    await prisma
      .$transaction(async (tx) => {
        await tx.tenant.updateMany({ where: { isInstanceOwner: true }, data: { isInstanceOwner: false } });
        // What POST /v1/tenants writes: a tenant with no users.
        await insertRootTenant(tx, `root-made-${suffix}`, `root-made-${suffix}`);
        const { tenant } = await insertPortalAccount(tx, {
          tenantName: `signed-up-${suffix}`,
          email: `first-signup-${suffix}@example.test`,
          passwordHash: null,
          displayName: null,
        });
        for (const id of [`root-made-${suffix}`, tenant.id]) {
          owners[id === tenant.id ? "signup" : "root"] = (
            await tx.tenant.findUniqueOrThrow({ where: { id }, select: { isInstanceOwner: true } })
          ).isInstanceOwner;
        }
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    expect(owners).toEqual({ root: false, signup: true });
  });
});
