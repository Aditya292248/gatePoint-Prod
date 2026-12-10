/**
 * The few Slack Web API calls the install needs, behind one interface with two implementations:
 * - createSlackRestApi: slack.com (OAuth v2 authorize URL, oauth.v2.access, auth.revoke,
 *   conversations.list and conversations.info);
 * - FakeSlackApi (CONNECTOR_MODE=fake): an in-process stand-in workspace. Its authorize URL
 *   points straight back at the gateway's callback with a one-time code, so tests, CI and the
 *   docker compose demo can install Slack without a Slack app.
 *
 * Tokens are sent only in request bodies or the Authorization header, never in URLs, and never
 * appear in error messages.
 */
import { randomBytes } from "crypto";
import { z } from "zod";

import { SLACK_CALLBACK_PATH, getConfig, type SlackConfig } from "../config";
import { providerConfig } from "../providers/credentials";
import { OUTBOUND_HTTP_TIMEOUT_MS } from "../lib/http";

/** conversations.list pages of 200; stop after this many (1000 channels) rather than loop forever. */
const MAX_CHANNEL_PAGES = 5;

export interface SlackOAuthResult {
  /** The bot token (xoxb-...). Vault it; never log or return it. */
  botToken: string;
  teamId: string;
  teamName: string | null;
  botUserId: string | null;
  /** The bot scopes Slack granted. */
  scopes: string[];
}

export interface SlackChannel {
  id: string;
  name: string;
  isPrivate: boolean;
  /** Whether the bot is in the channel (it must be, to post with chat:write). */
  isMember: boolean;
  isArchived: boolean;
}

/**
 * A Slack call failed. `code` is Slack's `error` string (invalid_code, invalid_auth,
 * channel_not_found, ...), or http_<status> / network_error / invalid_response.
 */
export class SlackApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SlackApiError";
  }
}

export interface SlackApi {
  /** Where to send the browser to approve the install. */
  authorizeUrl(input: { state: string; scopes: readonly string[] }): string;
  /** Exchanges the callback's code for the bot token (oauth.v2.access). */
  exchangeCode(code: string): Promise<SlackOAuthResult>;
  /** Revokes a token (auth.revoke). Resolves false when Slack refuses; throws on transport errors. */
  revokeToken(token: string): Promise<boolean>;
  /** Public channels the bot can see, archived ones excluded (conversations.list). */
  listChannels(token: string): Promise<SlackChannel[]>;
  /** One channel, or null when it does not exist or the bot cannot see it (conversations.info). */
  getChannel(token: string, channelId: string): Promise<SlackChannel | null>;
}

const slackErrorSchema = z.object({ ok: z.literal(false), error: z.string() });

const oauthAccessSchema = z.object({
  ok: z.literal(true),
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  scope: z.string().default(""),
  bot_user_id: z.string().optional(),
  team: z.object({ id: z.string().min(1), name: z.string().optional() }),
});

const channelSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(""),
  is_private: z.boolean().optional(),
  is_member: z.boolean().optional(),
  is_archived: z.boolean().optional(),
});

const channelListSchema = z.object({
  ok: z.literal(true),
  channels: z.array(channelSchema),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});

const channelInfoSchema = z.object({ ok: z.literal(true), channel: channelSchema });

const revokeSchema = z.object({ ok: z.literal(true), revoked: z.boolean().optional() });

function toChannel(channel: z.infer<typeof channelSchema>): SlackChannel {
  return {
    id: channel.id,
    name: channel.name,
    isPrivate: channel.is_private ?? false,
    isMember: channel.is_member ?? false,
    isArchived: channel.is_archived ?? false,
  };
}

const splitScopes = (scope: string) => [...new Set(scope.split(/[\s,]+/).filter(Boolean))].sort();

/** The slack.com implementation. */
export function createSlackRestApi(config: SlackConfig): SlackApi {
  async function call(method: string, params: Record<string, string>, token?: string): Promise<unknown> {
    let response: globalThis.Response;
    try {
      response = await fetch(`${config.apiUrl}/${method}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(OUTBOUND_HTTP_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SlackApiError(
        "network_error",
        `Slack ${method} failed: ${error instanceof Error ? error.name : "error"}.`,
      );
    }
    if (response.status === 429) {
      throw new SlackApiError("ratelimited", `Slack ${method} is rate limited.`);
    }
    if (!response.ok) {
      throw new SlackApiError(`http_${response.status}`, `Slack ${method} answered ${response.status}.`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new SlackApiError("invalid_response", `Slack ${method} did not answer JSON.`);
    }
    const failure = slackErrorSchema.safeParse(body);
    if (failure.success) {
      const code = failure.data.error.slice(0, 64);
      throw new SlackApiError(code, `Slack ${method} failed: ${code}.`);
    }
    return body;
  }

  function parse<S extends z.ZodTypeAny>(schema: S, body: unknown, method: string): z.output<S> {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new SlackApiError("invalid_response", `Slack ${method} answered an unexpected shape.`);
    }
    return parsed.data;
  }

  return {
    authorizeUrl({ state, scopes }) {
      const url = new URL(config.authorizeUrl);
      url.search = new URLSearchParams({
        client_id: config.clientId,
        scope: scopes.join(","),
        redirect_uri: config.redirectUri,
        state,
      }).toString();
      return url.href;
    },

    async exchangeCode(code) {
      const body = parse(
        oauthAccessSchema,
        await call("oauth.v2.access", {
          code,
          redirect_uri: config.redirectUri,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
        "oauth.v2.access",
      );
      return {
        botToken: body.access_token,
        teamId: body.team.id,
        teamName: body.team.name ?? null,
        botUserId: body.bot_user_id ?? null,
        scopes: splitScopes(body.scope),
      };
    },

    async revokeToken(token) {
      try {
        const body = parse(revokeSchema, await call("auth.revoke", {}, token), "auth.revoke");
        return body.revoked !== false;
      } catch (error) {
        // Already revoked or uninstalled from the Slack side: nothing left to revoke.
        if (
          error instanceof SlackApiError &&
          ["invalid_auth", "token_revoked", "account_inactive"].includes(error.code)
        ) {
          return false;
        }
        throw error;
      }
    },

    async listChannels(token) {
      const channels: SlackChannel[] = [];
      let cursor = "";
      for (let page = 0; page < MAX_CHANNEL_PAGES; page += 1) {
        const body = parse(
          channelListSchema,
          await call(
            "conversations.list",
            { types: "public_channel", exclude_archived: "true", limit: "200", ...(cursor ? { cursor } : {}) },
            token,
          ),
          "conversations.list",
        );
        channels.push(...body.channels.map(toChannel));
        cursor = body.response_metadata?.next_cursor ?? "";
        if (!cursor) break;
      }
      return channels;
    },

    async getChannel(token, channelId) {
      try {
        const body = parse(
          channelInfoSchema,
          await call("conversations.info", { channel: channelId }, token),
          "conversations.info",
        );
        return toChannel(body.channel);
      } catch (error) {
        if (error instanceof SlackApiError && error.code === "channel_not_found") {
          return null;
        }
        throw error;
      }
    },
  };
}

export const FAKE_SLACK_TEAM = Object.freeze({ id: "T0FAKETEAM", name: "Gatepoint Demo Workspace" });
export const FAKE_SLACK_BOT_USER_ID = "U0FAKEBOT";

const FAKE_CHANNELS: readonly SlackChannel[] = Object.freeze([
  { id: "C0FAKEAPPR", name: "gatepoint-approvals", isPrivate: false, isMember: true, isArchived: false },
  { id: "C0FAKEGENL", name: "general", isPrivate: false, isMember: false, isArchived: false },
  { id: "C0FAKEOLDX", name: "old-approvals", isPrivate: false, isMember: false, isArchived: true },
]);

/** A private channel: like Slack, the fake answers missing_scope (the app has no groups:read). */
export const FAKE_PRIVATE_CHANNEL_ID = "C0FAKEPRIV";

/**
 * CONNECTOR_MODE=fake: a demo workspace in process memory. Codes come from authorizeUrl and
 * work once; tokens it issued work until revoked. Tests read issuedTokens and revokedTokens.
 */
export class FakeSlackApi implements SlackApi {
  readonly issuedTokens: string[] = [];
  readonly revokedTokens = new Set<string>();
  /** The workspace the next exchange installs into. Tests point it at another team. */
  team: { id: string; name: string } = { ...FAKE_SLACK_TEAM };
  private readonly pendingCodes = new Map<string, readonly string[]>();

  constructor(private readonly redirectUri: string) {}

  authorizeUrl({ state, scopes }: { state: string; scopes: readonly string[] }): string {
    const code = `fake-slack-code-${randomBytes(16).toString("hex")}`;
    this.pendingCodes.set(code, [...scopes]);
    const url = new URL(this.redirectUri);
    url.searchParams.set("code", code);
    url.searchParams.set("state", state);
    return url.href;
  }

  async exchangeCode(code: string): Promise<SlackOAuthResult> {
    const scopes = this.pendingCodes.get(code);
    if (!scopes) {
      throw new SlackApiError("invalid_code", "Slack oauth.v2.access failed: invalid_code.");
    }
    this.pendingCodes.delete(code);
    const botToken = `xoxb-fake-${randomBytes(20).toString("hex")}`;
    this.issuedTokens.push(botToken);
    return {
      botToken,
      teamId: this.team.id,
      teamName: this.team.name,
      botUserId: FAKE_SLACK_BOT_USER_ID,
      scopes: [...scopes].sort(),
    };
  }

  async revokeToken(token: string): Promise<boolean> {
    if (!this.isLive(token)) return false;
    this.revokedTokens.add(token);
    return true;
  }

  async listChannels(token: string): Promise<SlackChannel[]> {
    this.assertLive(token);
    return FAKE_CHANNELS.filter((channel) => !channel.isArchived).map((channel) => ({ ...channel }));
  }

  async getChannel(token: string, channelId: string): Promise<SlackChannel | null> {
    this.assertLive(token);
    if (channelId === FAKE_PRIVATE_CHANNEL_ID) {
      throw new SlackApiError("missing_scope", "Slack conversations.info failed: missing_scope.");
    }
    const channel = FAKE_CHANNELS.find((candidate) => candidate.id === channelId);
    return channel ? { ...channel } : null;
  }

  private isLive(token: string): boolean {
    return this.issuedTokens.includes(token) && !this.revokedTokens.has(token);
  }

  private assertLive(token: string): void {
    if (!this.isLive(token)) {
      throw new SlackApiError("invalid_auth", "Slack call failed: invalid_auth.");
    }
  }
}

let fake: FakeSlackApi | undefined;
let rest: { config: SlackConfig; api: SlackApi } | undefined;

/** The process's fake workspace (CONNECTOR_MODE=fake), created on first use. */
export function fakeSlackApi(): FakeSlackApi {
  const config = getConfig();
  fake ??= new FakeSlackApi(
    providerConfig("slack")?.redirectUri ?? `${config.oauth.publicBaseUrl}${SLACK_CALLBACK_PATH}`,
  );
  return fake;
}

/** The Slack API for the configured mode. Callers check providerConfig("slack") first. */
export function slackApi(config: SlackConfig): SlackApi {
  if (config.mode === "fake") {
    return fakeSlackApi();
  }
  if (rest?.config !== config) {
    rest = { config, api: createSlackRestApi(config) };
  }
  return rest.api;
}
