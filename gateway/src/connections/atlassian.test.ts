// The Atlassian provider definition against a local stand-in for auth.atlassian.com and
// api.atlassian.com: what the connect flow asks for (audience, prompt, JSON token requests, no PKCE,
// offline_access) and how the account is identified from accessible-resources and /myself. The flow
// itself (state, vault, rotating refresh tokens) is the generic helper's, covered by oauth2.db.test.ts.
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PROVIDER_SETUPS } from "../providers/setup";
import { ATLASSIAN_CALLBACK_PATH, ATLASSIAN_ENDPOINTS, atlassianDefinition } from "./atlassian";
import { OAuth2AuthorizationError, type OAuth2ClientConfig } from "./oauth2";
import { CONNECT_PROVIDER_REGISTRY } from "./providers";

let server: Server;
let apiBaseUrl: string;
let urls: string[];
let resources: unknown;

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

beforeEach(async () => {
  urls = [];
  resources = [
    {
      id: "0f1e2d3c-4b5a-4697-8877-665544332211",
      url: "https://acme.atlassian.net",
      name: "acme",
      scopes: ["read:jira-work"],
    },
  ];
  server = createServer((req, res) => {
    urls.push(`${req.method} ${req.url} ${req.headers.authorization}`);
    if (req.url === "/oauth/token/accessible-resources") return json(res, 200, resources);
    if (req.url === "/ex/jira/0f1e2d3c-4b5a-4697-8877-665544332211/rest/api/3/myself") {
      return json(res, 200, {
        accountId: "5b10ac8d82e05b22cc7d4ef5",
        displayName: "Alice",
        emailAddress: "Alice@Acme.com",
      });
    }
    json(res, 404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  apiBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const CLIENT: OAuth2ClientConfig = {
  clientId: "atl-client",
  clientSecret: "atl-secret",
  redirectUri: `https://gateway.example${ATLASSIAN_CALLBACK_PATH}`,
  authUrl: ATLASSIAN_ENDPOINTS.authUrl,
  tokenUrl: ATLASSIAN_ENDPOINTS.tokenUrl,
};

const definition = () => atlassianDefinition({ ...ATLASSIAN_ENDPOINTS, apiBaseUrl }, () => CLIENT);
const tokens = { accessToken: "atl-access", body: {} };

describe("Atlassian provider", () => {
  it("asks Atlassian's 3LO flow for what Jira needs", () => {
    const d = definition();
    expect(d).toMatchObject({
      id: "atlassian",
      pkce: false,
      clientAuth: "body",
      requestFormat: "json",
      refreshToken: "required",
      authorizeParams: { audience: "api.atlassian.com", prompt: "consent" },
    });
    expect(d.identityScopes).toEqual(["offline_access", "read:jira-user"]);
    expect(ATLASSIAN_ENDPOINTS).toMatchObject({
      authUrl: "https://auth.atlassian.com/authorize",
      tokenUrl: "https://auth.atlassian.com/oauth/token",
      apiBaseUrl: "https://api.atlassian.com",
    });
    // Atlassian has no revocation endpoint: disconnect forgets the token here.
    expect(CLIENT).not.toHaveProperty("revokeUrl");
  });

  it("identifies the account, and the one Jira site the grant covers, which the connection stays on", async () => {
    await expect(definition().identifyAccount(tokens, CLIENT)).resolves.toEqual({
      externalAccountId: "0f1e2d3c-4b5a-4697-8877-665544332211:5b10ac8d82e05b22cc7d4ef5",
      externalEmail: "alice@acme.com",
    });
    expect(urls).toEqual([
      "GET /oauth/token/accessible-resources Bearer atl-access",
      "GET /ex/jira/0f1e2d3c-4b5a-4697-8877-665544332211/rest/api/3/myself Bearer atl-access",
    ]);
  });

  it("refuses to connect a grant that covers several Jira sites, or none", async () => {
    resources = [
      { id: "cloud-1", url: "https://a.atlassian.net", scopes: ["read:jira-work"] },
      { id: "cloud-2", url: "https://b.atlassian.net", scopes: ["read:jira-work"] },
    ];
    const error = await Promise.resolve(definition().identifyAccount(tokens, CLIENT)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OAuth2AuthorizationError);
    expect(error).toMatchObject({ code: "account_lookup_failed", message: expect.stringMatching(/2 Jira sites/) });
    resources = [];
    await expect(Promise.resolve(definition().identifyAccount(tokens, CLIENT))).rejects.toMatchObject({
      code: "account_lookup_failed",
    });
  });

  it("is in the connect registry and the dashboard's Gateway setup", () => {
    expect(CONNECT_PROVIDER_REGISTRY.atlassian?.oauth2?.id).toBe("atlassian");
    expect(CONNECT_PROVIDER_REGISTRY.atlassian?.setup).toBe(PROVIDER_SETUPS.atlassian);
    expect(PROVIDER_SETUPS.atlassian).toMatchObject({
      callbackPaths: [ATLASSIAN_CALLBACK_PATH],
      fields: [
        { key: "clientId", env: "ATLASSIAN_CLIENT_ID" },
        { key: "clientSecret", env: "ATLASSIAN_CLIENT_SECRET", secret: true },
      ],
    });
  });
});
