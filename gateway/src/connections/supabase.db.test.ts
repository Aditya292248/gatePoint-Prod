// Supabase as a connect provider, on the OAuth 2.0 helper, against a local stand-in for its OAuth
// and Management API endpoints: no scope parameter (Supabase sets scopes on the app), PKCE, HTTP
// Basic at the token endpoint, the granted scopes from the token response, the organization from the
// granted projects, and a JSON revoke of the refresh token on disconnect.
//
// Negative cases: a token response without `scope` (nothing granted) and a grant with no project are
// refused with nothing stored; the client is not configured until both values are set.
import { randomBytes } from "crypto";
import { createServer, type IncomingMessage, type Server } from "http";
import type { AddressInfo } from "net";
import { SUPABASE_SCOPES } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

interface Recorded {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: string;
}

const recorded: Recorded[] = [];
let tokenStatus = 200;
let tokenBody: Record<string, unknown> = {};
let projects: unknown[] = [];

const server: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  recorded.push({
    method: req.method ?? "",
    path: req.url ?? "",
    headers: req.headers,
    body: Buffer.concat(chunks).toString(),
  });
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  if (req.url === "/v1/oauth/token") return send(tokenStatus, tokenBody);
  if (req.url === "/v1/oauth/revoke") return send(204, undefined);
  if (req.url === "/v1/projects") return send(200, projects);
  // An OAuth app's token cannot read the profile (the endpoint has no OAuth scope): the connect must
  // not depend on it.
  if (req.url === "/v1/profile") return send(401, { message: "Unauthorized" });
  return send(404, { message: "Not found" });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { createOAuth2Provider, OAuth2AuthorizationError } = await import("./oauth2");
const { identifySupabaseAccount, supabaseClient, supabaseDefinition, supabaseEndpoints, SUPABASE_CALLBACK_PATH } =
  await import("./supabase");
const { PROVIDER_SETUPS } = await import("../providers/setup");
const { CONNECT_PROVIDER_REGISTRY } = await import("./providers");
const { createLogger } = await import("../lib/logger");

const endpoints = supabaseEndpoints(`${base}/`);
const CLIENT = supabaseClient(
  { clientId: "6f1c2b9e-0000-4000-8000-00000000c1d0", clientSecret: "sb-client-secret" },
  "https://gatepoint.example",
  endpoints,
  {},
)!;
const provider = createOAuth2Provider(
  supabaseDefinition(
    () => endpoints,
    () => CLIENT,
  ),
);
const ALL_SCOPES = Object.values(SUPABASE_SCOPES);
const log = createLogger({ level: "silent" });

describe("Supabase provider wiring", () => {
  it("builds its client from both values, with the callback under PUBLIC_BASE_URL", () => {
    expect(supabaseClient(null, "https://g.example", endpoints, {})).toBeNull();
    expect(supabaseClient({ clientId: "x" }, "https://g.example", endpoints, {})).toBeNull();
    expect(CLIENT).toEqual({
      clientId: "6f1c2b9e-0000-4000-8000-00000000c1d0",
      clientSecret: "sb-client-secret",
      redirectUri: `https://gatepoint.example${SUPABASE_CALLBACK_PATH}`,
      authUrl: `${base}/v1/oauth/authorize`,
      tokenUrl: `${base}/v1/oauth/token`,
    });
  });

  it("is a registry provider with a dashboard setup block", () => {
    expect(CONNECT_PROVIDER_REGISTRY.supabase?.setup).toBe(PROVIDER_SETUPS.supabase);
    expect(PROVIDER_SETUPS.supabase.callbackPaths).toEqual([SUPABASE_CALLBACK_PATH]);
    expect(PROVIDER_SETUPS.supabase.purpose).toMatch(/service_role key must never be given to an agent/);
    expect(
      CONNECT_PROVIDER_REGISTRY.supabase?.apiUrl?.({ supabase: { apiUrl: "https://supabase.test" } } as never),
    ).toBe("https://supabase.test");
  });
});

describe("identifySupabaseAccount: the organization from the granted projects, never the profile", () => {
  const ALL = ["projects:read", "database:read", "database:write", "environment:read"];
  const answer = (status: number, body: unknown, grant: { grantedScopes?: string[]; projectRefs?: unknown } = {}) => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return {
      calls,
      identify: () => identifySupabaseAccount("token", { apiUrl: "https://sb.test", fetch: fetchImpl, ...grant }),
    };
  };
  const project = (extra: Record<string, unknown>) => ({ ref: "acmeprodprojectref01", name: "Acme", ...extra });

  it("reads only GET /v1/projects, and labels the connection with the organization", async () => {
    const { calls, identify } = answer(200, [project({ organization_slug: "Acme-Corp" })]);
    await expect(identify()).resolves.toEqual({ externalAccountId: "acme-corp", externalEmail: "acme-corp" });
    expect(calls).toEqual(["https://sb.test/v1/projects"]);
  });

  it("skips a project that names no organization, and uses the deprecated organization_id only without any slug", async () => {
    await expect(
      answer(200, [
        project({ organization_slug: null }),
        project({ organization_slug: "acme" }),
        { odd: true },
      ]).identify(),
    ).resolves.toMatchObject({ externalAccountId: "acme" });
    await expect(answer(200, [project({ organization_id: "ORG123" })]).identify()).resolves.toMatchObject({
      externalAccountId: "org123",
    });
  });

  it.each([
    ["an error status", 500, { message: "Internal error" }, /HTTP 500 to GET \/v1\/projects: "Internal error"/],
    ["an answer that is not JSON", 200, "<html>", /not JSON/],
    ["an answer that is not a list", 200, { projects: [] }, /not a list \(it is an object with projects\)/],
    ["no project", 200, [], /holds no project/],
    ["no organization anywhere", 200, [project({})], /None of the 1 projects/],
  ])("NEGATIVE: refuses %s, saying what Supabase answered", async (_name, status, body, reason) => {
    const error = await answer(status, body)
      .identify()
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OAuth2AuthorizationError);
    expect(error).toMatchObject({ code: "account_lookup_failed", message: expect.stringMatching(reason) });
  });

  it("NEGATIVE: refuses a grant without projects:read before any call, naming what it holds", async () => {
    const { calls, identify } = answer(200, [project({ organization_slug: "acme" })], {
      grantedScopes: ["database:read", "database:write"],
      projectRefs: ["acmeprodprojectref01"],
    });
    const error = await identify().catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: "required_scope_missing",
      message: expect.stringMatching(/lacks projects:read.*scopes: database:read database:write; it covers 1 project/),
    });
    expect(calls).toEqual([]);
  });

  it("NEGATIVE: refuses Supabase's 403 as a missing scope, with Supabase's own message and the grant", async () => {
    const said = "Your account does not have the necessary privileges to access this endpoint.";
    const error = await answer(403, { message: said }, { grantedScopes: ALL, projectRefs: null })
      .identify()
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "required_scope_missing" });
    expect((error as Error).message).toContain(`HTTP 403 to GET /v1/projects: "${said}"`);
    expect((error as Error).message).toContain(`scopes: ${ALL.join(" ")}; it covers all projects`);
    expect((error as Error).message).not.toContain("token");
  });
});

describe.skipIf(!databaseUrl)("Supabase on the OAuth 2.0 helper (real database, local Supabase stand-in)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "supabase-oauth");
  }, 60_000);

  afterAll(async () => {
    if (prisma) await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    recorded.length = 0;
    tokenStatus = 200;
    projects = [{ ref: "acmeprodprojectref01", name: "Acme", organization_slug: "Acme-Corp" }];
    tokenBody = {
      access_token: "sb-access-1",
      refresh_token: "sb-refresh-1",
      expires_in: 3600,
      token_type: "Bearer",
      scope: ALL_SCOPES.join(" "),
      project_refs: null,
    };
  });

  async function connect(userId: string) {
    const url = new URL(await provider.start({ tenantId: t.tenantId, userId, connectorId: "supabase" }));
    const state = url.searchParams.get("state")!;
    return {
      url,
      // By default the callback comes from the browser that started the connect, which holds
      // the state /start bound to it; null is a browser that holds none.
      completed: (boundState: string | null = state) =>
        provider.complete({
          tenantId: t.tenantId,
          userId,
          query: { code: "the-code", state },
          boundState: boundState ?? undefined,
        }),
    };
  }

  it("asks without a scope parameter, with PKCE", async () => {
    const { url } = await connect(t.userIds.viewer);
    expect(url.origin + url.pathname).toBe(`${base}/v1/oauth/authorize`);
    expect(url.searchParams.has("scope")).toBe(false);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT.clientId,
      redirect_uri: CLIENT.redirectUri,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: expect.any(String),
    });
  });

  it("exchanges with Basic auth, and stores the organization and the granted scopes, though the profile is unavailable", async () => {
    const { completed } = await connect(t.userIds.admin);
    await completed();
    const exchange = recorded.find((request) => request.path === "/v1/oauth/token")!;
    expect(exchange.headers.authorization).toBe(
      `Basic ${Buffer.from(`${CLIENT.clientId}:${CLIENT.clientSecret}`).toString("base64")}`,
    );
    expect(Object.fromEntries(new URLSearchParams(exchange.body))).toMatchObject({
      grant_type: "authorization_code",
      code: "the-code",
      code_verifier: expect.any(String),
    });
    const row = await prisma.connection.findFirstOrThrow({
      where: { tenantId: t.tenantId, userId: t.userIds.admin, connectorId: "supabase" },
    });
    expect(row).toMatchObject({
      externalAccountId: "acme-corp",
      externalEmail: "acme-corp",
      status: "ACTIVE",
    });
    expect([...row.grantedScopes].sort()).toEqual([...ALL_SCOPES].sort());
    // Only the vault holds tokens.
    expect(JSON.stringify(row)).not.toContain("sb-refresh-1");
    expect(JSON.stringify(row)).not.toContain("sb-access-1");
  });

  it("NEGATIVE: refuses a grant with no scopes as lacking projects:read, storing nothing", async () => {
    delete tokenBody.scope;
    const { completed } = await connect(t.userIds.reviewer);
    await expect(completed()).rejects.toMatchObject({ code: "required_scope_missing" });
    // Refused before asking Supabase anything with the token.
    expect(recorded.some((request) => request.path === "/v1/projects")).toBe(false);
    expect(await prisma.connection.count({ where: { tenantId: t.tenantId, userId: t.userIds.reviewer } })).toBe(
      await prisma.connection.count({
        where: { tenantId: t.tenantId, userId: t.userIds.reviewer, NOT: { connectorId: "supabase" } },
      }),
    );
  });

  it("NEGATIVE: refuses a callback from a browser that didn't start the connect, before any exchange", async () => {
    const { completed } = await connect(t.userIds.reviewer);
    recorded.length = 0;
    await expect(completed(null)).rejects.toMatchObject({ code: "invalid_state" });
    expect(recorded.some((request) => request.path === "/v1/oauth/token")).toBe(false);
  });

  it("NEGATIVE: refuses a grant that holds no project", async () => {
    projects = [];
    const { completed } = await connect(t.userIds.reviewer);
    const error = await completed().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OAuth2AuthorizationError);
    expect(error).toMatchObject({ code: "account_lookup_failed" });
  });

  it("marks the connection ERROR when Supabase answers a refresh with 404, the answer for a refresh token it no longer knows", async () => {
    const { completed } = await connect(t.userIds.reviewer);
    const { connection } = await completed();
    const ref = { tenantId: t.tenantId, connectionId: connection.id };

    // NEGATIVE: a server error is passing, and leaves the connection ACTIVE.
    tokenStatus = 500;
    tokenBody = { message: "Internal server error" };
    await expect(provider.getAccessToken(ref, { forceRefresh: true })).rejects.toMatchObject({
      code: "token_refresh_failed",
    });
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: connection.id } })).toMatchObject({
      status: "ACTIVE",
    });

    tokenStatus = 404;
    tokenBody = { message: "Refresh token not found" };
    await expect(provider.getAccessToken(ref, { forceRefresh: true })).rejects.toMatchObject({
      code: "invalid_grant",
    });
    expect(await prisma.connection.findUniqueOrThrow({ where: { id: connection.id } })).toMatchObject({
      status: "ERROR",
      lastError: "invalid_grant: Refresh token not found",
    });
  });

  it("revokes the refresh token with a JSON body on disconnect", async () => {
    const { completed } = await connect(t.userIds.viewer);
    await completed();
    const row = await prisma.connection.findFirstOrThrow({
      where: { tenantId: t.tenantId, userId: t.userIds.viewer, connectorId: "supabase" },
    });
    recorded.length = 0;
    await expect(provider.revoke(row, log, { revokedByUserId: t.userIds.viewer })).resolves.toEqual({
      upstreamRevoked: true,
    });
    const revoke = recorded.find((request) => request.path === "/v1/oauth/revoke")!;
    expect(revoke.method).toBe("POST");
    expect(JSON.parse(revoke.body)).toEqual({
      client_id: CLIENT.clientId,
      client_secret: CLIENT.clientSecret,
      refresh_token: "sb-refresh-1",
    });
  });
});
