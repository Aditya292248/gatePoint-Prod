// The slice of the Slack Web API the actions use, as the SlackClient interface, and a fetch-based
// implementation of it. The gateway builds a SlackWebClient from the user's vaulted Slack user token
// (OAuth v2 user scopes, xoxp-); FakeSlackClient (fake.ts) stands in for it in tests and the demo.
//
// Slack answers almost every failure with HTTP 200 and {"ok": false, "error": "<code>"}; the client
// turns each into a SlackApiError with an HTTP-style status, so the gateway reads it like any other
// connector's error.
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, DEFAULT_USER_AGENT } from "../http.js";

// Slack user scopes (docs.slack.dev, each method's "Scopes" section). One scope per conversation
// type for reading and listing: channels (public), groups (private), im (DMs), mpim (group DMs).
export const SLACK_SCOPES = {
  channelsRead: "channels:read",
  groupsRead: "groups:read",
  imRead: "im:read",
  mpimRead: "mpim:read",
  channelsHistory: "channels:history",
  groupsHistory: "groups:history",
  imHistory: "im:history",
  mpimHistory: "mpim:history",
  searchRead: "search:read",
  chatWrite: "chat:write",
  reactionsWrite: "reactions:write",
  // users.info: whether the other person in a DM is outside the organization.
  usersRead: "users:read",
} as const;

// conversations.list and conversations.info, for every conversation type.
export const SLACK_CONVERSATION_READ_SCOPES: readonly string[] = [
  SLACK_SCOPES.channelsRead,
  SLACK_SCOPES.groupsRead,
  SLACK_SCOPES.imRead,
  SLACK_SCOPES.mpimRead,
];

// conversations.history, for every conversation type.
export const SLACK_HISTORY_SCOPES: readonly string[] = [
  SLACK_SCOPES.channelsHistory,
  SLACK_SCOPES.groupsHistory,
  SLACK_SCOPES.imHistory,
  SLACK_SCOPES.mpimHistory,
];

export const SLACK_CHANNEL_KINDS = ["public", "private", "im", "mpim"] as const;
export type SlackChannelKind = (typeof SLACK_CHANNEL_KINDS)[number];

export interface SlackChannel {
  // "C…" (public), "G…" (private, older ones), "D…" (DM).
  id: string;
  // Without "#". For an IM, "" (Slack gives none); for a group DM, Slack's "mpdm-…" name.
  name: string;
  kind: SlackChannelKind;
  // Shared with another organization through Slack Connect, or an invitation to share it is pending.
  isExtShared: boolean;
  isArchived: boolean;
  isMember: boolean;
  // For an IM: the other person's user id.
  userId: string | null;
}

export interface SlackUser {
  id: string;
  name: string;
  teamId: string;
  enterpriseId: string | null;
  // A user from another organization seen through a shared channel.
  isStranger: boolean;
  // A guest (single- or multi-channel).
  isRestricted: boolean;
  isBot: boolean;
  deleted: boolean;
}

// The user and workspace the token belongs to (auth.test).
export interface SlackIdentity {
  userId: string;
  teamId: string;
  team: string;
  enterpriseId: string | null;
}

export interface SlackMessage {
  ts: string;
  // The author's user id, or "" for a bot or integration message.
  user: string;
  text: string;
  threadTs: string | null;
  replyCount: number;
  botId: string | null;
  subtype: string | null;
}

// The channel a search match is in, with the flags search.messages returns. `flagsKnown` is false
// when Slack left the privacy flags out: the action then treats the channel as private.
export interface SlackSearchChannel {
  id: string;
  name: string;
  isPrivate: boolean;
  isIm: boolean;
  isMpim: boolean;
  isExtShared: boolean;
  flagsKnown: boolean;
}

export interface SlackSearchMatch {
  ts: string;
  text: string;
  user: string;
  username: string;
  permalink: string;
  channel: SlackSearchChannel;
}

export interface SlackListParams {
  kinds: readonly SlackChannelKind[];
  excludeArchived: boolean;
  limit: number;
  cursor?: string;
}

export interface SlackHistoryParams {
  channel: string;
  limit: number;
  cursor?: string;
  oldest?: string;
  latest?: string;
}

export interface SlackPostParams {
  channel: string;
  text: string;
  threadTs?: string;
  // With threadTs: also show the reply in the channel.
  replyBroadcast?: boolean;
}

export interface SlackClient {
  authTest(): Promise<SlackIdentity>;
  // A conversation by id. 404 when unknown or not visible to the user.
  getChannel(id: string): Promise<SlackChannel>;
  // A public or private channel by name (no "#"), or null when there is none the user can see.
  findChannelByName(name: string): Promise<SlackChannel | null>;
  listChannels(params: SlackListParams): Promise<{ channels: SlackChannel[]; nextCursor: string | null }>;
  // Newest first.
  history(
    params: SlackHistoryParams,
  ): Promise<{ messages: SlackMessage[]; hasMore: boolean; nextCursor: string | null }>;
  searchMessages(params: {
    query: string;
    count: number;
    page: number;
  }): Promise<{ matches: SlackSearchMatch[]; total: number; page: number; pages: number }>;
  postMessage(params: SlackPostParams): Promise<{ channel: string; ts: string }>;
  // 409 (code already_reacted) when the user already added this reaction.
  addReaction(params: { channel: string; timestamp: string; name: string }): Promise<void>;
  getUser(id: string): Promise<SlackUser>;
  // The user ids in a group DM (at most nine people). Throws rather than return part of a longer list.
  groupDmMembers(channelId: string): Promise<string[]>;
}

export type SlackApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is an HTTP-style status: 400 for input Slack refused, 401 for a bad,
// expired or revoked token, 403 for a missing scope or a conversation the user may not post in, 404
// for an unknown conversation, message or user, 409 for a reaction already added, 429 for a rate
// limit, 504 for a timeout and 502 when Slack could not be reached or failed itself. `code` is
// Slack's own error string ("channel_not_found", ...) when it sent one.
export class SlackApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: SlackApiErrorKind = "http",
    readonly code?: string,
  ) {
    super(message);
    this.name = "SlackApiError";
  }
}

const UNAUTHORIZED_CODES = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
]);
const FORBIDDEN_CODES = new Set([
  "missing_scope",
  "not_allowed_token_type",
  "not_in_channel",
  "is_archived",
  "restricted_action",
  "restricted_action_read_only_channel",
  "restricted_action_thread_only_channel",
  "restricted_action_non_threadable_channel",
  "cannot_reply_to_message",
  "ekm_access_denied",
  "team_access_not_granted",
  "thread_locked",
]);
const NOT_FOUND_CODES = new Set(["channel_not_found", "user_not_found", "message_not_found", "thread_not_found"]);
const UPSTREAM_FAILURE_CODES = new Set(["internal_error", "fatal_error", "service_unavailable", "request_timeout"]);

// The SlackApiError for {"ok": false, "error": code}.
export function slackError(method: string, code: string): SlackApiError {
  const message = `Slack ${method} failed: ${code}`;
  if (code === "ratelimited") return new SlackApiError(429, message, "rate_limited", code);
  if (UNAUTHORIZED_CODES.has(code)) return new SlackApiError(401, message, "http", code);
  if (FORBIDDEN_CODES.has(code)) return new SlackApiError(403, message, "http", code);
  if (NOT_FOUND_CODES.has(code)) return new SlackApiError(404, message, "http", code);
  if (code === "already_reacted") return new SlackApiError(409, message, "http", code);
  if (UPSTREAM_FAILURE_CODES.has(code)) return new SlackApiError(502, message, "network", code);
  return new SlackApiError(400, message, "http", code);
}

// ---- Web API implementation ---------------------------------------------------------------------

export const SLACK_API_URL = "https://slack.com/api";
// Channel names are looked up through conversations.list, at most this many pages of 200.
const NAME_LOOKUP_PAGES = 10;
// One page of conversations.members, far more than a group DM can hold.
const GROUP_DM_MEMBER_LIMIT = 100;
const NAME_LOOKUP_PAGE_SIZE = 200;

const KIND_TYPES: Record<SlackChannelKind, string> = {
  public: "public_channel",
  private: "private_channel",
  im: "im",
  mpim: "mpim",
};

export interface SlackWebClientOptions {
  // Returns the user's Slack token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://slack.com/api. A local test server in tests.
  apiUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
  userAgent?: string;
}

const channelJson = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    is_im: z.boolean().optional(),
    is_mpim: z.boolean().optional(),
    is_private: z.boolean().optional(),
    is_group: z.boolean().optional(),
    is_ext_shared: z.boolean().optional(),
    is_pending_ext_shared: z.boolean().optional(),
    is_archived: z.boolean().optional(),
    is_member: z.boolean().optional(),
    user: z.string().optional(),
  })
  .passthrough();

const messageJson = z
  .object({
    ts: z.string(),
    user: z.string().optional(),
    text: z.string().optional(),
    thread_ts: z.string().optional(),
    reply_count: z.number().optional(),
    bot_id: z.string().optional(),
    subtype: z.string().optional(),
  })
  .passthrough();

const userJson = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    team_id: z.string().optional(),
    is_stranger: z.boolean().optional(),
    is_restricted: z.boolean().optional(),
    is_ultra_restricted: z.boolean().optional(),
    is_bot: z.boolean().optional(),
    deleted: z.boolean().optional(),
    enterprise_user: z.object({ enterprise_id: z.string().optional() }).passthrough().optional(),
  })
  .passthrough();

const searchChannelJson = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    is_private: z.boolean().optional(),
    is_mpim: z.boolean().optional(),
    is_im: z.boolean().optional(),
    is_ext_shared: z.boolean().optional(),
    is_pending_ext_shared: z.boolean().optional(),
  })
  .passthrough();

const searchMatchJson = z
  .object({
    ts: z.string(),
    text: z.string().optional(),
    type: z.string().optional(),
    user: z.string().optional(),
    username: z.string().optional(),
    permalink: z.string().optional(),
    channel: searchChannelJson,
  })
  .passthrough();

const cursorJson = z.object({ next_cursor: z.string().optional() }).passthrough().optional();

export function toSlackChannel(json: z.infer<typeof channelJson>): SlackChannel {
  const kind: SlackChannelKind = json.is_im
    ? "im"
    : json.is_mpim
      ? "mpim"
      : json.is_private || json.is_group
        ? "private"
        : "public";
  return {
    id: json.id,
    name: kind === "im" ? "" : (json.name ?? ""),
    kind,
    isExtShared: Boolean(json.is_ext_shared || json.is_pending_ext_shared),
    isArchived: json.is_archived ?? false,
    // conversations.info leaves is_member out of IMs: a DM's own user is always in it.
    isMember: json.is_member ?? kind === "im",
    userId: json.user ?? null,
  };
}

function toMessage(json: z.infer<typeof messageJson>): SlackMessage {
  return {
    ts: json.ts,
    user: json.user ?? "",
    text: json.text ?? "",
    threadTs: json.thread_ts ?? null,
    replyCount: json.reply_count ?? 0,
    botId: json.bot_id ?? null,
    subtype: json.subtype ?? null,
  };
}

function toSearchMatch(json: z.infer<typeof searchMatchJson>): SlackSearchMatch {
  const channel = json.channel;
  // An IM match has type "im" and the other person's user id as channel.name (search.messages docs).
  const isIm = json.type === "im" || channel.is_im === true || channel.id.startsWith("D");
  return {
    ts: json.ts,
    text: json.text ?? "",
    user: json.user ?? "",
    username: json.username ?? "",
    permalink: json.permalink ?? "",
    channel: {
      id: channel.id,
      name: isIm ? "" : (channel.name ?? ""),
      isPrivate: channel.is_private ?? json.type === "group",
      isIm,
      isMpim: channel.is_mpim ?? false,
      isExtShared: Boolean(channel.is_ext_shared || channel.is_pending_ext_shared),
      flagsKnown: channel.is_private !== undefined && channel.is_ext_shared !== undefined,
    },
  };
}

function nextCursor(metadata: z.infer<typeof cursorJson>): string | null {
  const cursor = metadata?.next_cursor;
  return cursor ? cursor : null;
}

export class SlackWebClient implements SlackClient {
  private readonly apiUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(private readonly options: SlackWebClientOptions) {
    this.apiUrl = (options.apiUrl ?? SLACK_API_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  }

  // One Web API call as a form POST with the token as a Bearer header. Every failure, including a 200
  // with ok: false, becomes a SlackApiError; the body is then checked against `schema`.
  private async call<T extends z.ZodTypeAny>(
    method: string,
    params: Record<string, string | number | boolean | undefined>,
    schema: T,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) form.set(key, String(value));
    }
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(`${this.apiUrl}/${method}`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
          Authorization: `Bearer ${token}`,
          "User-Agent": this.userAgent,
        },
        body: form.toString(),
        signal,
      });
      text = await response.text();
    } catch (error) {
      if (signal.aborted) throw new SlackApiError(504, `Slack ${method} timed out`, "timeout");
      throw new SlackApiError(
        502,
        `Slack ${method} could not be reached: ${error instanceof Error ? error.message : String(error)}`,
        "network",
      );
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get("retry-after");
      throw new SlackApiError(
        429,
        `Slack ${method} is rate limited${retryAfter ? `; retry after ${retryAfter} s` : ""}`,
        "rate_limited",
        "ratelimited",
      );
    }
    if (response.status === 401) throw new SlackApiError(401, `Slack ${method} refused the token`, "http");

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new SlackApiError(502, `Slack ${method} answered ${response.status} without JSON`, "network");
    }
    const envelope = z.object({ ok: z.boolean(), error: z.string().optional() }).passthrough().safeParse(body);
    if (!envelope.success) {
      throw new SlackApiError(502, `Slack ${method} answered ${response.status} with an unexpected body`, "network");
    }
    if (!envelope.data.ok) throw slackError(method, (envelope.data.error ?? "unknown_error").slice(0, 64));
    if (!response.ok) throw new SlackApiError(502, `Slack ${method} answered ${response.status}`, "network");

    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new SlackApiError(502, `Slack ${method} answered with an unexpected shape`, "network");
    return parsed.data;
  }

  async authTest(): Promise<SlackIdentity> {
    const body = await this.call(
      "auth.test",
      {},
      z.object({
        user_id: z.string(),
        team_id: z.string(),
        team: z.string().optional(),
        enterprise_id: z.string().nullish(),
      }),
    );
    return {
      userId: body.user_id,
      teamId: body.team_id,
      team: body.team ?? "",
      enterpriseId: body.enterprise_id || null,
    };
  }

  async getChannel(id: string): Promise<SlackChannel> {
    const body = await this.call("conversations.info", { channel: id }, z.object({ channel: channelJson }));
    return toSlackChannel(body.channel);
  }

  async findChannelByName(name: string): Promise<SlackChannel | null> {
    const wanted = name.toLowerCase();
    let cursor: string | undefined;
    for (let page = 0; page < NAME_LOOKUP_PAGES; page++) {
      const { channels, nextCursor: next } = await this.listChannels({
        kinds: ["public", "private"],
        excludeArchived: false,
        limit: NAME_LOOKUP_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
      const found = channels.find((channel) => channel.name.toLowerCase() === wanted);
      if (found) return found;
      if (!next) return null;
      cursor = next;
    }
    return null;
  }

  async listChannels(params: SlackListParams): Promise<{ channels: SlackChannel[]; nextCursor: string | null }> {
    const body = await this.call(
      "conversations.list",
      {
        types: params.kinds.map((kind) => KIND_TYPES[kind]).join(","),
        exclude_archived: params.excludeArchived,
        limit: params.limit,
        cursor: params.cursor,
      },
      z.object({ channels: z.array(channelJson), response_metadata: cursorJson }),
    );
    return { channels: body.channels.map(toSlackChannel), nextCursor: nextCursor(body.response_metadata) };
  }

  async history(
    params: SlackHistoryParams,
  ): Promise<{ messages: SlackMessage[]; hasMore: boolean; nextCursor: string | null }> {
    const body = await this.call(
      "conversations.history",
      {
        channel: params.channel,
        limit: params.limit,
        cursor: params.cursor,
        oldest: params.oldest,
        latest: params.latest,
      },
      z.object({
        messages: z.array(messageJson),
        has_more: z.boolean().optional(),
        response_metadata: cursorJson,
      }),
    );
    return {
      messages: body.messages.map(toMessage),
      hasMore: body.has_more ?? false,
      nextCursor: nextCursor(body.response_metadata),
    };
  }

  async searchMessages(params: {
    query: string;
    count: number;
    page: number;
  }): Promise<{ matches: SlackSearchMatch[]; total: number; page: number; pages: number }> {
    const body = await this.call(
      "search.messages",
      { query: params.query, count: params.count, page: params.page, sort: "timestamp", sort_dir: "desc" },
      z.object({
        messages: z
          .object({
            matches: z.array(searchMatchJson),
            total: z.number().optional(),
            paging: z
              .object({ page: z.number(), pages: z.number(), total: z.number().optional() })
              .partial()
              .optional(),
          })
          .passthrough(),
      }),
    );
    const { matches, total, paging } = body.messages;
    return {
      matches: matches.map(toSearchMatch),
      total: total ?? paging?.total ?? matches.length,
      page: paging?.page ?? params.page,
      pages: paging?.pages ?? 1,
    };
  }

  async postMessage(params: SlackPostParams): Promise<{ channel: string; ts: string }> {
    const body = await this.call(
      "chat.postMessage",
      {
        channel: params.channel,
        text: params.text,
        thread_ts: params.threadTs,
        reply_broadcast: params.threadTs && params.replyBroadcast ? true : undefined,
      },
      z.object({ channel: z.string(), ts: z.string() }),
    );
    return { channel: body.channel, ts: body.ts };
  }

  async addReaction(params: { channel: string; timestamp: string; name: string }): Promise<void> {
    await this.call("reactions.add", params, z.object({}).passthrough());
  }

  async getUser(id: string): Promise<SlackUser> {
    const body = await this.call("users.info", { user: id }, z.object({ user: userJson }));
    const user = body.user;
    return {
      id: user.id,
      name: user.name ?? "",
      teamId: user.team_id ?? "",
      enterpriseId: user.enterprise_user?.enterprise_id ?? null,
      isStranger: user.is_stranger ?? false,
      isRestricted: Boolean(user.is_restricted || user.is_ultra_restricted),
      isBot: user.is_bot ?? false,
      deleted: user.deleted ?? false,
    };
  }

  async groupDmMembers(channelId: string): Promise<string[]> {
    const body = await this.call(
      "conversations.members",
      { channel: channelId, limit: GROUP_DM_MEMBER_LIMIT },
      z.object({ members: z.array(z.string()), response_metadata: cursorJson }),
    );
    // A group DM holds at most nine people, so a second page means this is not one: fail closed.
    if (nextCursor(body.response_metadata) || body.members.length >= GROUP_DM_MEMBER_LIMIT) {
      throw new SlackApiError(502, "Slack conversations.members listed more people than a group DM holds", "network");
    }
    return body.members;
  }
}

// The client the gateway's connector kit builds for one connection.
export function createSlackClient(options: SlackWebClientOptions): SlackClient {
  return new SlackWebClient(options);
}
