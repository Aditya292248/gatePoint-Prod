// Microsoft, Notion and Linear as connect providers: their clients from the provider's credentials,
// the account each one reads (Graph's /me and Linear's viewer against a local stand-in; Notion's from
// the token response), how granted scopes are read, and their place in the provider registry and the
// dashboard's Gateway setup, with the callback URL to register.
//
// Negative cases: no client until both values are set; a malformed or failed account answer is
// account_lookup_failed; Graph's URL prefix and OpenID scopes never reach the granted scopes.
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PROVIDER_SETUPS, providerSetup } from "../providers/setup";
import {
  identifyLinearAccount,
  LINEAR_CALLBACK_PATH,
  linearClient,
  linearDefinition,
  parseLinearTokens,
} from "./linear";
import {
  identifyMicrosoftAccount,
  MICROSOFT_CALLBACK_PATH,
  microsoftClient,
  microsoftDefinition,
  microsoftEndpoints,
  microsoftGrantedScopes,
} from "./microsoft";
import { identifyNotionAccount, NOTION_CALLBACK_PATH, notionClient, notionDefinition } from "./notion";
import { OAuth2AuthorizationError } from "./oauth2";
import { CONNECT_PROVIDER_REGISTRY } from "./providers";

let reply: { status: number; body: unknown } = { status: 200, body: {} };
const requests: Array<{ url: string; auth: string | undefined; body: string }> = [];
let server: Server;
let base = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      requests.push({ url: req.url ?? "", auth: req.headers.authorization, body });
      res.writeHead(reply.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("clients", () => {
  it("are null until both the client id and secret are set", () => {
    for (const client of [microsoftClient, notionClient, linearClient] as const) {
      expect(client(null, "https://gw.example")).toBeNull();
      expect(client({ clientId: "id", clientSecret: " " }, "https://gw.example")).toBeNull();
    }
  });

  it("use the callback under PUBLIC_BASE_URL", () => {
    const values = { clientId: "id", clientSecret: "secret" };
    expect(microsoftClient(values, "https://gw.example", microsoftEndpoints(), null)).toMatchObject({
      redirectUri: `https://gw.example${MICROSOFT_CALLBACK_PATH}`,
      authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    });
    expect(notionClient(values, "https://gw.example", null)).toMatchObject({
      redirectUri: `https://gw.example${NOTION_CALLBACK_PATH}`,
      revokeUrl: "https://api.notion.com/v1/oauth/revoke",
    });
    expect(linearClient(values, "https://gw.example", undefined, null)).toMatchObject({
      redirectUri: `https://gw.example${LINEAR_CALLBACK_PATH}`,
      authUrl: "https://linear.app/oauth/authorize",
    });
  });
});

describe("Microsoft", () => {
  it("reads the account from Graph's /me with the new token", async () => {
    reply = { status: 200, body: { id: "ms-1", mail: "Priya@Acme.com", userPrincipalName: "priya@acme.com" } };
    requests.length = 0;
    expect(await identifyMicrosoftAccount("token-1", { graphUrl: base })).toEqual({
      externalAccountId: "ms-1",
      externalEmail: "priya@acme.com",
    });
    expect(requests[0]).toMatchObject({ auth: "Bearer token-1" });
    expect(requests[0].url).toMatch(/^\/me\?/);
  });

  it("falls back to the user principal name, and refuses a malformed or failed answer", async () => {
    reply = { status: 200, body: { id: "ms-2", mail: null, userPrincipalName: "dan@acme.onmicrosoft.com" } };
    expect((await identifyMicrosoftAccount("t", { graphUrl: base })).externalEmail).toBe("dan@acme.onmicrosoft.com");
    reply = { status: 200, body: { mail: "x@acme.com" } };
    await expect(identifyMicrosoftAccount("t", { graphUrl: base })).rejects.toBeInstanceOf(OAuth2AuthorizationError);
    reply = { status: 401, body: {} };
    await expect(identifyMicrosoftAccount("t", { graphUrl: base })).rejects.toMatchObject({
      code: "account_lookup_failed",
    });
  });

  it("reads granted scopes without Graph's prefix or OpenID scopes, spelled like the actions", () => {
    expect(
      microsoftGrantedScopes("openid profile https://graph.microsoft.com/mail.read Calendars.Read User.Read email", [
        "Mail.Read",
        "Calendars.Read",
      ]),
    ).toEqual(["Mail.Read", "Calendars.Read", "User.Read"]);
    expect(microsoftGrantedScopes(undefined, ["Mail.Read"])).toEqual(["Mail.Read"]);
  });

  it("asks for a refresh token and the user's profile, with PKCE", () => {
    expect(microsoftDefinition()).toMatchObject({
      id: "microsoft",
      identityScopes: ["offline_access", "User.Read"],
      pkce: true,
      refreshToken: "required",
    });
  });
});

describe("Notion", () => {
  it("reads the workspace and user from the token response", () => {
    expect(
      identifyNotionAccount({
        workspace_id: "ws-1",
        workspace_name: "Acme",
        owner: { type: "user", user: { id: "u-1", person: { email: "Priya@acme.com" } } },
      }),
    ).toEqual({ externalAccountId: "ws-1:u-1", externalEmail: "priya@acme.com" });
    expect(identifyNotionAccount({ workspace_id: "ws-2", workspace_name: "Acme Eng" })).toEqual({
      externalAccountId: "ws-2",
      externalEmail: "acme eng",
    });
  });

  it("refuses a token response that names no workspace", () => {
    expect(() => identifyNotionAccount({ access_token: "x" })).toThrow(OAuth2AuthorizationError);
  });

  it("grants the three capabilities the actions use, over JSON with Basic auth", () => {
    const definition = notionDefinition();
    expect(definition.grantedScopes?.({ accessToken: "x", body: {} }, [])).toEqual([
      "read_content",
      "insert_content",
      "update_content",
    ]);
    expect(definition).toMatchObject({
      clientAuth: "basic",
      requestFormat: "json",
      authorizeParams: { owner: "user" },
    });
  });
});

describe("Linear", () => {
  it("reads scope as a list or a comma separated string", () => {
    expect(parseLinearTokens({ access_token: "a", scope: ["read", "write"] })?.scope).toBe("read write");
    expect(parseLinearTokens({ access_token: "a", scope: "read,issues:create" })?.scope).toBe("read issues:create");
    expect(parseLinearTokens({ access_token: "a", refresh_token: "r", expires_in: 86399 })).toMatchObject({
      refreshToken: "r",
      expiresInSeconds: 86399,
    });
    expect(parseLinearTokens({ error: "invalid_grant" })).toBeUndefined();
  });

  it("reads the user and workspace from the GraphQL API", async () => {
    reply = {
      status: 200,
      body: { data: { viewer: { id: "u-1", email: "Priya@acme.com", name: "Priya" }, organization: { id: "org-1" } } },
    };
    requests.length = 0;
    expect(await identifyLinearAccount("token-2", { graphqlUrl: `${base}/graphql` })).toEqual({
      externalAccountId: "org-1:u-1",
      externalEmail: "priya@acme.com",
    });
    expect(requests[0]).toMatchObject({ url: "/graphql", auth: "Bearer token-2" });
    reply = { status: 200, body: { errors: [{ message: "Authentication required" }] } };
    await expect(identifyLinearAccount("t", { graphqlUrl: `${base}/graphql` })).rejects.toMatchObject({
      code: "account_lookup_failed",
    });
  });

  it("joins scopes with commas", () => {
    expect(linearDefinition()).toMatchObject({ id: "linear", scopeSeparator: ",", pkce: true });
  });

  it("revokes on disconnect with a fresh access token as a Bearer header", async () => {
    const definition = linearDefinition({
      authUrl: `${base}/authorize`,
      tokenUrl: `${base}/token`,
      revokeUrl: `${base}/oauth/revoke`,
      graphqlUrl: `${base}/graphql`,
    });
    expect(definition.revokeToken?.with).toBe("access_token");
    reply = { status: 200, body: {} };
    requests.length = 0;
    expect(
      await definition.revokeToken!.revoke(
        "token-3",
        linearClient({ clientId: "id", clientSecret: "secret" }, "https://gw.example", undefined, null)!,
      ),
    ).toBe(true);
    expect(requests).toEqual([{ url: "/oauth/revoke", auth: "Bearer token-3", body: "" }]);
    reply = { status: 400, body: { error: "invalid_token" } };
    expect(
      await definition.revokeToken!.revoke(
        "gone",
        linearClient({ clientId: "id", clientSecret: "secret" }, "https://gw.example", undefined, null)!,
      ),
    ).toBe(false);
  });
});

describe("registry and Gateway setup", () => {
  it("lists each provider with a setup form and its callback path", () => {
    for (const [id, callback] of [
      ["microsoft", MICROSOFT_CALLBACK_PATH],
      ["notion", NOTION_CALLBACK_PATH],
      ["linear", LINEAR_CALLBACK_PATH],
    ] as const) {
      expect(CONNECT_PROVIDER_REGISTRY[id]?.oauth2?.definition.id).toBe(id);
      expect(CONNECT_PROVIDER_REGISTRY[id]?.setup).toBe(PROVIDER_SETUPS[id]);
      expect(providerSetup(id)?.callbackPaths).toEqual([callback]);
      expect(providerSetup(id)?.fields.map((field) => field.key)).toEqual(["clientId", "clientSecret"]);
    }
  });
});
