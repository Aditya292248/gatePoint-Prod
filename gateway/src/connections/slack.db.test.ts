// "Connect Slack" on the generic OAuth 2.0 helper, against a local stand-in for Slack's authorize,
// oauth.v2.access and auth.revoke: the user scopes go in user_scope (comma separated, never in
// `scope`), the user token comes from authed_user, one connection per workspace user, and a token
// with rotation is refreshed. Negative cases: Slack's HTTP 200 {"ok": false} refuses the connect, and
// a bot-only answer is not a user token.
import { randomBytes } from "crypto";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

interface Recorded {
  path: string;
  params: Record<string, string>;
}

const recorded: Recorded[] = [];
let tokenResponse: (params: Record<string, string>) => unknown = () => ({ ok: false, error: "invalid_code" });

const server: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const params = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
  recorded.push({ path: req.url ?? "", params });
  const body = req.url === "/api/auth.revoke" ? { ok: true, revoked: true } : tokenResponse(params);
  // Slack answers failures with HTTP 200 too.
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
process.env.CONNECTOR_MODE = "real";
process.env.SLACK_CLIENT_ID = "slack-client-id";
process.env.SLACK_CLIENT_SECRET = "slack-client-secret";
process.env.SLACK_SIGNING_SECRET = "slack-signing-secret";
process.env.SLACK_REDIRECT_URI = "http://localhost:3000/v1/dashboard/slack/callback";
process.env.SLACK_AUTHORIZE_URL = `${base}/oauth/v2/authorize`;
process.env.SLACK_API_URL = `${base}/api`;
const databaseUrl = useTestDatabase();

const { slackConnectProvider } = await import("./slack");
const { providerEntry } = await import("./providers");
const { OAuth2AuthorizationError } = await import("./oauth2");
const { getCredential } = await import("../vault");

const USER_SCOPES = [
  "channels:history",
  "channels:read",
  "chat:write",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "mpim:history",
  "mpim:read",
  "reactions:write",
  "search:read",
  "users:read",
];

const exchange = (authedUser: Record<string, unknown>, team = { id: "T0ACME001", name: "Acme" }) => ({
  ok: true,
  app_id: "A0GATEPOINT",
  authed_user: { id: "U0DANA001", token_type: "user", scope: USER_SCOPES.join(","), ...authedUser },
  team,
  enterprise: null,
  is_enterprise_install: false,
});

describe.skipIf(!databaseUrl)("Connect Slack (real database, local Slack stand-in)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "slack-connect");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    recorded.length = 0;
    slackConnectProvider.clearAccessTokenCache();
  });

  async function connect(userId: string, body: (params: Record<string, string>) => unknown) {
    const url = new URL(await slackConnectProvider.start({ tenantId: t.tenantId, userId, connectorId: "slack" }));
    tokenResponse = body;
    return slackConnectProvider.complete({
      tenantId: t.tenantId,
      userId,
      query: { code: "the-code", state: url.searchParams.get("state")! },
      boundState: url.searchParams.get("state")!,
    });
  }

  it("is a registered, configured connect provider with the Slack setup", () => {
    const entry = providerEntry("slack");
    expect(entry?.name).toBe("Slack");
    expect(entry?.oauth2).toBe(slackConnectProvider);
    expect(entry?.setup?.callbackPaths).toContain("/v1/connections/slack/callback");
  });

  it("asks for the user scopes in user_scope, comma separated, and no bot scope", async () => {
    const url = new URL(await slackConnectProvider.start({ tenantId: t.tenantId, userId: t.userIds.viewer }));
    expect(url.origin + url.pathname).toBe(`${base}/oauth/v2/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "slack-client-id",
      redirect_uri: "http://localhost:3000/v1/connections/slack/callback",
      response_type: "code",
      user_scope: USER_SCOPES.join(","),
      state: expect.any(String),
    });
  });

  it("exchanges the code and vaults the user token for one workspace user", async () => {
    const completed = await connect(t.userIds.admin, () => exchange({ access_token: "xoxp-dana" }));

    expect(recorded).toEqual([
      {
        path: "/api/oauth.v2.access",
        params: {
          grant_type: "authorization_code",
          code: "the-code",
          redirect_uri: "http://localhost:3000/v1/connections/slack/callback",
          client_id: "slack-client-id",
          client_secret: "slack-client-secret",
        },
      },
    ]);
    expect(completed.connection).toMatchObject({
      connectorId: "slack",
      externalAccountId: "T0ACME001:U0DANA001",
      externalEmail: "Acme (Slack)",
      grantedScopes: USER_SCOPES,
      status: "ACTIVE",
    });
    expect(completed.connectorId).toBe("slack");
    const ref = { tenantId: t.tenantId, ownerType: "connection" as const, ownerId: completed.connection.id };
    expect(await getCredential(ref)).toEqual({ accessToken: "xoxp-dana", scope: USER_SCOPES.join(" ") });

    // A user token without rotation never expires: it is handed out as stored.
    const token = await slackConnectProvider.getAccessToken({
      tenantId: t.tenantId,
      connectionId: completed.connection.id,
    });
    expect(token.accessToken).toBe("xoxp-dana");
    expect(recorded).toHaveLength(1);

    const { upstreamRevoked } = await slackConnectProvider.revoke(completed.connection);
    expect(upstreamRevoked).toBe(true);
    expect(recorded[1]).toEqual({ path: "/api/auth.revoke", params: { token: "xoxp-dana" } });
  });

  it("refreshes a rotating token with the refresh grant and keeps the rotated refresh token", async () => {
    const completed = await connect(t.userIds.reviewer, () =>
      exchange({ access_token: "xoxe.xoxp-1", refresh_token: "xoxe-1-r1", expires_in: 43200 }),
    );
    recorded.length = 0;
    tokenResponse = () => ({
      ok: true,
      access_token: "xoxe.xoxp-2",
      refresh_token: "xoxe-1-r2",
      expires_in: 43200,
      token_type: "user",
      scope: USER_SCOPES.join(","),
    });
    const token = await slackConnectProvider.getAccessToken({
      tenantId: t.tenantId,
      connectionId: completed.connection.id,
    });
    expect(token.accessToken).toBe("xoxe.xoxp-2");
    expect(recorded[0]).toEqual({
      path: "/api/oauth.v2.access",
      params: {
        grant_type: "refresh_token",
        refresh_token: "xoxe-1-r1",
        client_id: "slack-client-id",
        client_secret: "slack-client-secret",
      },
    });
    const ref = { tenantId: t.tenantId, ownerType: "connection" as const, ownerId: completed.connection.id };
    expect(await getCredential(ref)).toMatchObject({ refreshToken: "xoxe-1-r2" });
  });

  it.each([
    ["Slack's ok:false", () => ({ ok: false, error: "invalid_code" })],
    ["a bot token only", () => ({ ok: true, access_token: "xoxb-1", token_type: "bot", team: { id: "T0ACME001" } })],
  ])("NEGATIVE: refuses %s, storing nothing", async (_label, body) => {
    const before = await prisma.connection.count({ where: { tenantId: t.tenantId, connectorId: "slack" } });
    const error = await connect(t.userIds.viewer, body).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OAuth2AuthorizationError);
    expect(error).toMatchObject({ code: "token_exchange_failed" });
    expect(await prisma.connection.count({ where: { tenantId: t.tenantId, connectorId: "slack" } })).toBe(before);
  });
});
