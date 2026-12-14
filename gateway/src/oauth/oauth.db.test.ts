// The MCP OAuth 2.1 authorization server end to end: createApp() on a real port, a real Postgres,
// the real MCP SDK client (discovery, DCR, PKCE, token exchange) for the main flow, raw HTTP for
// everything else, and a local HTTP server that serves Client ID Metadata Documents.
//
// Negative cases: PKCE missing or "plain"; a wrong code_verifier; a reused code (which also
// revokes the tokens issued from it); an unregistered redirect_uri at /authorize and a different
// one at /token; a missing or wrong resource at /authorize, at /token and at /mcp; an expired
// access token; a reused refresh token (which revokes the family); a DCR client without its
// secret; a non-https redirect_uri at /register; CIMD URLs that are http, private (IP literal or
// a name resolving to loopback), oversized, redirecting or whose document names another
// client_id; the consent API without a session (401), without CSRF (403) and for another
// tenant's or user's request (404); a grant revoked in the dashboard; rate limits; and no
// token, code or secret in the logs. The consent screen never reports a newer broken Gmail
// connection over the ACTIVE one calls use, nor misses a rule from a broader policy.
import { createHash, randomBytes } from "crypto";
import http, { type Server as HttpServer } from "http";
import type { AddressInfo } from "net";
import express from "express";
import { commitFile, GITHUB_PERMISSIONS, GMAIL_SCOPES, presetCondition } from "@gatepoint/connectors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

// A Client ID Metadata Document host: path -> response. Counts fetches to check the cache.
type CimdResponse = { status?: number; body: string; headers?: Record<string, string> };
const cimdDocs = new Map<string, CimdResponse>();
let cimdFetches = 0;

function listen(server: HttpServer): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}

const databaseUrl = useTestDatabase();
// No Google OAuth client (empty, so a local gateway/.env cannot bring one back): the consent
// screen reports that Gmail cannot be connected on this server.
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";

// Started before the app is imported: the gateway's PUBLIC_BASE_URL is its own port, and the
// CIMD host must be in OAUTH_CIMD_DEV_ALLOW_HOSTS.
const cimdServer = http.createServer((req, res) => {
  cimdFetches++;
  const doc = cimdDocs.get(req.url ?? "");
  if (!doc) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(doc.status ?? 200, { "Content-Type": "application/json", ...doc.headers });
  res.end(doc.body);
});
const gatewayServer = http.createServer();
const [cimdPort, gatewayPort] = databaseUrl ? await Promise.all([listen(cimdServer), listen(gatewayServer)]) : [0, 0];

const BASE = `http://127.0.0.1:${gatewayPort}`;
const RESOURCE = `${BASE}/mcp`;
const CIMD_BASE = `http://127.0.0.1:${cimdPort}`;
const WEB_APP_URL = "http://web.example.test";

process.env.CONNECTOR_MODE = "fake";
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.PUBLIC_BASE_URL = BASE;
process.env.OAUTH_CIMD_DEV_ALLOW_HOSTS = `127.0.0.1:${cimdPort}`;
process.env.RATE_LIMIT_OAUTH_PER_MIN = "10000";

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { createOAuthServer } = await import("./router");
const { getConfig } = await import("../config");

const ALL_GMAIL_SCOPES = [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send];
const CSRF = "test-csrf-token-value";
const REDIRECT = "https://client.example.test/oauth/callback";
const OTHER_REDIRECT = "https://client.example.test/oauth/other";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

describe.skipIf(!databaseUrl)("OAuth authorization server (real database, real MCP client)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;

  // Everything the gateway logs, and every secret it hands out, to check none reaches the log.
  const logLines: string[] = [];
  const secrets: string[] = [];
  // Every DCR client registered here (OAuth clients are not tenant rows), for cleanup.
  const clientIds: string[] = [];
  const logger = createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } });
  const app = createApp({ logger });
  gatewayServer.on("request", app);

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "oauth");
    other = await seedTenant(prisma, "oauth-other");
    secrets.push(t.grantToken, other.grantToken);
    await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "google",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: ALL_GMAIL_SCOPES,
      },
    });
    // A tenant-wide connector rule, so a new MCP client agent gets tools (no tier seeding yet).
    const identifier = `oauth-allow-${randomBytes(4).toString("hex")}`;
    await prisma.policy.create({
      data: {
        tenantId: t.tenantId,
        agentId: null,
        policyIdentifier: identifier,
        version: 1,
        name: identifier,
        schemaVersion: "2024-05-01",
        policyJson: {
          policy_id: identifier,
          schema_version: "2024-05-01",
          name: identifier,
          scope: { tenant_id: t.tenantId, agent_id: "*", tool_id: "*" },
          default_effect: "allow",
          rules: [],
        },
      },
    });
  }, 60_000);

  afterAll(async () => {
    await Promise.all([
      new Promise((resolve) => gatewayServer.close(resolve)),
      new Promise((resolve) => cimdServer.close(resolve)),
    ]);
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId].filter(Boolean));
      await prisma.oAuthClient.deleteMany({
        where: { OR: [{ clientId: { in: clientIds } }, { clientId: { startsWith: CIMD_BASE } }] },
      });
      await prisma.$disconnect();
    }
  });

  // ---- helpers -------------------------------------------------------------------------------

  async function register(metadata: Record<string, unknown>) {
    const response = await request(app).post("/register").send(metadata);
    if (response.body.client_id) clientIds.push(response.body.client_id);
    if (response.body.client_secret) secrets.push(response.body.client_secret);
    return response;
  }

  async function registerPublicClient(redirectUris = [REDIRECT]): Promise<string> {
    const response = await register({
      client_name: "Test client",
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "none",
    });
    expect(response.status).toBe(201);
    return response.body.client_id as string;
  }

  function authorize(params: Record<string, string | undefined>) {
    const query = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
    return request(app).get("/authorize").query(query);
  }

  const cookieFor = (sessionToken: string) => `gp_session=${sessionToken}; gp_csrf=${CSRF}`;

  function consentGet(requestId: string, sessionToken = t.tokens.admin) {
    return request(app).get(`/v1/oauth/consent/${requestId}`).set("Cookie", cookieFor(sessionToken));
  }

  function consentPost(requestId: string, decision: "approve" | "deny", sessionToken = t.tokens.admin) {
    return request(app)
      .post(`/v1/oauth/consent/${requestId}`)
      .set("Cookie", cookieFor(sessionToken))
      .set("X-CSRF-Token", CSRF)
      .send({ decision });
  }

  /** The consent request id from /authorize's redirect, asserting it went to the consent screen. */
  function requestIdFrom(location: string | undefined): string {
    expect(location).toBeDefined();
    const url = new URL(location!);
    expect(`${url.origin}${url.pathname}`).toBe(`${WEB_APP_URL}/connect/consent`);
    return url.searchParams.get("request")!;
  }

  function redirectParams(location: string | undefined): URLSearchParams {
    expect(location).toBeDefined();
    return new URL(location!).searchParams;
  }

  /** /authorize, then approve on the consent API as the given user: returns the code. */
  async function approvedCode(options: {
    clientId: string;
    redirectUri?: string;
    challenge: string;
    state?: string;
    sessionToken?: string;
  }): Promise<string> {
    const response = await authorize({
      response_type: "code",
      client_id: options.clientId,
      redirect_uri: options.redirectUri ?? REDIRECT,
      code_challenge: options.challenge,
      code_challenge_method: "S256",
      state: options.state ?? "state-123",
      resource: RESOURCE,
    });
    expect(response.status).toBe(302);
    const requestId = requestIdFrom(response.headers.location);
    const decided = await consentPost(requestId, "approve", options.sessionToken);
    expect(decided.status).toBe(200);
    const params = new URL(decided.body.redirect_to).searchParams;
    expect(params.get("state")).toBe(options.state ?? "state-123");
    const code = params.get("code")!;
    secrets.push(code);
    return code;
  }

  function token(form: Record<string, string | undefined>) {
    const body = Object.fromEntries(Object.entries(form).filter(([, value]) => value !== undefined)) as Record<
      string,
      string
    >;
    return request(app).post("/token").type("form").send(body);
  }

  async function exchange(clientId: string, code: string, verifier: string, extra: Record<string, string> = {}) {
    const response = await token({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      resource: RESOURCE,
      ...extra,
    });
    if (response.body.access_token) secrets.push(response.body.access_token, response.body.refresh_token);
    return response;
  }

  /** A public client with a fresh access and refresh token. */
  async function issuedTokens() {
    const clientId = await registerPublicClient();
    const { verifier, challenge } = pkce();
    const code = await approvedCode({ clientId, challenge });
    const response = await exchange(clientId, code, verifier);
    expect(response.status).toBe(200);
    return {
      clientId,
      accessToken: response.body.access_token as string,
      refreshToken: response.body.refresh_token as string,
    };
  }

  function refresh(clientId: string, refreshToken: string, extra: Record<string, string> = {}) {
    return token({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: refreshToken,
      resource: RESOURCE,
      ...extra,
    }).then((response) => {
      if (response.body.access_token) secrets.push(response.body.access_token, response.body.refresh_token);
      return response;
    });
  }

  /** POST /mcp initialize with a bearer token, to see the raw HTTP answer. */
  function mcpInitialize(bearer?: string) {
    return fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } },
      }),
    });
  }

  async function mcpTools(accessToken: string): Promise<string[]> {
    const client = new Client({ name: "oauth-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(RESOURCE), {
        requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      }),
    );
    try {
      return (await client.listTools()).tools.map((tool) => tool.name);
    } finally {
      await client.close();
    }
  }

  // ---- discovery -----------------------------------------------------------------------------

  describe("discovery", () => {
    it("serves protected resource metadata for /mcp at the path-suffixed and the root well-known URL", async () => {
      for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
        const response = await request(app).get(path);
        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          resource: RESOURCE,
          authorization_servers: [`${BASE}/`],
          bearer_methods_supported: ["header"],
          resource_name: "Gatepoint",
        });
        expect(response.headers["access-control-allow-origin"]).toBe("*");
      }
    });

    it("serves authorization server metadata with S256 only, DCR and CIMD", async () => {
      const response = await request(app)
        .get("/.well-known/oauth-authorization-server")
        .set("Origin", "https://claude.ai");
      expect(response.status).toBe(200);
      expect(response.headers["access-control-allow-origin"]).toBe("*");
      expect(response.body).toMatchObject({
        issuer: `${BASE}/`,
        authorization_endpoint: `${BASE}/authorize`,
        token_endpoint: `${BASE}/token`,
        registration_endpoint: `${BASE}/register`,
        revocation_endpoint: `${BASE}/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        client_id_metadata_document_supported: true,
      });
    });

    it("answers /mcp without a token with 401 and a resource_metadata challenge", async () => {
      const response = await mcpInitialize();
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain(
        `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
      );
      const withBadToken = await mcpInitialize(`gp_oat_${"x".repeat(43)}`);
      expect(withBadToken.status).toBe(401);
      expect(withBadToken.headers.get("www-authenticate")).toContain('error="invalid_token"');
      expect(withBadToken.headers.get("www-authenticate")).toContain("resource_metadata=");
    });
  });

  // ---- the full flow with the real MCP client -----------------------------------------------

  describe("the MCP SDK client: DCR, authorize, consent, token, tools/list", () => {
    class BrowserlessProvider implements OAuthClientProvider {
      authorizationUrl?: URL;
      private info?: OAuthClientInformationMixed;
      private savedTokens?: OAuthTokens;
      private verifier = "";
      readonly redirectUrl = "http://127.0.0.1:43123/callback";
      get clientMetadata(): OAuthClientMetadata {
        return {
          client_name: "Claude",
          redirect_uris: [this.redirectUrl],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "client_secret_post",
        };
      }
      clientInformation() {
        return this.info;
      }
      saveClientInformation(info: OAuthClientInformationMixed) {
        this.info = info;
        clientIds.push(info.client_id);
        if ("client_secret" in info && info.client_secret) secrets.push(info.client_secret);
      }
      tokens() {
        return this.savedTokens;
      }
      saveTokens(tokens: OAuthTokens) {
        this.savedTokens = tokens;
        secrets.push(tokens.access_token, ...(tokens.refresh_token ? [tokens.refresh_token] : []));
      }
      redirectToAuthorization(url: URL) {
        this.authorizationUrl = url;
      }
      saveCodeVerifier(verifier: string) {
        this.verifier = verifier;
      }
      codeVerifier() {
        return this.verifier;
      }
    }

    it("connects after the user approves, lists the permitted tools and calls one", async () => {
      const provider = new BrowserlessProvider();
      const first = new StreamableHTTPClientTransport(new URL(RESOURCE), { authProvider: provider });
      await expect(new Client({ name: "claude", version: "1" }).connect(first)).rejects.toBeInstanceOf(
        UnauthorizedError,
      );

      // The client registered itself (DCR) and sent the user to /authorize with PKCE and resource.
      const authorizationUrl = provider.authorizationUrl!;
      expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authorizationUrl.searchParams.get("resource")).toBe(RESOURCE);
      const clientId = authorizationUrl.searchParams.get("client_id")!;
      const stored = await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId } });
      expect(stored).toMatchObject({
        registration: "DYNAMIC",
        name: "Claude",
        tokenEndpointAuthMethod: "client_secret_post",
      });
      expect(stored.clientSecretHash).toMatch(/^[0-9a-f]{64}$/);

      // The browser: /authorize redirects to the consent screen, which reads and approves the request.
      const toConsent = await fetch(authorizationUrl, { redirect: "manual" });
      expect(toConsent.status).toBe(302);
      const requestId = requestIdFrom(toConsent.headers.get("location") ?? undefined);

      const details = await consentGet(requestId);
      expect(details.status).toBe(200);
      expect(details.headers["cache-control"]).toBe("no-store");
      expect(details.body).toMatchObject({
        client: {
          client_id: clientId,
          name: "Claude",
          registration: "dynamic",
          redirect_host: "127.0.0.1:43123",
          loopback_redirect: true,
        },
        workspace: { tenant_id: t.tenantId, name: t.tenantName },
        user: { id: t.userIds.admin },
        agent: { id: null, exists: false },
      });
      expect(details.body.connectors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            connector_id: "gmail",
            state: "connected",
            usable: true,
            account: "priya@acme.com",
          }),
          expect.objectContaining({ connector_id: "github", state: "not_connected", usable: false }),
        ]),
      );
      expect(details.body.agent.name).toMatch(/^Claude · /);
      expect(details.body.tools).toContainEqual(
        expect.objectContaining({
          name: "gmail_search_messages",
          connector_name: "Gmail",
          title: "Search email",
          risk_tier: "READ",
          default_effect: "allow",
          has_exceptions: false,
          blocked: false,
          available: true,
          availability: "available",
        }),
      );

      const approved = await consentPost(requestId, "approve");
      expect(approved.status).toBe(200);
      const callback = new URL(approved.body.redirect_to);
      expect(`${callback.origin}${callback.pathname}`).toBe(provider.redirectUrl);
      const code = callback.searchParams.get("code")!;
      secrets.push(code);

      await first.finishAuth(code);

      const client = new Client({ name: "claude", version: "1" });
      await client.connect(new StreamableHTTPClientTransport(new URL(RESOURCE), { authProvider: provider }));
      const { tools } = await client.listTools();
      // GitHub's tools are listed too, though the admin has not connected GitHub: it can be connected here.
      expect(tools.map((tool) => tool.name).filter((name) => !name.startsWith("github_"))).toEqual([
        "gmail_search_messages",
        "gmail_get_message",
        "gmail_create_draft",
        "gmail_forward",
        "gatepoint_await_approval",
      ]);
      const result = await client.callTool({ name: "gmail_search_messages", arguments: { query: "invoice" } });
      expect(result.isError).toBeFalsy();
      await client.close();

      // The authorization became an MCP_CLIENT agent with an OAuth grant, acting for the admin.
      const agent = await prisma.agent.findUniqueOrThrow({ where: { id: approved.body.agent_id } });
      expect(agent).toMatchObject({ tenantId: t.tenantId, kind: "MCP_CLIENT", oauthClientId: clientId });
      expect(agent.name).toMatch(/^Claude · /);
      const grant = await prisma.agentUserGrant.findUniqueOrThrow({ where: { id: approved.body.grant_id } });
      expect(grant).toMatchObject({
        userId: t.userIds.admin,
        agentId: agent.id,
        oauthClientId: clientId,
        tokenPrefix: null,
      });
      const toolCall = await prisma.toolCall.findFirstOrThrow({ where: { agentId: agent.id } });
      expect(toolCall).toMatchObject({
        userId: t.userIds.admin,
        actionId: "gmail.search_messages",
        status: "SUCCEEDED",
      });

      // Authorizing the same client again reuses the agent and the grant.
      const { verifier, challenge } = pkce();
      void verifier;
      const again = await authorize({
        response_type: "code",
        client_id: clientId,
        redirect_uri: provider.redirectUrl,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: RESOURCE,
      });
      const againId = requestIdFrom(again.headers.location);
      expect((await consentGet(againId)).body.agent).toMatchObject({ id: agent.id, exists: true });
      const reapproved = await consentPost(againId, "approve");
      expect(reapproved.body).toMatchObject({ agent_id: agent.id, grant_id: grant.id });
      secrets.push(new URL(reapproved.body.redirect_to).searchParams.get("code")!);

      // Audit entries are written fire-and-forget, so wait for them.
      await expect
        .poll(() =>
          prisma.auditLog.count({ where: { tenantId: t.tenantId, eventType: "oauth.authorization.approved" } }),
        )
        .toBeGreaterThanOrEqual(2);
      await expect
        .poll(async () =>
          (await prisma.auditLog.findMany({ where: { eventType: "oauth.client.registered" } })).some(
            (row) => (row.metadata as { clientId?: string }).clientId === clientId,
          ),
        )
        .toBe(true);
    });
  });

  // ---- client registration -------------------------------------------------------------------

  describe("Dynamic Client Registration", () => {
    it("refuses a non-https, non-loopback redirect_uri", async () => {
      const response = await register({ client_name: "Bad", redirect_uris: ["http://evil.example.com/cb"] });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_client_metadata");
    });

    it("refuses an unsupported token endpoint auth method", async () => {
      const response = await register({
        client_name: "Bad",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "private_key_jwt",
      });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_client_metadata");
    });

    it("requires a client_secret_post client's secret at /token", async () => {
      const registered = await register({ client_name: "Confidential", redirect_uris: [REDIRECT] });
      expect(registered.status).toBe(201);
      expect(registered.body).toMatchObject({
        token_endpoint_auth_method: "client_secret_post",
        client_secret_expires_at: 0,
      });
      const clientId = registered.body.client_id as string;
      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge });

      const missing = await exchange(clientId, code, verifier);
      expect(missing.status).toBe(401);
      expect(missing.body.error).toBe("invalid_client");
      const wrong = await exchange(clientId, code, verifier, { client_secret: "not-the-secret" });
      expect(wrong.status).toBe(401);

      const ok = await exchange(clientId, code, verifier, { client_secret: registered.body.client_secret });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    });
  });

  describe("Client ID Metadata Documents", () => {
    const docUrl = (name: string) => `${CIMD_BASE}/clients/${name}.json`;
    const serve = (name: string, doc: Record<string, unknown> | string, extra: Partial<CimdResponse> = {}) =>
      cimdDocs.set(`/clients/${name}.json`, { body: typeof doc === "string" ? doc : JSON.stringify(doc), ...extra });
    const validDoc = (name: string) => ({
      client_id: docUrl(name),
      client_name: "Metadata Client",
      client_uri: "https://client.example.test",
      logo_uri: "https://client.example.test/logo.png",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });

    function authorizeAs(clientId: string, redirectUri = REDIRECT) {
      return authorize({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: pkce().challenge,
        code_challenge_method: "S256",
        resource: RESOURCE,
      });
    }

    it("registers a client from its metadata document, caches it and issues tokens", async () => {
      serve("good", validDoc("good"), { headers: { "Cache-Control": "max-age=600" } });
      const clientId = docUrl("good");
      const before = cimdFetches;

      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge });
      const row = await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId } });
      expect(row).toMatchObject({
        registration: "METADATA_DOCUMENT",
        name: "Metadata Client",
        logoUri: "https://client.example.test/logo.png",
        tokenEndpointAuthMethod: "none",
        clientSecretHash: null,
      });
      expect(row.metadataExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 500_000);

      const tokens = await exchange(clientId, code, verifier);
      expect(tokens.status).toBe(200);
      expect(await mcpTools(tokens.body.access_token)).toContain("gmail_search_messages");
      // /authorize and /token both resolved the client; the document was fetched once.
      expect(cimdFetches - before).toBe(1);

      const details = await consentGet(requestIdFrom((await authorizeAs(clientId)).headers.location));
      expect(details.body.client).toMatchObject({
        registration: "metadata_document",
        name: "Metadata Client",
        client_id_host: `127.0.0.1:${cimdPort}`,
      });
    });

    it("accepts a document that also lists grant types Gatepoint does not offer, as Claude's does", async () => {
      // The shape of https://claude.ai/oauth/mcp-oauth-client-metadata ("Use Claude's published identity").
      serve("claude-like", {
        ...validDoc("claude-like"),
        grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      });
      const clientId = docUrl("claude-like");

      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge });
      const tokens = await exchange(clientId, code, verifier);
      expect(tokens.status).toBe(200);
      // Only the grants Gatepoint implements are kept for the client.
      const row = await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId } });
      expect((row.metadata as { grant_types: string[] }).grant_types).toEqual(["authorization_code", "refresh_token"]);
      const refreshed = await refresh(clientId, tokens.body.refresh_token);
      expect(refreshed.status).toBe(200);
    });

    it("registers a DCR client that also lists other grant types, and returns only the supported ones", async () => {
      const registered = await register({
        client_name: "Extra grants",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      });
      expect(registered.status).toBe(201);
      expect(registered.body.grant_types).toEqual(["authorization_code", "refresh_token"]);

      const refused = await register({
        client_name: "No code grant",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["client_credentials"],
      });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe("invalid_client_metadata");

      // An empty list asks for no grant at all (omitting grant_types means authorization_code).
      const empty = await register({
        client_name: "No grants",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: [],
      });
      expect(empty.status).toBe(400);
      expect(empty.body.error).toBe("invalid_client_metadata");
    });

    it("refuses a document whose grant types do not include authorization_code", async () => {
      serve("no-code-grant", { ...validDoc("no-code-grant"), grant_types: ["client_credentials"] });
      const response = await authorizeAs(docUrl("no-code-grant"));
      expect(response.status).toBe(400);
      expect(JSON.stringify(response.body)).toMatch(/authorization_code/);
      expect(await prisma.oAuthClient.findUnique({ where: { clientId: docUrl("no-code-grant") } })).toBeNull();
    });

    it("stops accepting a cached client once its document is gone", async () => {
      serve("removed", validDoc("removed"));
      const clientId = docUrl("removed");
      expect((await authorizeAs(clientId)).status).toBe(302);

      cimdDocs.delete("/clients/removed.json");
      await prisma.oAuthClient.update({
        where: { clientId },
        data: { metadataExpiresAt: new Date(Date.now() - 1000) },
      });
      const response = await authorizeAs(clientId);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_client");
    });

    it("refuses a redirect_uri the document does not list", async () => {
      serve("strict", validDoc("strict"));
      const response = await authorizeAs(docUrl("strict"), OTHER_REDIRECT);
      expect(response.status).toBe(400);
      expect(response.headers.location).toBeUndefined();
    });

    it.each([
      ["an http URL", "http://client.example.com/client.json", /https/],
      ["a private IP literal", "https://10.1.2.3/client.json", /non-public/],
      ["loopback on a port that is not allowlisted", `https://127.0.0.1:${cimdPort + 1}/client.json`, /non-public/],
      ["a name resolving to loopback", `https://localhost:${cimdPort}/clients/good.json`, /non-public/],
    ])("refuses %s without fetching it", async (_label, clientId, message) => {
      const before = cimdFetches;
      const response = await authorizeAs(clientId);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_client");
      expect(response.body.error_description).toMatch(message);
      expect(cimdFetches).toBe(before);
      expect(await prisma.oAuthClient.count({ where: { clientId } })).toBe(0);
    });

    it.each([
      [
        "an oversized document",
        "huge",
        () => serve("huge", { ...validDoc("huge"), padding: "x".repeat(70 * 1024) }),
        /larger than/,
      ],
      [
        "a redirect",
        "moved",
        () => serve("moved", "", { status: 302, headers: { Location: "http://169.254.169.254/" } }),
        /redirect/,
      ],
      ["a document for another client_id", "imposter", () => serve("imposter", validDoc("good")), /does not match/],
      [
        "a document with a secret",
        "secretive",
        () => serve("secretive", { ...validDoc("secretive"), client_secret: "x" }),
        /secret/,
      ],
      ["invalid JSON", "broken", () => serve("broken", "{not json"), /JSON/],
    ])("refuses %s", async (_label, name, setup, message) => {
      setup();
      const response = await authorizeAs(docUrl(name));
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_client");
      expect(response.body.error_description).toMatch(message);
      expect(await prisma.oAuthClient.count({ where: { clientId: docUrl(name) } })).toBe(0);
    });
  });

  // ---- /authorize ----------------------------------------------------------------------------

  describe("/authorize", () => {
    let clientId: string;
    beforeAll(async () => {
      clientId = await registerPublicClient([REDIRECT, OTHER_REDIRECT]);
    });

    const base = () => ({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
      state: "s-1",
      resource: RESOURCE,
    });

    // The SDK reads state only once the PKCE parameters pass its schema, so those two errors
    // come back without it.
    it.each([
      ["PKCE missing", { code_challenge: undefined, code_challenge_method: undefined }, "invalid_request", null],
      ["PKCE plain", { code_challenge_method: "plain" }, "invalid_request", null],
      ["resource missing", { resource: undefined }, "invalid_target", "s-1"],
      ["a resource that is not /mcp", { resource: `${BASE}/other` }, "invalid_target", "s-1"],
      ["another server's resource", { resource: "https://elsewhere.example.com/mcp" }, "invalid_target", "s-1"],
    ])("redirects back with an error for %s", async (_label, overrides, error, state) => {
      const before = await prisma.oAuthAuthorizationRequest.count();
      const response = await authorize({ ...base(), ...overrides });
      expect(response.status).toBe(302);
      const params = redirectParams(response.headers.location);
      expect(response.headers.location!.startsWith(REDIRECT)).toBe(true);
      expect(params.get("error")).toBe(error);
      expect(params.get("state")).toBe(state);
      expect(await prisma.oAuthAuthorizationRequest.count()).toBeLessThanOrEqual(before);
    });

    it("answers 400 (no redirect) for an unregistered redirect_uri or an unknown client", async () => {
      for (const overrides of [{ redirect_uri: "https://attacker.example.com/cb" }, { client_id: "no-such-client" }]) {
        const response = await authorize({ ...base(), ...overrides });
        expect(response.status).toBe(400);
        expect(response.headers.location).toBeUndefined();
      }
    });

    it("accepts the resource with a trailing slash and an uppercase host", async () => {
      const response = await authorize({ ...base(), resource: `HTTP://127.0.0.1:${gatewayPort}/mcp/` });
      expect(response.status).toBe(302);
      requestIdFrom(response.headers.location);
    });
  });

  // ---- consent API ---------------------------------------------------------------------------

  describe("consent API", () => {
    let clientId: string;
    beforeAll(async () => {
      clientId = await registerPublicClient();
    });

    async function pendingRequest(): Promise<string> {
      const response = await authorize({
        response_type: "code",
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_challenge: pkce().challenge,
        code_challenge_method: "S256",
        state: "deny-state",
        resource: RESOURCE,
      });
      return requestIdFrom(response.headers.location);
    }

    it("needs a session (401)", async () => {
      const requestId = await pendingRequest();
      expect((await request(app).get(`/v1/oauth/consent/${requestId}`)).status).toBe(401);
      expect((await request(app).post(`/v1/oauth/consent/${requestId}`).send({ decision: "approve" })).status).toBe(
        401,
      );
    });

    it("needs the CSRF header with the session cookie (403)", async () => {
      const requestId = await pendingRequest();
      const response = await request(app)
        .post(`/v1/oauth/consent/${requestId}`)
        .set("Cookie", cookieFor(t.tokens.admin))
        .send({ decision: "approve" });
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("csrf_failed");
      expect(
        (await prisma.oAuthAuthorizationRequest.findUniqueOrThrow({ where: { id: requestId } })).decidedAt,
      ).toBeNull();
    });

    it("lists hard-blocked tools as blocked, so the screen can say what the app can't do", async () => {
      // The other tenant has no connector policy: every action is denied whatever its arguments.
      const requestId = await pendingRequest();
      const details = await consentGet(requestId, other.tokens.admin);
      expect(details.status).toBe(200);
      expect(details.body.tools.length).toBeGreaterThan(0);
      for (const tool of details.body.tools) {
        expect(tool).toMatchObject({
          default_effect: "deny",
          blocked: true,
          has_exceptions: false,
          availability: "blocked",
        });
      }
      const gmail = details.body.connectors.find((c: { connector_id: string }) => c.connector_id === "gmail");
      expect(gmail).toMatchObject({
        state: "not_connected",
        usable: false,
        connect: { provider: "google", path: "/v1/connections/google/start", available: false },
      });
    });

    it("shows the Gmail connection a call would use, and exceptions from every applicable policy", async () => {
      const third = await seedTenant(prisma, "oauth-third");
      try {
        // An older ACTIVE connection and a newer one in ERROR: calls run through the ACTIVE one.
        await prisma.connection.create({
          data: {
            tenantId: third.tenantId,
            userId: third.userIds.admin,
            connectorId: "google",
            externalAccountId: `sub-active-${randomBytes(4).toString("hex")}`,
            externalEmail: "works@acme.com",
            grantedScopes: ALL_GMAIL_SCOPES,
            createdAt: new Date(Date.now() - 86_400_000),
          },
        });
        await prisma.connection.create({
          data: {
            tenantId: third.tenantId,
            userId: third.userIds.admin,
            connectorId: "google",
            externalAccountId: `sub-error-${randomBytes(4).toString("hex")}`,
            externalEmail: "broken@acme.com",
            grantedScopes: ALL_GMAIL_SCOPES,
            status: "ERROR",
          },
        });
        // Every tool: Ask me, with a rule that blocks some calls. Forward has its own Allow default,
        // which decides when no rule matches; the every-tool rule still applies to it.
        const policies: Array<{ id: string; tool: string; effect: string; rules: unknown[] }> = [
          {
            id: `third-all-${randomBytes(3).toString("hex")}`,
            tool: "*",
            effect: "require_approval",
            rules: [
              {
                id: "outside-no",
                phase: "request",
                match: [{ jsonpath: "$.to", operator: "contains", value: "outside" }],
                effect: "deny",
              },
            ],
          },
          { id: `third-forward-${randomBytes(3).toString("hex")}`, tool: "gmail.forward", effect: "allow", rules: [] },
        ];
        for (const policy of policies) {
          await prisma.policy.create({
            data: {
              tenantId: third.tenantId,
              agentId: null,
              toolId: policy.tool === "*" ? null : policy.tool,
              policyIdentifier: policy.id,
              version: 1,
              name: policy.id,
              schemaVersion: "2024-05-01",
              policyJson: {
                policy_id: policy.id,
                schema_version: "2024-05-01",
                name: policy.id,
                scope: { tenant_id: third.tenantId, agent_id: "*", tool_id: policy.tool },
                default_effect: policy.effect,
                rules: policy.rules,
              },
            },
          });
        }

        const requestId = await pendingRequest();
        const details = await consentGet(requestId, third.tokens.admin);
        expect(details.status).toBe(200);
        const gmail = details.body.connectors.find((c: { connector_id: string }) => c.connector_id === "gmail");
        expect(gmail).toMatchObject({ state: "connected", status: "ACTIVE", account: "works@acme.com" });
        const forward = details.body.tools.find((tool: { action_id: string }) => tool.action_id === "gmail.forward");
        expect(forward).toMatchObject({ default_effect: "allow", has_exceptions: true, blocked: false });
      } finally {
        await cleanupTenants(prisma, [third.tenantId]);
      }
    });

    it("lists the GitHub presets that narrow each tool, in plain words", async () => {
      const fourth = await seedTenant(prisma, "oauth-presets");
      try {
        const { seedGridDefaults } = await import("../policies/gridCells");
        await prisma.$transaction((tx) => seedGridDefaults(tx, fourth.tenantId));
        await prisma.connection.create({
          data: {
            tenantId: fourth.tenantId,
            userId: fourth.userIds.admin,
            connectorId: "github",
            externalAccountId: String(randomBytes(3).readUIntBE(0, 3)),
            externalEmail: "priya-acme",
            grantedScopes: Object.values(GITHUB_PERMISSIONS),
          },
        });
        // The All agents row applies to an agent the consent will create, so its presets show.
        const saved = await request(app)
          .put("/v1/dashboard/rules/*/github.commit_file")
          .set("X-Root-Admin-Token", fourth.tokens.admin)
          .send({
            effect: "ALLOW",
            conditions: [
              presetCondition(commitFile, "only_repos", { values: ["acme/web"] }),
              presetCondition(commitFile, "never_default_branch"),
              presetCondition(commitFile, "never_workflow_files"),
            ],
          });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);

        const details = await consentGet(await pendingRequest(), fourth.tokens.admin);
        expect(details.status).toBe(200);
        const byAction = (id: string) =>
          details.body.tools.find((tool: { action_id: string }) => tool.action_id === id);
        expect(byAction("github.commit_file")).toMatchObject({
          default_effect: "allow",
          has_exceptions: true,
          limits: [
            "Can only use acme/web",
            "Will ask you before committing to a default branch",
            "Will ask you before changing a GitHub Actions workflow",
          ],
        });
        // No presets on these: a seeded default cell has no rows, and a blocked tool says nothing more.
        expect(byAction("github.get_file")).toMatchObject({ limits: [] });
        expect(byAction("github.delete_branch")).toMatchObject({ blocked: true, limits: [] });
        expect(byAction("gmail.forward")).toMatchObject({ limits: [] });
      } finally {
        await cleanupTenants(prisma, [fourth.tenantId]);
      }
    });

    it("a GitHub-only user: GitHub is usable, Gmail optional, and approving gives the client GitHub tools", async () => {
      const ghOnly = await seedTenant(prisma, "oauth-github-only");
      try {
        const { seedGridDefaults } = await import("../policies/gridCells");
        await prisma.$transaction((tx) => seedGridDefaults(tx, ghOnly.tenantId));
        const connection = await prisma.connection.create({
          data: {
            tenantId: ghOnly.tenantId,
            userId: ghOnly.userIds.admin,
            connectorId: "github",
            externalAccountId: String(randomBytes(3).readUIntBE(0, 3)),
            externalEmail: "priya-acme",
            grantedScopes: Object.values(GITHUB_PERMISSIONS),
          },
        });
        const connectorOf = (body: { connectors: Array<{ connector_id: string }> }, id: string) =>
          body.connectors.find((connector) => connector.connector_id === id);
        const toolOf = (body: { tools: Array<{ action_id: string }> }, id: string) =>
          body.tools.find((tool) => tool.action_id === id);

        const details = await consentGet(await pendingRequest(), ghOnly.tokens.admin);
        expect(details.status).toBe(200);
        expect(connectorOf(details.body, "github")).toMatchObject({
          name: "GitHub",
          state: "connected",
          usable: true,
          status: "ACTIVE",
          account: "priya-acme",
          connect: { provider: "github", path: "/v1/connections/github/start" },
        });
        expect(connectorOf(details.body, "gmail")).toMatchObject({ state: "not_connected", usable: false });
        expect(toolOf(details.body, "github.get_file")).toMatchObject({ available: true, availability: "available" });
        expect(toolOf(details.body, "github.delete_branch")).toMatchObject({ blocked: true, availability: "blocked" });
        expect(toolOf(details.body, "gmail.search_messages")).toMatchObject({
          available: false,
          availability: "needs_connection",
        });

        // Approve and swap the code: the client sees GitHub's allowed and ask-first tools, and no Gmail.
        const ghClientId = await registerPublicClient();
        const { verifier, challenge } = pkce();
        const code = await approvedCode({ clientId: ghClientId, challenge, sessionToken: ghOnly.tokens.admin });
        const tokens = await exchange(ghClientId, code, verifier);
        expect(tokens.status).toBe(200);
        const tools = await mcpTools(tokens.body.access_token);
        expect(tools).toEqual(expect.arrayContaining(["github_get_file", "github_commit_file"]));
        expect(tools).not.toContain("github_delete_branch");
        expect(tools.filter((name) => name.startsWith("gmail_"))).toEqual([]);

        // Partial scopes: reading still works, writing contents needs a reconnect.
        await prisma.connection.update({
          where: { id: connection.id },
          data: { grantedScopes: [GITHUB_PERMISSIONS.metadataRead, GITHUB_PERMISSIONS.contentsRead] },
        });
        const partial = await consentGet(await pendingRequest(), ghOnly.tokens.admin);
        expect(connectorOf(partial.body, "github")).toMatchObject({ state: "partial", usable: true });
        expect(toolOf(partial.body, "github.get_file")).toMatchObject({ availability: "available" });
        expect(toolOf(partial.body, "github.commit_file")).toMatchObject({
          available: false,
          availability: "needs_scopes",
        });

        // Revoked: nothing is usable any more, and the screen asks for a reconnect.
        await prisma.connection.update({ where: { id: connection.id }, data: { status: "REVOKED" } });
        const revoked = await consentGet(await pendingRequest(), ghOnly.tokens.admin);
        expect(connectorOf(revoked.body, "github")).toMatchObject({
          state: "reconnect",
          usable: false,
          status: "REVOKED",
          account: "priya-acme",
        });
        expect(toolOf(revoked.body, "github.get_file")).toMatchObject({ availability: "needs_connection" });
      } finally {
        await cleanupTenants(prisma, [ghOnly.tenantId]);
      }
    });

    it("a user with no accounts: approving still issues the grant, and tools/list already has the tools of apps they can connect", async () => {
      const noAccounts = await seedTenant(prisma, "oauth-no-accounts");
      try {
        const { seedGridDefaults } = await import("../policies/gridCells");
        await prisma.$transaction((tx) => seedGridDefaults(tx, noAccounts.tenantId));

        const details = await consentGet(await pendingRequest(), noAccounts.tokens.admin);
        expect(details.status).toBe(200);
        const connectors = details.body.connectors as Array<{ usable: boolean }>;
        expect(connectors.length).toBeGreaterThan(0);
        expect(connectors.some((connector) => connector.usable)).toBe(false);

        // Connecting the client does not wait for an account: the code, grant and agent are issued.
        const noAccountsClientId = await registerPublicClient();
        const { verifier, challenge } = pkce();
        const code = await approvedCode({
          clientId: noAccountsClientId,
          challenge,
          sessionToken: noAccounts.tokens.admin,
        });
        const grant = await prisma.agentUserGrant.findFirst({
          where: { tenantId: noAccounts.tenantId, oauthClientId: noAccountsClientId, revokedAt: null },
        });
        expect(grant).not.toBeNull();
        const tokens = await exchange(noAccountsClientId, code, verifier);
        expect(tokens.status).toBe(200);

        // The client connects and lists its tools now, before any account is connected: clients such as
        // claude.ai fetch tools/list once, so connecting GitHub later must not need the app re-added.
        // Gmail's stay out, as no Google client is configured here.
        const tools = await mcpTools(tokens.body.access_token);
        expect(tools).toEqual(
          expect.arrayContaining(["github_get_file", "github_commit_file", "gatepoint_await_approval"]),
        );
        expect(tools).not.toContain("github_delete_branch");
        expect(tools.filter((name) => name.startsWith("gmail_"))).toEqual([]);

        // Calling one before connecting GitHub says where to connect it, and runs nothing.
        const client = new Client({ name: "oauth-test", version: "1.0.0" });
        await client.connect(
          new StreamableHTTPClientTransport(new URL(RESOURCE), {
            requestInit: { headers: { Authorization: `Bearer ${tokens.body.access_token}` } },
          }),
        );
        try {
          const result = (await client.callTool({ name: "github_list_repos", arguments: {} })) as CallToolResult;
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result.content)).toContain(`GitHub isn't connected for you yet.`);
          expect(JSON.stringify(result.content)).toContain(`${WEB_APP_URL}/connections`);
          expect(result.structuredContent).toMatchObject({ status: "connection_required", reason: "not_connected" });
        } finally {
          await client.close();
        }
        expect(
          await prisma.toolCall.count({ where: { tenantId: noAccounts.tenantId, actionId: "github.list_repos" } }),
        ).toBe(0);
      } finally {
        await cleanupTenants(prisma, [noAccounts.tenantId]);
      }
    });

    it("hides a request opened by someone else: another tenant or another user (404)", async () => {
      const requestId = await pendingRequest();
      expect((await consentGet(requestId)).status).toBe(200);

      for (const sessionToken of [other.tokens.admin, t.tokens.viewer]) {
        expect((await consentGet(requestId, sessionToken)).status).toBe(404);
        expect((await consentPost(requestId, "approve", sessionToken)).status).toBe(404);
      }
      expect((await consentGet("no-such-request")).status).toBe(404);
      expect(
        (await prisma.oAuthAuthorizationRequest.findUniqueOrThrow({ where: { id: requestId } })).decidedAt,
      ).toBeNull();
    });

    it("denies: redirects with access_denied and the state, issues no code, works once", async () => {
      const requestId = await pendingRequest();
      const denied = await consentPost(requestId, "deny");
      expect(denied.status).toBe(200);
      const params = new URL(denied.body.redirect_to).searchParams;
      expect(params.get("error")).toBe("access_denied");
      expect(params.get("state")).toBe("deny-state");
      expect(params.get("code")).toBeNull();
      expect((await consentPost(requestId, "approve")).status).toBe(409);
      await expect
        .poll(async () =>
          (
            await prisma.auditLog.findMany({ where: { tenantId: t.tenantId, eventType: "oauth.authorization.denied" } })
          ).some((row) => (row.metadata as { requestId?: string }).requestId === requestId),
        )
        .toBe(true);
    });

    it("refuses an expired request (410)", async () => {
      const requestId = await pendingRequest();
      // Move only this process's clock past the request's lifetime: a row expired in the database
      // could be swept by another test's /authorize meanwhile, which would answer 404 instead.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 15 * 60 * 1000 + 1000 });
      try {
        expect((await consentGet(requestId)).status).toBe(410);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // ---- /token: authorization_code ------------------------------------------------------------

  describe("/token authorization_code", () => {
    let clientId: string;
    beforeAll(async () => {
      clientId = await registerPublicClient([REDIRECT, OTHER_REDIRECT]);
    });

    it("refuses a wrong code_verifier", async () => {
      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge });
      const response = await exchange(clientId, code, pkce().verifier);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_grant");
      // The right verifier still works: a failed check does not burn the code.
      expect((await exchange(clientId, code, verifier)).status).toBe(200);
    });

    it("refuses a reused code and revokes the tokens issued from it", async () => {
      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge });
      const first = await exchange(clientId, code, verifier);
      expect(first.status).toBe(200);
      expect((await mcpInitialize(first.body.access_token)).status).toBe(200);

      const second = await exchange(clientId, code, verifier);
      expect(second.status).toBe(400);
      expect(second.body.error).toBe("invalid_grant");
      expect((await mcpInitialize(first.body.access_token)).status).toBe(401);
      expect((await refresh(clientId, first.body.refresh_token)).body.error).toBe("invalid_grant");
    });

    it("refuses a redirect_uri other than the authorization request's", async () => {
      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge });
      const response = await exchange(clientId, code, verifier, { redirect_uri: OTHER_REDIRECT });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_grant");
    });

    it.each([
      ["missing", undefined],
      ["for another server", "https://elsewhere.example.com/mcp"],
      ["for another path", `${BASE}/v1/policies`],
    ])("refuses a resource that is %s", async (_label, resource) => {
      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge });
      const response = await token({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        resource,
      });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_target");
    });

    it("refuses another client's code", async () => {
      const otherClient = await registerPublicClient();
      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge });
      const response = await exchange(otherClient, code, verifier);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_grant");
    });
  });

  // ---- access tokens at /mcp -----------------------------------------------------------------

  describe("access tokens at /mcp", () => {
    it("acts as the approving user's MCP client agent", async () => {
      const { accessToken } = await issuedTokens();
      expect(await mcpTools(accessToken)).toContain("gmail_forward");
      const row = await prisma.oAuthToken.findUniqueOrThrow({ where: { tokenHash: sha256(accessToken) } });
      expect(row).toMatchObject({ kind: "ACCESS", tenantId: t.tenantId, userId: t.userIds.admin, resource: RESOURCE });
      expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(3500_000);
    });

    it("refuses an expired access token", async () => {
      const { accessToken } = await issuedTokens();
      await prisma.oAuthToken.update({
        where: { tokenHash: sha256(accessToken) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const response = await mcpInitialize(accessToken);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    });

    it("refuses a token whose audience is not this /mcp", async () => {
      const { accessToken } = await issuedTokens();
      await prisma.oAuthToken.update({
        where: { tokenHash: sha256(accessToken) },
        data: { resource: "https://elsewhere.example.com/mcp" },
      });
      expect((await mcpInitialize(accessToken)).status).toBe(401);
    });

    it("stops working when the grant is revoked in the dashboard", async () => {
      const { accessToken, clientId, refreshToken } = await issuedTokens();
      const row = await prisma.oAuthToken.findUniqueOrThrow({ where: { tokenHash: sha256(accessToken) } });
      const revoked = await request(app)
        .delete(`/v1/dashboard/agents/${row.agentId}/grants/${row.grantId}`)
        .set("X-Root-Admin-Token", t.tokens.admin);
      expect(revoked.status).toBe(200);
      expect((await mcpInitialize(accessToken)).status).toBe(401);
      expect((await refresh(clientId, refreshToken)).body.error).toBe("invalid_grant");
    });

    it("stops working when the user leaves the workspace, and stays refused if they are added back", async () => {
      const { createPortalSession } = await import("../utils/session");
      const user = await prisma.portalUser.create({
        data: { email: `oauth-leaver-${randomBytes(4).toString("hex")}@example.test`, passwordHash: "x" },
      });
      const membership = await prisma.tenantMembership.create({
        data: { tenantId: t.tenantId, userId: user.id, role: "VIEWER" },
      });
      const { token: session } = await createPortalSession({ tenantId: t.tenantId, userId: user.id, role: "VIEWER" });
      const clientId = await registerPublicClient();
      const { verifier, challenge } = pkce();
      const code = await approvedCode({ clientId, challenge, sessionToken: session });
      const issued = await exchange(clientId, code, verifier);
      expect(issued.status).toBe(200);
      const accessToken = issued.body.access_token as string;
      const refreshToken = issued.body.refresh_token as string;
      expect((await mcpInitialize(accessToken)).status).toBe(200);

      await prisma.tenantMembership.delete({ where: { id: membership.id } });
      expect((await mcpInitialize(accessToken)).status).toBe(401);

      await prisma.tenantMembership.create({ data: { tenantId: t.tenantId, userId: user.id, role: "VIEWER" } });
      expect((await mcpInitialize(accessToken)).status).toBe(401);
      expect((await refresh(clientId, refreshToken)).body.error).toBe("invalid_grant");
      await prisma.portalUser.delete({ where: { id: user.id } });
    });

    it("keeps gp_agt_ grant tokens working beside OAuth tokens", async () => {
      expect((await mcpInitialize(t.grantToken)).status).toBe(200);
    });
  });

  // ---- /token: refresh_token -----------------------------------------------------------------

  describe("/token refresh_token", () => {
    it("rotates: a new pair works, and reusing the old refresh token revokes the whole family", async () => {
      const { clientId, accessToken, refreshToken } = await issuedTokens();

      const rotated = await refresh(clientId, refreshToken);
      expect(rotated.status).toBe(200);
      expect(rotated.body.refresh_token).not.toBe(refreshToken);
      expect(rotated.body.access_token).not.toBe(accessToken);
      expect((await mcpInitialize(rotated.body.access_token)).status).toBe(200);

      const reused = await refresh(clientId, refreshToken);
      expect(reused.status).toBe(400);
      expect(reused.body.error).toBe("invalid_grant");

      expect((await mcpInitialize(accessToken)).status).toBe(401);
      expect((await mcpInitialize(rotated.body.access_token)).status).toBe(401);
      expect((await refresh(clientId, rotated.body.refresh_token)).body.error).toBe("invalid_grant");

      const familyId = (await prisma.oAuthToken.findUniqueOrThrow({ where: { tokenHash: sha256(accessToken) } }))
        .familyId;
      await expect
        .poll(async () =>
          (
            await prisma.auditLog.findMany({ where: { tenantId: t.tenantId, eventType: "oauth.token_family.revoked" } })
          ).some((row) => (row.metadata as { familyId?: string }).familyId === familyId),
        )
        .toBe(true);
    });

    it("refuses a refresh for another resource, or by another client", async () => {
      const { clientId, refreshToken } = await issuedTokens();
      const wrongResource = await refresh(clientId, refreshToken, { resource: "https://elsewhere.example.com/mcp" });
      expect(wrongResource.body.error).toBe("invalid_target");
      const otherClient = await registerPublicClient();
      expect((await refresh(otherClient, refreshToken)).body.error).toBe("invalid_grant");
      // Neither attempt used up the token.
      expect((await refresh(clientId, refreshToken)).status).toBe(200);
    });

    it("refuses an expired refresh token", async () => {
      const { clientId, refreshToken } = await issuedTokens();
      await prisma.oAuthToken.update({
        where: { tokenHash: sha256(refreshToken) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect((await refresh(clientId, refreshToken)).body.error).toBe("invalid_grant");
    });
  });

  describe("/revoke", () => {
    it("revoking the refresh token ends the authorization", async () => {
      const { clientId, accessToken, refreshToken } = await issuedTokens();
      const response = await request(app)
        .post("/revoke")
        .type("form")
        .send({ client_id: clientId, token: refreshToken });
      expect(response.status).toBe(200);
      expect((await mcpInitialize(accessToken)).status).toBe(401);
      expect((await refresh(clientId, refreshToken)).body.error).toBe("invalid_grant");
    });

    it("ignores another client's token", async () => {
      const { accessToken } = await issuedTokens();
      const otherClient = await registerPublicClient();
      const response = await request(app)
        .post("/revoke")
        .type("form")
        .send({ client_id: otherClient, token: accessToken });
      expect(response.status).toBe(200);
      expect((await mcpInitialize(accessToken)).status).toBe(200);
    });
  });

  describe("rate limits", () => {
    it("limits /register, /token and /authorize per IP", async () => {
      const limited = express();
      limited.use(
        createOAuthServer({ config: { ...getConfig(), rateLimits: { oauthPerMinute: 2 } }, log: logger }).router,
      );
      for (const send of [
        () =>
          request(limited)
            .post("/register")
            .send({ redirect_uris: ["not a url"] }),
        () => request(limited).post("/token").type("form").send({ grant_type: "refresh_token" }),
        () => request(limited).get("/authorize"),
      ]) {
        await send();
        await send();
        const third = await send();
        expect(third.status).toBe(429);
        expect(third.body.error).toBe("too_many_requests");
      }
    });
  });

  // Last: everything above has run and logged.
  describe("logs", () => {
    it("never contain a token, code or client secret", () => {
      expect(secrets.length).toBeGreaterThan(20);
      const log = logLines.join("\n");
      expect(log.length).toBeGreaterThan(0);
      for (const secret of secrets) {
        expect(log).not.toContain(secret);
      }
    });
  });
});
