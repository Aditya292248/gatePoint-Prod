// createSlackRestApi against a local HTTP stand-in for slack.com/api: what it sends (client
// credentials in the body, the bot token only in the Authorization header, never in a URL) and
// how it reads Slack's { ok, error } answers, including Sign in with Slack's authorize URL and
// openid.connect.token. FakeSlackApi codes work once, and its ID tokens verify against its own keys.
import { createServer, type IncomingMessage, type Server } from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { SlackConfig } from "../config";
import {
  FAKE_SLACK_TEAM,
  FAKE_SLACK_USER,
  FakeSlackApi,
  SlackApiError,
  createSlackRestApi,
  type SlackApi,
} from "./api";
import { SlackLinkError, verifySlackIdToken } from "./link";

interface Seen {
  method: string;
  url: string;
  authorization?: string;
  params: Record<string, string>;
}

const BOT_TOKEN = "xoxb-test-bot-token";
const seen: Seen[] = [];
let answers: Record<string, unknown> = {};
let server: Server;
let api: SlackApi;
let config: SlackConfig;

async function readBody(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);
    const method = (req.url ?? "").replace(/^\/api\//, "");
    seen.push({
      method,
      url: req.url ?? "",
      authorization: req.headers.authorization,
      params: Object.fromEntries(new URLSearchParams(body)),
    });
    const answer = answers[method];
    if (typeof answer === "number") {
      res.writeHead(answer).end();
      return;
    }
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(answer ?? { ok: false, error: "unknown_method" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  config = {
    mode: "real",
    clientId: "1234.5678",
    clientSecret: "client-secret",
    signingSecret: "signing-secret",
    redirectUri: "http://localhost:3000/v1/dashboard/slack/callback",
    linkRedirectUri: "http://localhost:3000/v1/dashboard/slack/link/callback",
    authorizeUrl: "https://slack.example.test/oauth/v2/authorize",
    oidcAuthorizeUrl: "https://slack.example.test/openid/connect/authorize",
    apiUrl: `http://127.0.0.1:${port}/api`,
    jwksUrl: `http://127.0.0.1:${port}/openid/connect/keys`,
  };
  api = createSlackRestApi(config);
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  seen.length = 0;
  answers = {};
});

describe("createSlackRestApi", () => {
  it("builds the OAuth v2 authorize URL with comma-separated bot scopes", () => {
    const url = new URL(api.authorizeUrl({ state: "the-state", scopes: ["channels:read", "chat:write"] }));
    expect(url.origin + url.pathname).toBe(config.authorizeUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: config.clientId,
      scope: "channels:read,chat:write",
      redirect_uri: config.redirectUri,
      state: "the-state",
    });
  });

  it("exchanges a code with the client credentials in the body", async () => {
    answers["oauth.v2.access"] = {
      ok: true,
      access_token: BOT_TOKEN,
      token_type: "bot",
      scope: "chat:write,channels:read",
      bot_user_id: "U0BOT",
      team: { id: "T0TEAM", name: "Acme" },
    };
    await expect(api.exchangeCode("the-code")).resolves.toEqual({
      botToken: BOT_TOKEN,
      teamId: "T0TEAM",
      teamName: "Acme",
      botUserId: "U0BOT",
      scopes: ["channels:read", "chat:write"],
    });
    expect(seen).toEqual([
      {
        method: "oauth.v2.access",
        url: "/api/oauth.v2.access",
        authorization: undefined,
        params: {
          code: "the-code",
          redirect_uri: config.redirectUri,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        },
      },
    ]);
  });

  it("turns { ok: false } into SlackApiError with Slack's code and no secret in the message", async () => {
    answers["oauth.v2.access"] = { ok: false, error: "invalid_code" };
    const error = await api.exchangeCode("bad").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SlackApiError);
    expect((error as SlackApiError).code).toBe("invalid_code");
    expect((error as Error).message).not.toContain(config.clientSecret);
  });

  it("reports HTTP errors and rate limits by status", async () => {
    answers["oauth.v2.access"] = 500;
    await expect(api.exchangeCode("x")).rejects.toMatchObject({ code: "http_500" });
    answers["oauth.v2.access"] = 429;
    await expect(api.exchangeCode("x")).rejects.toMatchObject({ code: "ratelimited" });
  });

  it("sends the bot token only in the Authorization header", async () => {
    answers["auth.revoke"] = { ok: true, revoked: true };
    answers["conversations.list"] = {
      ok: true,
      channels: [{ id: "C0123456789", name: "approvals", is_member: true }],
      response_metadata: { next_cursor: "" },
    };
    answers["conversations.info"] = { ok: true, channel: { id: "C0123456789", name: "approvals", is_archived: true } };

    await expect(api.revokeToken(BOT_TOKEN)).resolves.toBe(true);
    await expect(api.listChannels(BOT_TOKEN)).resolves.toEqual([
      { id: "C0123456789", name: "approvals", isPrivate: false, isMember: true, isArchived: false },
    ]);
    await expect(api.getChannel(BOT_TOKEN, "C0123456789")).resolves.toMatchObject({ isArchived: true });

    for (const request of seen) {
      expect(request.authorization).toBe(`Bearer ${BOT_TOKEN}`);
      expect(request.url).not.toContain(BOT_TOKEN);
      expect(Object.values(request.params)).not.toContain(BOT_TOKEN);
    }
    expect(seen.find((request) => request.method === "conversations.list")?.params).toMatchObject({
      types: "public_channel",
      exclude_archived: "true",
    });
  });

  it("answers null for a channel Slack does not know, and false for an already revoked token", async () => {
    answers["conversations.info"] = { ok: false, error: "channel_not_found" };
    answers["auth.revoke"] = { ok: false, error: "invalid_auth" };
    await expect(api.getChannel(BOT_TOKEN, "C0000000000")).resolves.toBeNull();
    await expect(api.revokeToken(BOT_TOKEN)).resolves.toBe(false);
  });
});

describe("createSlackRestApi: Sign in with Slack", () => {
  it("builds the OpenID Connect authorize URL with the nonce, the link callback and the installed team", () => {
    const url = new URL(
      api.oidcAuthorizeUrl({ state: "the-state", nonce: "the-nonce", scopes: ["openid", "profile"], teamId: "T0TEAM" }),
    );
    expect(url.origin + url.pathname).toBe(config.oidcAuthorizeUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: config.clientId,
      scope: "openid profile",
      redirect_uri: config.linkRedirectUri,
      state: "the-state",
      nonce: "the-nonce",
      team: "T0TEAM",
    });
  });

  it("exchanges a code at openid.connect.token with the client credentials in the body, keeping only the ID token", async () => {
    answers["openid.connect.token"] = {
      ok: true,
      access_token: "xoxp-dropped",
      token_type: "Bearer",
      id_token: "a.b.c",
    };
    await expect(api.exchangeOidcCode("the-code")).resolves.toBe("a.b.c");
    expect(seen).toEqual([
      {
        method: "openid.connect.token",
        url: "/api/openid.connect.token",
        authorization: undefined,
        params: {
          grant_type: "authorization_code",
          code: "the-code",
          redirect_uri: config.linkRedirectUri,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        },
      },
    ]);
  });

  it("reports a refused exchange with Slack's code", async () => {
    answers["openid.connect.token"] = { ok: false, error: "invalid_code" };
    await expect(api.exchangeOidcCode("bad")).rejects.toMatchObject({ code: "invalid_code" });
  });
});

describe("FakeSlackApi", () => {
  it("issues a working token for a code from its authorize URL, once", async () => {
    const fake = new FakeSlackApi("http://localhost:3000/v1/dashboard/slack/callback");
    const url = new URL(fake.authorizeUrl({ state: "s", scopes: ["chat:write", "channels:read"] }));
    expect(url.pathname).toBe("/v1/dashboard/slack/callback");
    expect(url.searchParams.get("state")).toBe("s");

    const code = url.searchParams.get("code")!;
    const result = await fake.exchangeCode(code);
    expect(result.scopes).toEqual(["channels:read", "chat:write"]);
    await expect(fake.exchangeCode(code)).rejects.toMatchObject({ code: "invalid_code" });

    await expect(fake.listChannels(result.botToken)).resolves.not.toHaveLength(0);
    await expect(fake.revokeToken(result.botToken)).resolves.toBe(true);
    await expect(fake.listChannels(result.botToken)).rejects.toMatchObject({ code: "invalid_auth" });
  });
});

describe("FakeSlackApi: Sign in with Slack", () => {
  const fake = new FakeSlackApi("http://localhost:3000/v1/dashboard/slack/callback", { clientId: "fake-client" });

  async function idToken(nonce = "n-1") {
    const url = new URL(fake.oidcAuthorizeUrl({ state: "s", nonce, scopes: ["openid"], teamId: "T0X" }));
    expect(url.pathname).toBe("/v1/dashboard/slack/link/callback");
    return { code: url.searchParams.get("code")!, token: await fake.exchangeOidcCode(url.searchParams.get("code")!) };
  }

  it("issues an ID token for its user and team that verifies against its own keys, once per code", async () => {
    const { code, token } = await idToken();
    await expect(
      verifySlackIdToken(token, { clientId: "fake-client", keys: fake.oidcKeys(), nonce: "n-1" }),
    ).resolves.toEqual({ userId: FAKE_SLACK_USER.id, teamId: FAKE_SLACK_TEAM.id, name: FAKE_SLACK_USER.name });
    await expect(fake.exchangeOidcCode(code)).rejects.toMatchObject({ code: "invalid_code" });
  });

  it("refuses its token for another client or nonce, and a forged one", async () => {
    const { token } = await idToken();
    await expect(
      verifySlackIdToken(token, { clientId: "other-client", keys: fake.oidcKeys(), nonce: "n-1" }),
    ).rejects.toBeInstanceOf(SlackLinkError);
    await expect(
      verifySlackIdToken(token, { clientId: "fake-client", keys: fake.oidcKeys(), nonce: "n-2" }),
    ).rejects.toMatchObject({ code: "invalid_id_token" });

    fake.tamperNextIdToken = { foreignKey: true };
    const forged = await idToken();
    await expect(
      verifySlackIdToken(forged.token, { clientId: "fake-client", keys: fake.oidcKeys(), nonce: "n-1" }),
    ).rejects.toMatchObject({ code: "invalid_id_token" });
    // The tamper applied once.
    const next = await idToken();
    await expect(
      verifySlackIdToken(next.token, { clientId: "fake-client", keys: fake.oidcKeys(), nonce: "n-1" }),
    ).resolves.toMatchObject({ userId: FAKE_SLACK_USER.id });
  });
});
