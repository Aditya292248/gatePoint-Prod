// HubSpot as a connect provider: its client from the provider's credentials, the account read from
// HubSpot's access-token metadata (against a local stand-in, no real network), and its place in the
// provider registry and the dashboard's Gateway setup.
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CONNECT_PROVIDER_REGISTRY } from "./providers";
import {
  HUBSPOT_CALLBACK_PATH,
  HUBSPOT_ENDPOINTS,
  hubspotClient,
  hubspotProvider,
  identifyHubSpotAccount,
  revokeHubSpotToken,
} from "./hubspot";
import { OAuth2AuthorizationError } from "./oauth2";
import { PROVIDER_SETUPS, providerSetup } from "../providers/setup";

let reply: { status: number; body: unknown } = { status: 200, body: {} };
const requested: string[] = [];
const methods: string[] = [];
let server: Server;
let tokenInfoUrl = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    requested.push(req.url ?? "");
    methods.push(req.method ?? "");
    res.writeHead(reply.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  tokenInfoUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oauth/v1/access-tokens`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("hubspotClient", () => {
  it("is null until both the client id and secret are set", () => {
    expect(hubspotClient(null, "https://gw.example")).toBeNull();
    expect(hubspotClient({ clientId: "id", clientSecret: " " }, "https://gw.example")).toBeNull();
  });

  it("uses HubSpot's endpoints and the gateway's callback, unless HUBSPOT_REDIRECT_URI overrides it", () => {
    expect(hubspotClient({ clientId: "id", clientSecret: "secret" }, "https://gw.example", {})).toEqual({
      clientId: "id",
      clientSecret: "secret",
      redirectUri: `https://gw.example${HUBSPOT_CALLBACK_PATH}`,
      authUrl: "https://app.hubspot.com/oauth/authorize",
      tokenUrl: "https://api.hubapi.com/oauth/v1/token",
    });
    expect(
      hubspotClient({ clientId: "id", clientSecret: "secret" }, "https://gw.example", {
        HUBSPOT_REDIRECT_URI: "http://localhost:3000/cb",
      })?.redirectUri,
    ).toBe("http://localhost:3000/cb");
  });
});

describe("identifyHubSpotAccount", () => {
  it("reads the portal and user from the token's metadata", async () => {
    reply = {
      status: 200,
      body: { token: "x", user: "Priya@Acme.com", hub_domain: "acme.com", hub_id: 4242, user_id: 77, scopes: [] },
    };
    await expect(identifyHubSpotAccount("tok/en", { tokenInfoUrl })).resolves.toEqual({
      externalAccountId: "4242:77",
      externalEmail: "priya@acme.com",
    });
    expect(requested.at(-1)).toBe("/oauth/v1/access-tokens/tok%2Fen");
  });

  it("falls back to the portal's domain for the label", async () => {
    reply = { status: 200, body: { hub_id: 4242, hub_domain: "acme.com" } };
    await expect(identifyHubSpotAccount("t", { tokenInfoUrl })).resolves.toEqual({
      externalAccountId: "4242",
      externalEmail: "acme.com",
    });
  });

  it.each([
    ["a refusal", { status: 401, body: { status: "error" } }],
    ["no hub_id", { status: 200, body: { user: "a@b.c" } }],
  ])("refuses the connect on %s", async (_label, answer) => {
    reply = answer;
    const error = await identifyHubSpotAccount("t", { tokenInfoUrl }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OAuth2AuthorizationError);
    expect(error).toMatchObject({ code: "account_lookup_failed" });
  });

  it("points at HubSpot's metadata endpoint by default", () => {
    expect(HUBSPOT_ENDPOINTS.tokenInfoUrl).toBe("https://api.hubapi.com/oauth/v1/access-tokens");
  });
});

describe("revokeHubSpotToken", () => {
  const refreshTokensUrl = () => tokenInfoUrl.replace("/access-tokens", "/refresh-tokens");

  it("DELETEs the refresh token, so disconnecting ends the app's access", async () => {
    reply = { status: 204, body: null };
    requested.length = 0;
    methods.length = 0;
    expect(await revokeHubSpotToken("rt/1+2", { refreshTokensUrl: refreshTokensUrl() })).toBe(true);
    expect(requested).toEqual(["/oauth/v1/refresh-tokens/rt%2F1%2B2"]);
    expect(methods).toEqual(["DELETE"]);
    expect(hubspotProvider.definition.revokeToken?.with).toBe("refresh_token");
    expect(HUBSPOT_ENDPOINTS.refreshTokensUrl).toBe("https://api.hubapi.com/oauth/v1/refresh-tokens");
  });

  it("NEGATIVE: reports a refusal as not revoked", async () => {
    reply = { status: 404, body: { status: "error" } };
    expect(await revokeHubSpotToken("gone", { refreshTokensUrl: refreshTokensUrl() })).toBe(false);
  });
});

describe("registry and setup", () => {
  it("is a provider on the OAuth 2.0 helper with a dashboard setup form", () => {
    const entry = CONNECT_PROVIDER_REGISTRY.hubspot;
    expect(entry?.name).toBe("HubSpot");
    expect(entry?.oauth2).toBe(hubspotProvider);
    expect(entry?.setup).toBe(PROVIDER_SETUPS.hubspot);
    expect(providerSetup("hubspot")).toMatchObject({
      fields: [
        { key: "clientId", env: "HUBSPOT_CLIENT_ID" },
        { key: "clientSecret", env: "HUBSPOT_CLIENT_SECRET", secret: true },
      ],
      callbackPaths: [HUBSPOT_CALLBACK_PATH],
    });
  });

  it("asks for the oauth scope, no PKCE, and form-body client authentication", () => {
    expect(hubspotProvider.definition).toMatchObject({
      identityScopes: ["oauth"],
      pkce: false,
      clientAuth: "body",
      refreshToken: "required",
    });
  });

  it("asks HubSpot for the HubSpot connector's scopes", async () => {
    expect(await hubspotProvider.scopesFor("hubspot")).toEqual([
      "oauth",
      "crm.objects.companies.read",
      "crm.objects.companies.write",
      "crm.objects.contacts.read",
      "crm.objects.contacts.write",
      "crm.objects.deals.read",
      "crm.objects.deals.write",
    ]);
  });
});
