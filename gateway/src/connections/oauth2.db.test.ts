// The generic OAuth 2.0 helper with a provider shaped like Notion's, which differs from Google in
// every way the definition can say: HTTP Basic client authentication, JSON token requests with a
// version header, no PKCE, no scopes (fixed capabilities instead), the account from the token
// response, and a refresh token that may be null. Driven against a local stand-in for its token and
// revoke endpoints, so a real provider's wiring PR only writes the definition.
import { randomBytes } from "crypto";
import { createServer, type IncomingMessage, type Server } from "http";
import type { AddressInfo } from "net";
import type { ConnectProvider } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

interface Recorded {
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

const recorded: Recorded[] = [];
let tokenResponse: () => { status: number; body: unknown } | Promise<{ status: number; body: unknown }> = () => ({
  status: 500,
  body: {},
});

const server: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  recorded.push({
    path: req.url ?? "",
    headers: req.headers,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  });
  const { status, body } = req.url === "/revoke" ? { status: 200, body: {} } : await tokenResponse();
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { createOAuth2Provider, OAuth2AuthorizationError } = await import("./oauth2");
const { putCredential } = await import("../vault");

const CLIENT = {
  clientId: "notion-client-id",
  clientSecret: "notion-client-secret",
  redirectUri: "http://localhost:3000/v1/connections/notionlike/callback",
  authUrl: `${base}/authorize`,
  tokenUrl: `${base}/token`,
  revokeUrl: `${base}/revoke`,
};
const CAPABILITIES = ["read_content", "insert_content", "update_content"];
const BASIC = `Basic ${Buffer.from(`${CLIENT.clientId}:${CLIENT.clientSecret}`).toString("base64")}`;

const provider = createOAuth2Provider({
  // Not a ConnectProvider yet: the open Notion package PR adds "notion" to that list.
  id: "notionlike" as ConnectProvider,
  name: "Notion",
  client: () => CLIENT,
  notConfigured: "set NOTION_OAUTH_CLIENT_ID and NOTION_OAUTH_CLIENT_SECRET",
  pkce: false,
  clientAuth: "basic",
  requestFormat: "json",
  tokenHeaders: { "Notion-Version": "2026-12-01" },
  authorizeParams: { owner: "user" },
  identifyAccount: (tokens) => ({
    externalAccountId: String(tokens.body.workspace_id),
    externalEmail: String(tokens.body.workspace_name),
  }),
  grantedScopes: () => CAPABILITIES,
  refreshToken: "optional",
});

describe.skipIf(!databaseUrl)(
  "a Notion-shaped provider on the OAuth 2.0 helper (real database, local token endpoint)",
  () => {
    let prisma: PrismaClient;
    let t: SeededTenant;

    beforeAll(async () => {
      ({ prisma } = await import("../prisma"));
      t = await seedTenant(prisma, "oauth2");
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
      provider.clearAccessTokenCache();
    });

    async function connect(userId: string, tokens: Record<string, unknown>) {
      const url = new URL(await provider.start({ tenantId: t.tenantId, userId }));
      tokenResponse = () => ({ status: 200, body: tokens });
      const completed = await provider.complete({
        tenantId: t.tenantId,
        userId,
        query: { code: "the-code", state: url.searchParams.get("state")! },
        boundState: url.searchParams.get("state")!,
      });
      return { url, completed };
    }

    it("asks with the definition's parameters: no scope and no PKCE challenge", async () => {
      const url = new URL(await provider.start({ tenantId: t.tenantId, userId: t.userIds.viewer }));
      expect(url.origin + url.pathname).toBe(CLIENT.authUrl);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        client_id: CLIENT.clientId,
        redirect_uri: CLIENT.redirectUri,
        response_type: "code",
        owner: "user",
        state: expect.any(String),
      });
    });

    it("exchanges with Basic auth and a JSON body, and vaults the access token when there is no refresh token", async () => {
      const { completed } = await connect(t.userIds.admin, {
        access_token: "notion-access-1",
        token_type: "bearer",
        refresh_token: null,
        workspace_id: "ws-1",
        workspace_name: "Acme wiki",
      });

      const [exchange] = recorded;
      expect(exchange.path).toBe("/token");
      expect(exchange.headers.authorization).toBe(BASIC);
      expect(exchange.headers["content-type"]).toBe("application/json");
      expect(exchange.headers["notion-version"]).toBe("2026-12-01");
      expect(exchange.body).toEqual({
        grant_type: "authorization_code",
        code: "the-code",
        redirect_uri: CLIENT.redirectUri,
      });

      expect(completed).toMatchObject({ created: true, connectorId: "notionlike", returnPath: null });
      expect(completed.connection).toMatchObject({
        connectorId: "notionlike",
        externalAccountId: "ws-1",
        externalEmail: "Acme wiki",
        grantedScopes: [...CAPABILITIES].sort(),
        status: "ACTIVE",
      });

      // With no refresh token, the vaulted access token is used as is: no token request.
      recorded.length = 0;
      const token = await provider.getAccessToken({ tenantId: t.tenantId, connectionId: completed.connection.id });
      expect(token.accessToken).toBe("notion-access-1");
      expect(recorded).toEqual([]);

      // Disconnect revokes it at the provider, with the same client authentication.
      const { upstreamRevoked } = await provider.revoke(completed.connection);
      expect(upstreamRevoked).toBe(true);
      expect(recorded.at(-1)).toMatchObject({ path: "/revoke", body: { token: "notion-access-1" } });
      expect(recorded.at(-1)!.headers.authorization).toBe(BASIC);
    });

    it("refreshes a rotating refresh token with Basic auth, and keeps the new one", async () => {
      const { completed } = await connect(t.userIds.reviewer, {
        access_token: "notion-access-2",
        refresh_token: "notion-refresh-2",
        workspace_id: "ws-2",
        workspace_name: "Acme eng",
      });
      const ref = { tenantId: t.tenantId, connectionId: completed.connection.id };

      tokenResponse = () => ({
        status: 200,
        body: { access_token: "notion-access-3", refresh_token: "notion-refresh-3" },
      });
      recorded.length = 0;
      expect((await provider.getAccessToken(ref)).accessToken).toBe("notion-access-3");
      expect(recorded[0]).toMatchObject({
        path: "/token",
        body: { grant_type: "refresh_token", refresh_token: "notion-refresh-2" },
      });
      expect(recorded[0].headers.authorization).toBe(BASIC);

      // The rotated token is the one used next time.
      tokenResponse = () => ({ status: 200, body: { access_token: "notion-access-4" } });
      recorded.length = 0;
      expect((await provider.getAccessToken(ref, { forceRefresh: true })).accessToken).toBe("notion-access-4");
      expect(recorded[0].body).toMatchObject({ refresh_token: "notion-refresh-3" });
    });

    it("does not mark a connection ERROR for a token a reconnect replaced while the refresh was out", async () => {
      const { completed } = await connect(t.userIds.admin, {
        access_token: "notion-access-5",
        refresh_token: "notion-refresh-5",
        workspace_id: "ws-5",
        workspace_name: "Acme ops",
      });
      const ref = { tenantId: t.tenantId, connectionId: completed.connection.id };
      const vault = { tenantId: t.tenantId, ownerType: "connection" as const, ownerId: completed.connection.id };

      // The provider refuses the old token after a reconnect stored a new one.
      tokenResponse = async () => {
        await putCredential({ ...vault, secret: { refreshToken: "notion-refresh-6" } });
        return { status: 400, body: { error: "invalid_grant" } };
      };
      await expect(provider.getAccessToken(ref, { forceRefresh: true })).rejects.toMatchObject({
        code: "token_refresh_failed",
      });
      expect(await prisma.connection.findUniqueOrThrow({ where: { id: ref.connectionId } })).toMatchObject({
        status: "ACTIVE",
        lastError: null,
      });

      // NEGATIVE: refused while the vault still holds that token: the grant is gone.
      tokenResponse = () => ({ status: 400, body: { error: "invalid_grant" } });
      await expect(provider.getAccessToken(ref, { forceRefresh: true })).rejects.toMatchObject({
        code: "invalid_grant",
      });
      expect(await prisma.connection.findUniqueOrThrow({ where: { id: ref.connectionId } })).toMatchObject({
        status: "ERROR",
        lastError: "invalid_grant",
      });
    });

    it("NEGATIVE: a client the provider refuses on refresh is client_rejected, and the connection stays ACTIVE", async () => {
      const { completed } = await connect(t.userIds.admin, {
        access_token: "notion-access-7",
        refresh_token: "notion-refresh-7",
        workspace_id: "ws-7",
        workspace_name: "Acme legal",
      });
      const ref = { tenantId: t.tenantId, connectionId: completed.connection.id };
      tokenResponse = () => ({
        status: 401,
        body: { error: "invalid_client", error_description: "provider text that must not reach the agent" },
      });
      const failure = provider.getAccessToken(ref, { forceRefresh: true });
      await expect(failure).rejects.toMatchObject({ code: "client_rejected" });
      await expect(failure).rejects.toSatisfy(
        (thrown) => thrown instanceof Error && !thrown.message.includes("provider text"),
      );
      // Fixing the setup brings it back: nothing to reconnect.
      expect(await prisma.connection.findUniqueOrThrow({ where: { id: ref.connectionId } })).toMatchObject({
        status: "ACTIVE",
        lastError: null,
      });
    });

    it("marks a token issued to another app (the setup moved to a new app) ERROR, so the user reconnects", async () => {
      const { completed } = await connect(t.userIds.admin, {
        access_token: "notion-access-8",
        refresh_token: "notion-refresh-8",
        workspace_id: "ws-8",
        workspace_name: "Acme sales",
      });
      const ref = { tenantId: t.tenantId, connectionId: completed.connection.id };
      tokenResponse = () => ({
        status: 400,
        body: { error: "unauthorized_client", error_description: "Unauthorized" },
      });
      await expect(provider.getAccessToken(ref, { forceRefresh: true })).rejects.toMatchObject({
        code: "client_changed",
      });
      expect(await prisma.connection.findUniqueOrThrow({ where: { id: ref.connectionId } })).toMatchObject({
        status: "ERROR",
        lastError: "unauthorized_client",
      });
    });

    it("NEGATIVE: a token endpoint that refuses the client names it invalid_client, and nothing is stored", async () => {
      const before = await prisma.connection.count({ where: { tenantId: t.tenantId } });
      tokenResponse = () => ({ status: 401, body: { error: "invalid_client" } });
      const url = new URL(await provider.start({ tenantId: t.tenantId, userId: t.userIds.viewer }));
      await expect(
        provider.complete({
          tenantId: t.tenantId,
          userId: t.userIds.viewer,
          query: { code: "any-code", state: url.searchParams.get("state")! },
          boundState: url.searchParams.get("state")!,
        }),
      ).rejects.toSatisfy((thrown) => thrown instanceof OAuth2AuthorizationError && thrown.code === "invalid_client");
      expect(await prisma.connection.count({ where: { tenantId: t.tenantId } })).toBe(before);
    });

    it("NEGATIVE: a callback error is refused with the provider's own code, and nothing is stored", async () => {
      const before = await prisma.connection.count({ where: { tenantId: t.tenantId } });
      for (const [error, code] of [
        ["access_denied", "access_denied"],
        ["server_error", "notionlike_error"],
        ["redirect_uri_mismatch", "redirect_uri_mismatch"],
        ["invalid_client", "invalid_client"],
      ] as const) {
        const url = new URL(await provider.start({ tenantId: t.tenantId, userId: t.userIds.viewer }));
        await expect(
          provider.complete({
            tenantId: t.tenantId,
            userId: t.userIds.viewer,
            query: { error, state: url.searchParams.get("state")! },
            boundState: url.searchParams.get("state")!,
          }),
        ).rejects.toSatisfy((thrown) => thrown instanceof OAuth2AuthorizationError && thrown.code === code);
      }
      expect(await prisma.connection.count({ where: { tenantId: t.tenantId } })).toBe(before);
    });
  },
);
