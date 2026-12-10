// SlackWebClient against a local stand-in for the Slack Web API: auth, methods and form parameters,
// response mapping, ok:false error mapping, rate limits and the timeout. Nothing here reaches Slack.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAction } from "../types.js";
import { postMessage, searchMessages } from "./actions.js";
import { SlackApiError, SlackWebClient } from "./client.js";
import { slackConnector } from "./manifest.js";

interface Recorded {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  params: Record<string, string>;
}

type Handler = (req: Recorded, res: ServerResponse) => void;

let server: Server;
let apiUrl: string;
let requests: Recorded[];
let handler: Handler;

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => json(res, 200, { ok: true });
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const recorded = {
        method: req.method ?? "",
        path: req.url ?? "",
        headers: req.headers,
        params: Object.fromEntries(new URLSearchParams(raw)),
      };
      requests.push(recorded);
      handler(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const client = (options: { timeoutMs?: number } = {}) =>
  new SlackWebClient({ apiUrl, getAccessToken: () => "xoxp-test-token", ...options });

const GENERAL = {
  id: "C0GENERAL1",
  name: "general",
  is_channel: true,
  is_private: false,
  is_im: false,
  is_mpim: false,
  is_ext_shared: false,
  is_archived: false,
  is_member: true,
};

describe("requests", () => {
  it("POSTs a form to <apiUrl>/<method> with the token as a Bearer header", async () => {
    handler = (_req, res) => json(res, 200, { ok: true, channel: GENERAL });
    const channel = await client().getChannel("C0GENERAL1");
    expect(channel).toEqual({
      id: "C0GENERAL1",
      name: "general",
      kind: "public",
      isExtShared: false,
      isArchived: false,
      isMember: true,
      userId: null,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "/api/conversations.info",
      params: { channel: "C0GENERAL1" },
    });
    expect(requests[0].headers.authorization).toBe("Bearer xoxp-test-token");
    expect(requests[0].headers["content-type"]).toMatch(/^application\/x-www-form-urlencoded/);
  });

  it("maps conversation kinds and Slack Connect flags", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        ok: true,
        channels: [
          GENERAL,
          { id: "G0LEADS001", name: "leadership", is_private: true, is_group: true },
          { id: "C0PARTNER1", name: "partners", is_pending_ext_shared: true },
          { id: "D0SAM00001", is_im: true, user: "U0SAM0001" },
          { id: "G0MPIM0001", name: "mpdm-a--b-1", is_mpim: true, is_private: true },
        ],
        response_metadata: { next_cursor: "dGVhbTpDMDYx" },
      });
    const page = await client().listChannels({
      kinds: ["public", "private", "im", "mpim"],
      excludeArchived: true,
      limit: 50,
      cursor: "abc",
    });
    expect(page.channels.map((c) => [c.id, c.kind, c.isExtShared, c.isMember, c.userId])).toEqual([
      ["C0GENERAL1", "public", false, true, null],
      ["G0LEADS001", "private", false, false, null],
      ["C0PARTNER1", "public", true, false, null],
      ["D0SAM00001", "im", false, true, "U0SAM0001"],
      ["G0MPIM0001", "mpim", false, false, null],
    ]);
    expect(page.nextCursor).toBe("dGVhbTpDMDYx");
    expect(requests[0].params).toEqual({
      types: "public_channel,private_channel,im,mpim",
      exclude_archived: "true",
      limit: "50",
      cursor: "abc",
    });
  });

  it("finds a channel by name across pages", async () => {
    handler = (req, res) =>
      req.params.cursor
        ? json(res, 200, { ok: true, channels: [{ ...GENERAL, id: "C0ENG00001", name: "eng" }] })
        : json(res, 200, { ok: true, channels: [GENERAL], response_metadata: { next_cursor: "p2" } });
    expect((await client().findChannelByName("eng"))?.id).toBe("C0ENG00001");
    expect(requests.map((r) => r.params.cursor)).toEqual([undefined, "p2"]);
    requests = [];
    handler = (_req, res) => json(res, 200, { ok: true, channels: [GENERAL], response_metadata: { next_cursor: "" } });
    expect(await client().findChannelByName("nope")).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it("reads history and search matches", async () => {
    handler = (req, res) => {
      if (req.path.endsWith("conversations.history")) {
        json(res, 200, {
          ok: true,
          messages: [
            { type: "message", user: "U1", text: "hi", ts: "1.000200", thread_ts: "1.000200", reply_count: 2 },
            { type: "message", bot_id: "B1", subtype: "bot_message", text: "beep", ts: "1.000100" },
          ],
          has_more: true,
          response_metadata: { next_cursor: "next" },
        });
      } else {
        json(res, 200, {
          ok: true,
          messages: {
            matches: [
              {
                type: "message",
                ts: "2.0001",
                text: "plan",
                user: "U1",
                username: "dana",
                permalink: "https://acme.slack.com/archives/C1/p20001",
                channel: { id: "C1", name: "general", is_private: false, is_mpim: false, is_ext_shared: false },
              },
              { type: "im", ts: "3.0001", text: "dm", channel: { id: "D1", name: "U2", is_private: true } },
            ],
            total: 2,
            paging: { count: 20, page: 1, pages: 1, total: 2 },
          },
        });
      }
    };
    const history = await client().history({ channel: "C1", limit: 10, oldest: "0.1" });
    expect(history).toEqual({
      messages: [
        { ts: "1.000200", user: "U1", text: "hi", threadTs: "1.000200", replyCount: 2, botId: null, subtype: null },
        { ts: "1.000100", user: "", text: "beep", threadTs: null, replyCount: 0, botId: "B1", subtype: "bot_message" },
      ],
      hasMore: true,
      nextCursor: "next",
    });
    expect(requests[0].params).toEqual({ channel: "C1", limit: "10", oldest: "0.1" });

    const search = await client().searchMessages({ query: "plan", count: 20, page: 1 });
    expect(search.total).toBe(2);
    expect(search.matches[0].channel).toEqual({
      id: "C1",
      name: "general",
      isPrivate: false,
      isIm: false,
      isMpim: false,
      isExtShared: false,
      flagsKnown: true,
    });
    // An IM's channel.name is the other user's id: not shown as a channel name.
    expect(search.matches[1].channel).toMatchObject({ id: "D1", name: "", isIm: true, flagsKnown: false });
    expect(requests[1].params).toMatchObject({ query: "plan", count: "20", page: "1" });
  });

  it("sends thread_ts and reply_broadcast only for a thread reply", async () => {
    handler = (req, res) => json(res, 200, { ok: true, channel: req.params.channel, ts: "9.0001" });
    await client().postMessage({ channel: "C1", text: "hi", replyBroadcast: true });
    await client().postMessage({ channel: "C1", text: "hi", threadTs: "1.0001", replyBroadcast: true });
    expect(requests.map((r) => r.params)).toEqual([
      { channel: "C1", text: "hi" },
      { channel: "C1", text: "hi", thread_ts: "1.0001", reply_broadcast: "true" },
    ]);
  });

  it("reads users, with Slack Connect strangers and guests", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        ok: true,
        user: { id: "U9", name: "vendor", team_id: "T9", is_stranger: true, is_ultra_restricted: true },
      });
    expect(await client().getUser("U9")).toEqual({
      id: "U9",
      name: "vendor",
      teamId: "T9",
      enterpriseId: null,
      isStranger: true,
      isRestricted: true,
      isBot: false,
      deleted: false,
    });
  });

  it("lists a group DM's members, and refuses a list longer than a group DM holds", async () => {
    handler = (_req, res) => json(res, 200, { ok: true, members: ["U1", "U2", "U3"], response_metadata: {} });
    expect(await client().groupDmMembers("G1")).toEqual(["U1", "U2", "U3"]);
    expect(requests.at(-1)).toMatchObject({ path: "/api/conversations.members", params: { channel: "G1" } });

    handler = (_req, res) => json(res, 200, { ok: true, members: ["U1"], response_metadata: { next_cursor: "more" } });
    await expect(client().groupDmMembers("G1")).rejects.toBeInstanceOf(SlackApiError);
  });
});

describe("errors", () => {
  it.each([
    ["invalid_auth", 401],
    ["token_revoked", 401],
    ["token_expired", 401],
    ["missing_scope", 403],
    ["not_in_channel", 403],
    ["channel_not_found", 404],
    ["already_reacted", 409],
    ["invalid_ts_latest", 400],
    ["internal_error", 502],
  ])("maps ok:false %s to %i", async (code, status) => {
    handler = (_req, res) => json(res, 200, { ok: false, error: code });
    const error = await client()
      .authTest()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SlackApiError);
    expect(error).toMatchObject({ status, code });
    expect((error as Error).message).not.toContain("xoxp");
  });

  it("maps HTTP 429 to a rate limit with Retry-After", async () => {
    handler = (_req, res) => json(res, 429, { ok: false, error: "ratelimited" }, { "Retry-After": "30" });
    await expect(client().authTest()).rejects.toMatchObject({ status: 429, kind: "rate_limited" });
    await expect(client().authTest()).rejects.toThrow(/retry after 30 s/);
  });

  it("maps a body that is not JSON, and a missing field, to 502", async () => {
    handler = (_req, res) => {
      res.writeHead(502, { "Content-Type": "text/html" });
      res.end("<html>bad gateway</html>");
    };
    await expect(client().authTest()).rejects.toMatchObject({ status: 502, kind: "network" });
    handler = (_req, res) => json(res, 200, { ok: true, team_id: "T1" });
    await expect(client().authTest()).rejects.toMatchObject({ status: 502 });
  });

  it("times out", async () => {
    handler = () => undefined;
    await expect(client({ timeoutMs: 50 }).authTest()).rejects.toMatchObject({ status: 504, kind: "timeout" });
  });

  it("reads its errors for the gateway: a bad token is unauthorized", () => {
    const errorKind = slackConnector.client!.errorKind;
    expect(errorKind(new SlackApiError(401, "x"))).toBe("unauthorized");
    expect(errorKind(new SlackApiError(429, "x", "rate_limited"))).toBe("rate_limited");
    expect(errorKind(new SlackApiError(504, "x", "timeout"))).toBe("timeout");
    expect(errorKind(new SlackApiError(404, "x"))).toBe("http");
    expect(errorKind(new Error("x"))).toBeUndefined();
  });
});

describe("actions over the Web API", () => {
  it("looks up the channel, then posts to its id", async () => {
    handler = (req, res) => {
      if (req.path.endsWith("conversations.list")) json(res, 200, { ok: true, channels: [GENERAL] });
      else json(res, 200, { ok: true, channel: req.params.channel, ts: "9.0001" });
    };
    const { facts, result } = await runAction(
      postMessage,
      { client: client(), tenantVerifiedDomains: [] },
      {
        channel: "#general",
        text: "hello <!here>",
      },
    );
    expect(facts).toMatchObject({ channel_id: "C0GENERAL1", channel_name: "general", mentions_everyone: true });
    expect(result).toEqual({ channel: "C0GENERAL1", ts: "9.0001" });
    expect(requests.map((r) => r.path)).toEqual(["/api/conversations.list", "/api/chat.postMessage"]);
    expect(requests[1].params).toEqual({ channel: "C0GENERAL1", text: "hello <!here>" });
  });

  it("withholds shared and unknown-flag matches from an unscoped search", async () => {
    handler = (req, res) => {
      if (req.path.endsWith("search.messages")) {
        json(res, 200, {
          ok: true,
          messages: {
            matches: [
              { ts: "1.1", text: "a", channel: { id: "C1", name: "general", is_private: false, is_ext_shared: false } },
              { ts: "1.2", text: "b", channel: { id: "C2", name: "mystery" } },
              { ts: "1.3", text: "c", channel: { id: "C3", name: "shared", is_private: false, is_ext_shared: true } },
            ],
          },
        });
      }
    };
    const { result } = await runAction(searchMessages, { client: client(), tenantVerifiedDomains: [] }, { query: "x" });
    expect(result).toMatchObject({ matches: [{ channel: { id: "C1" } }] });
    expect((result as { matches: unknown[] }).matches).toHaveLength(1);
    expect(result).not.toHaveProperty("withheld");
  });
});
