// Reading Slack's oauth.v2.access answers: the user token under authed_user on a code exchange, a
// top-level user token on a refresh, and nothing from a failure or a bot-only answer.
import { describe, expect, it } from "vitest";

import { parseSlackUserTokens } from "./slack";

describe("parseSlackUserTokens", () => {
  it("reads authed_user's token, with Slack's comma-separated scopes made space separated", () => {
    const body = {
      ok: true,
      app_id: "A1",
      authed_user: { id: "U1", scope: "channels:read,chat:write", access_token: "xoxp-1", token_type: "user" },
      team: { id: "T1", name: "Acme" },
    };
    expect(parseSlackUserTokens(body)).toEqual({ accessToken: "xoxp-1", scope: "channels:read chat:write", body });
  });

  it("keeps a rotating token's refresh token and lifetime", () => {
    const tokens = parseSlackUserTokens({
      ok: true,
      authed_user: {
        id: "U1",
        scope: "chat:write",
        access_token: "xoxe.xoxp-1",
        refresh_token: "xoxe-1-r",
        expires_in: 43200,
        token_type: "user",
      },
      team: { id: "T1" },
    });
    expect(tokens).toMatchObject({ accessToken: "xoxe.xoxp-1", refreshToken: "xoxe-1-r", expiresInSeconds: 43200 });
  });

  it("reads a refresh's top-level user token", () => {
    expect(
      parseSlackUserTokens({
        ok: true,
        access_token: "xoxe.xoxp-2",
        refresh_token: "xoxe-1-r2",
        expires_in: 43200,
        token_type: "user",
        scope: "chat:write",
      }),
    ).toMatchObject({ accessToken: "xoxe.xoxp-2", refreshToken: "xoxe-1-r2", scope: "chat:write" });
  });

  it.each([
    ["a failure", { ok: false, error: "invalid_code" }],
    ["a bot token only", { ok: true, access_token: "xoxb-1", token_type: "bot", team: { id: "T1" } }],
    ["no token at all", { ok: true, authed_user: { id: "U1" } }],
    ["not an object", "nope"],
  ])("reads nothing from %s", (_label, body) => {
    expect(parseSlackUserTokens(body)).toBeUndefined();
  });
});
