// An in-memory Slack for tests, CI and the offline demo. FakeSlackClient implements SlackClient over a
// seeded workspace (users, conversations, messages) and records every write; FakeSlackExecutor runs
// the Slack actions against it. It answers the way Slack does where the actions depend on it: a
// conversation by id, a channel by name, channel_not_found for anything unknown or a private
// conversation the user is not in, already_reacted for a repeated reaction, and search results that
// carry the channel's privacy and sharing flags.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  slackError,
  type SlackChannel,
  type SlackClient,
  type SlackHistoryParams,
  type SlackIdentity,
  type SlackListParams,
  type SlackMessage,
  type SlackPostParams,
  type SlackSearchMatch,
  type SlackUser,
} from "./client.js";
import { slackConnector } from "./manifest.js";
import { demoSlack, SLACK_DEMO_TENANT_DOMAINS, type SlackSeed } from "./seed.js";

export type FakeSlackWrite =
  | { kind: "post"; channel: string; ts: string; text: string; threadTs: string | null; replyBroadcast: boolean }
  | { kind: "reaction"; channel: string; timestamp: string; name: string };

// Fake timestamps for new messages, after every seeded one.
const FIRST_FAKE_TS = 1_766_000_000;

export class FakeSlackClient implements SlackClient {
  private readonly identity: SlackIdentity;
  private readonly users: Map<string, SlackUser>;
  private readonly channels: Map<string, SlackChannel>;
  private readonly messages: Map<string, SlackMessage[]>;
  private readonly groupDms: Map<string, string[]>;
  private readonly reactions = new Set<string>();
  readonly writes: FakeSlackWrite[] = [];
  private nextTs = FIRST_FAKE_TS;

  constructor(seed: SlackSeed = demoSlack()) {
    this.identity = { ...seed.identity };
    this.users = new Map(seed.users.map((user) => [user.id, { ...user }]));
    this.channels = new Map(seed.channels.map((channel) => [channel.id, { ...channel }]));
    this.messages = new Map(
      seed.channels.map((channel) => [channel.id, (seed.messages[channel.id] ?? []).map((m) => ({ ...m }))]),
    );
    this.groupDms = new Map(Object.entries(seed.groupDmMembers ?? {}).map(([id, members]) => [id, [...members]]));
  }

  // A private conversation the user is not in is invisible, as in Slack.
  private visible(channel: SlackChannel): boolean {
    return channel.kind === "public" || channel.isMember;
  }

  private channel(method: string, id: string): SlackChannel {
    const channel = this.channels.get(id);
    if (!channel || !this.visible(channel)) throw slackError(method, "channel_not_found");
    return channel;
  }

  // Messages in a channel, oldest first (tests).
  messagesIn(channelId: string): SlackMessage[] {
    return [...(this.messages.get(channelId) ?? [])];
  }

  async authTest(): Promise<SlackIdentity> {
    return { ...this.identity };
  }

  async getChannel(id: string): Promise<SlackChannel> {
    return { ...this.channel("conversations.info", id) };
  }

  async findChannelByName(name: string): Promise<SlackChannel | null> {
    const wanted = name.toLowerCase();
    for (const channel of this.channels.values()) {
      if (
        (channel.kind === "public" || channel.kind === "private") &&
        this.visible(channel) &&
        channel.name === wanted
      ) {
        return { ...channel };
      }
    }
    return null;
  }

  async listChannels(params: SlackListParams): Promise<{ channels: SlackChannel[]; nextCursor: string | null }> {
    const all = [...this.channels.values()].filter(
      (channel) =>
        this.visible(channel) && params.kinds.includes(channel.kind) && !(params.excludeArchived && channel.isArchived),
    );
    const start = params.cursor ? Number.parseInt(params.cursor, 10) || 0 : 0;
    const page = all.slice(start, start + params.limit);
    const next = start + params.limit < all.length ? String(start + params.limit) : null;
    return { channels: page.map((channel) => ({ ...channel })), nextCursor: next };
  }

  async history(
    params: SlackHistoryParams,
  ): Promise<{ messages: SlackMessage[]; hasMore: boolean; nextCursor: string | null }> {
    this.channel("conversations.history", params.channel);
    const newestFirst = this.messagesIn(params.channel)
      .filter((message) => message.threadTs === null || message.threadTs === message.ts)
      .filter((message) => (params.oldest ? Number(message.ts) > Number(params.oldest) : true))
      .filter((message) => (params.latest ? Number(message.ts) < Number(params.latest) : true))
      .reverse();
    const start = params.cursor ? Number.parseInt(params.cursor, 10) || 0 : 0;
    const page = newestFirst.slice(start, start + params.limit);
    const more = start + params.limit < newestFirst.length;
    return { messages: page, hasMore: more, nextCursor: more ? String(start + params.limit) : null };
  }

  // Every word must appear (any case); `in:#name` keeps one channel, other modifiers are ignored.
  async searchMessages(params: {
    query: string;
    count: number;
    page: number;
  }): Promise<{ matches: SlackSearchMatch[]; total: number; page: number; pages: number }> {
    const tokens = params.query.split(/\s+/).filter(Boolean);
    const inChannel = tokens
      .find((token) => token.startsWith("in:#"))
      ?.slice(4)
      .toLowerCase();
    const words = tokens.filter((token) => !/^[a-z]+:/i.test(token)).map((word) => word.toLowerCase());
    const matches: SlackSearchMatch[] = [];
    for (const channel of this.channels.values()) {
      if (!this.visible(channel) || (inChannel !== undefined && channel.name !== inChannel)) continue;
      for (const message of this.messagesIn(channel.id)) {
        const text = message.text.toLowerCase();
        if (!words.every((word) => text.includes(word))) continue;
        matches.push({
          ts: message.ts,
          text: message.text,
          user: message.user,
          username: this.users.get(message.user)?.name ?? "",
          permalink: `https://acme.slack.com/archives/${channel.id}/p${message.ts.replace(".", "")}`,
          channel: {
            id: channel.id,
            name: channel.kind === "im" ? "" : channel.name,
            isPrivate: channel.kind === "private" || channel.kind === "mpim",
            isIm: channel.kind === "im",
            isMpim: channel.kind === "mpim",
            isExtShared: channel.isExtShared,
            flagsKnown: true,
          },
        });
      }
    }
    matches.sort((a, b) => Number(b.ts) - Number(a.ts));
    const pages = Math.max(1, Math.ceil(matches.length / params.count));
    const start = (params.page - 1) * params.count;
    return { matches: matches.slice(start, start + params.count), total: matches.length, page: params.page, pages };
  }

  async postMessage(params: SlackPostParams): Promise<{ channel: string; ts: string }> {
    const channel = this.channel("chat.postMessage", params.channel);
    if (channel.isArchived) throw slackError("chat.postMessage", "is_archived");
    if (params.threadTs && !this.messagesIn(channel.id).some((message) => message.ts === params.threadTs)) {
      throw slackError("chat.postMessage", "thread_not_found");
    }
    const ts = `${this.nextTs++}.000100`;
    const list = this.messages.get(channel.id) ?? [];
    list.push({
      ts,
      user: this.identity.userId,
      text: params.text,
      threadTs: params.threadTs ?? null,
      replyCount: 0,
      botId: null,
      subtype: null,
    });
    this.messages.set(channel.id, list);
    this.writes.push({
      kind: "post",
      channel: channel.id,
      ts,
      text: params.text,
      threadTs: params.threadTs ?? null,
      replyBroadcast: Boolean(params.threadTs && params.replyBroadcast),
    });
    return { channel: channel.id, ts };
  }

  async addReaction(params: { channel: string; timestamp: string; name: string }): Promise<void> {
    const channel = this.channel("reactions.add", params.channel);
    if (!this.messagesIn(channel.id).some((message) => message.ts === params.timestamp)) {
      throw slackError("reactions.add", "message_not_found");
    }
    const key = `${channel.id}|${params.timestamp}|${params.name}`;
    if (this.reactions.has(key)) throw slackError("reactions.add", "already_reacted");
    this.reactions.add(key);
    this.writes.push({ kind: "reaction", channel: channel.id, timestamp: params.timestamp, name: params.name });
  }

  async getUser(id: string): Promise<SlackUser> {
    const user = this.users.get(id);
    if (!user) throw slackError("users.info", "user_not_found");
    return { ...user };
  }

  async groupDmMembers(channelId: string): Promise<string[]> {
    const channel = this.channel("conversations.members", channelId);
    // A group DM the seed gives no members is an error, never "nobody outside": fail closed.
    const members = this.groupDms.get(channel.id);
    if (!members) throw slackError("conversations.members", "channel_not_found");
    return [...members];
  }
}

export class FakeSlackExecutor {
  readonly client: FakeSlackClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(options: { client?: FakeSlackClient; seed?: SlackSeed; tenantVerifiedDomains?: readonly string[] } = {}) {
    this.client = options.client ?? new FakeSlackClient(options.seed ?? demoSlack());
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? [];
  }

  // An executor over the demo workspace, including the prompt-injection message, with acme.com verified.
  static demo(): FakeSlackExecutor {
    return new FakeSlackExecutor({ tenantVerifiedDomains: SLACK_DEMO_TENANT_DOMAINS });
  }

  context(): ActionContext<SlackClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = slackConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Slack action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
