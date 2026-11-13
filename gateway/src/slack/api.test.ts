// createSlackRestApi against a local HTTP stand-in for slack.com/api: what it sends (client
// credentials in the body, the bot token only in the Authorization header, never in a URL) and
// how it reads Slack's { ok, error } answers. FakeSlackApi codes work once.
import { createServer, type IncomingMessage, type Server } from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { SlackConfig } from "../config";
import { FakeSlackApi, SlackApiError, createSlackRestApi, type SlackApi } from "./api";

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
    authorizeUrl: "https://slack.example.test/oauth/v2/authorize",
    apiUrl: `http://127.0.0.1:${port}/api`,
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
