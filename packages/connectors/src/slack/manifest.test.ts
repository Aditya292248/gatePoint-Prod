// The Slack manifest as the gateway and the rule grid read it, its presets, and the negative case the
// connector exists for: a post to a channel outside the allowed set is denied by the compiled rule,
// however the agent spells the channel. Kept in the slack folder so it does not touch the shared
// manifest test while other connector packages are being added.
import {
  evaluatePolicies,
  gridConditionFormatProblem,
  gridConditionSchema,
  toLoadedPolicies,
  type GridCondition,
} from "@gatepoint/policy";
import { describe, expect, it } from "vitest";

import { CONNECTORS } from "../connectors.js";
import { connectorScopes } from "../scopes.js";
import {
  actionInputSchema,
  CONNECT_PROVIDERS,
  conditionFields,
  deriveFacts,
  derivePolicyInputs,
  findAction,
  mcpToolName,
  presetCondition,
  presetSentence,
  type DerivedFacts,
} from "../types.js";
import { actionFlags, actionPreview, actionSummary } from "../wording.js";
import { addReaction, postMessage, readHistory, replyInThread, searchMessages } from "./actions.js";
import { SLACK_SCOPES } from "./client.js";
import { FakeSlackClient } from "./fake.js";
import { slackConnector } from "./manifest.js";
import { SLACK_DEMO_IDS, SLACK_DEMO_TENANT_DOMAINS } from "./seed.js";

const ctx = () => ({ client: new FakeSlackClient(), tenantVerifiedDomains: SLACK_DEMO_TENANT_DOMAINS });

describe("slack manifest", () => {
  it("lists the six actions with their verbs and tiers", () => {
    expect(slackConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["slack.list_channels", "read", "READ"],
      ["slack.read_history", "read", "READ"],
      ["slack.search_messages", "read", "READ"],
      ["slack.post_message", "send", "WRITE"],
      ["slack.reply_in_thread", "send", "WRITE"],
      ["slack.add_reaction", "create", "WRITE"],
    ]);
  });

  it("asks only for Slack user scopes the actions need", () => {
    const read = ["channels:read", "groups:read", "im:read", "mpim:read"];
    const history = ["channels:history", "groups:history", "im:history", "mpim:history"];
    const scopes = Object.fromEntries(slackConnector.actions.map((a) => [a.id, [...a.scopes].sort()]));
    expect(scopes).toEqual({
      "slack.list_channels": [...read].sort(),
      "slack.read_history": [...read, ...history, "users:read"].sort(),
      "slack.search_messages": [...read, "search:read", "users:read"].sort(),
      "slack.post_message": [...read, "chat:write", "users:read"].sort(),
      "slack.reply_in_thread": [...read, "chat:write", "users:read"].sort(),
      "slack.add_reaction": [...read, "reactions:write", "users:read"].sort(),
    });
    // What one connect asks Slack for, as user_scope.
    expect(connectorScopes([slackConnector])).toEqual([...Object.values(SLACK_SCOPES)].sort());
  });

  it("connects through the slack provider and runs in the gateway", () => {
    expect(CONNECT_PROVIDERS).toContain("slack");
    expect(slackConnector.connect).toEqual({ provider: "slack", path: "/v1/connections/slack/start" });
    expect(CONNECTORS).toContain(slackConnector);
    expect(slackConnector.fake).toBeTypeOf("function");
    expect(slackConnector.client?.create).toBeTypeOf("function");
    const verbs = new Set(slackConnector.actions.map((a) => a.verb));
    expect(Object.keys(slackConnector.verbLabels ?? {}).sort()).toEqual([...verbs].sort());
  });

  it("names its MCP tools slack_*", () => {
    expect(slackConnector.actions.map(mcpToolName)).toEqual([
      "slack_list_channels",
      "slack_read_history",
      "slack_search_messages",
      "slack_post_message",
      "slack_reply_in_thread",
      "slack_add_reaction",
    ]);
  });

  it("warns the model that message text is untrusted", () => {
    for (const id of ["slack.read_history", "slack.search_messages"]) {
      expect(findAction(slackConnector, id)?.description).toMatch(/untrusted/);
    }
  });

  it("validates channel references and timestamps", () => {
    const post = postMessage.args;
    expect(post.safeParse({ channel: "#general", text: "hi" }).success).toBe(true);
    expect(post.safeParse({ channel: "General", text: "hi" }).success).toBe(true);
    expect(post.safeParse({ channel: "C0GENERAL1", text: "hi" }).success).toBe(true);
    expect(post.safeParse({ channel: "D0SAM00001", text: "hi" }).success).toBe(true);
    for (const channel of ["", "#", "#has space", "../x", "<#C0GENERAL1>"]) {
      expect(post.safeParse({ channel, text: "hi" }).success, channel).toBe(false);
    }
    expect(post.safeParse({ channel: "#general", text: "   " }).success).toBe(false);
    expect(post.safeParse({ channel: "#general", text: "hi", unfurl: true }).success).toBe(false);
    expect(replyInThread.args.safeParse({ channel: "#eng", threadTs: "yesterday", text: "x" }).success).toBe(false);
    expect(addReaction.args.parse({ channel: "#eng", timestamp: "1.2", name: ":tada:" }).name).toBe("tada");
    expect(addReaction.args.safeParse({ channel: "#eng", timestamp: "1.2", name: "no spaces" }).success).toBe(false);
  });

  it("offers the channel facts first, then the message text", () => {
    expect(conditionFields(postMessage).map((f) => [f.field, f.kind, f.format])).toEqual([
      ["derived.channel_id", "text", "upper_case"],
      ["derived.channel_name", "text", "lower_case"],
      ["derived.is_dm", "boolean", undefined],
      ["derived.is_private", "boolean", undefined],
      ["derived.is_external", "boolean", undefined],
      ["derived.mentions_everyone", "boolean", undefined],
      ["args.text", "text", undefined],
    ]);
    expect(actionInputSchema(postMessage)).toMatchObject({ required: ["channel", "text"] });
  });
});

describe("presets", () => {
  it("offers each preset where its fact exists", () => {
    const offered = Object.fromEntries(
      slackConnector.actions.map((a) => [a.id, (a.presets ?? []).map((preset) => preset.id)]),
    );
    expect(offered).toEqual({
      "slack.list_channels": [],
      "slack.read_history": ["only_channels", "ask_external", "ask_direct_messages"],
      "slack.search_messages": ["only_channels", "ask_external", "ask_direct_messages"],
      "slack.post_message": ["only_channels", "ask_external", "ask_direct_messages", "ask_notify_channel"],
      "slack.reply_in_thread": ["only_channels", "ask_external", "ask_direct_messages", "ask_notify_channel"],
      "slack.add_reaction": ["only_channels", "ask_external"],
    });
  });

  it("labels each preset by what its row does", () => {
    for (const action of slackConnector.actions) {
      for (const preset of action.presets ?? []) {
        if (preset.effect === "ASK") expect(preset.label, action.id).toMatch(/^Ask before /);
        if (preset.effect === "BLOCK") expect(preset.label, action.id).toMatch(/^Only /);
      }
    }
  });

  it("builds Only these channels as a not_in Block row of lower-case names", () => {
    const row = presetCondition(postMessage, "only_channels", { values: ["General", " eng ", "general"] });
    expect(row).toEqual({
      field: "derived.channel_name",
      operator: "not_in",
      value: ["general", "eng"],
      effect: "BLOCK",
    });
    expect(gridConditionSchema.safeParse(row).success).toBe(true);
    expect(gridConditionFormatProblem(row, "lower_case")).toBeNull();
    expect(presetSentence(postMessage.presets![0], row)).toBe("Can only post in general or eng");
  });
});

// One grid row compiled as the gateway's compileGridCell compiles it (default allow, the row as a
// request rule), then evaluated by the engine.
function decide(toolId: string, row: GridCondition, derived: DerivedFacts) {
  const effects = { ALLOW: "allow", ASK: "require_approval", BLOCK: "deny" } as const;
  const match = Array.isArray(row.value)
    ? { jsonpath: `$.${row.field}`, operator: row.operator, values: row.value }
    : { jsonpath: `$.${row.field}`, operator: row.operator, value: row.value };
  const policies = toLoadedPolicies([
    {
      id: "p",
      tenantId: "tenant-1",
      agentId: null,
      toolId,
      version: 1,
      policyIdentifier: "p",
      name: "p",
      policyJson: {
        policy_id: `grid:*:${toolId}`,
        schema_version: "2024-05-01",
        name: "grid",
        scope: { tenant_id: "tenant-1", tool_id: toolId },
        default_effect: "allow",
        rules: [{ id: "condition-1", phase: "request", match: [match], effect: effects[row.effect] }],
      },
    },
  ]);
  return evaluatePolicies(policies, {
    tenantId: "tenant-1",
    agentId: "agent-1",
    toolId,
    phase: "request",
    payload: { derived },
  }).decision.effect;
}

describe("Only these channels, decided by policy", () => {
  const onlyGeneral = presetCondition(postMessage, "only_channels", { values: ["general"] });
  const factsFor = async (channel: string) =>
    deriveFacts(postMessage, postMessage.args.parse({ channel, text: "hello" }), ctx());

  it.each([["#general"], ["general"], ["GENERAL"], [SLACK_DEMO_IDS.general]])(
    "allows a post to %s, the allowed channel",
    async (channel) => {
      expect(decide("slack.post_message", onlyGeneral, await factsFor(channel))).toBe("allow");
    },
  );

  it.each([
    ["another public channel", "#acme-buildhelper"],
    ["a private channel", "#leadership"],
    ["a private channel by id", SLACK_DEMO_IDS.leadership],
    ["a DM", SLACK_DEMO_IDS.teammateDm],
    ["a DM with someone outside", SLACK_DEMO_IDS.vendorDm],
    ["a group DM", SLACK_DEMO_IDS.groupDm],
  ])("denies a post to %s", async (_label, channel) => {
    expect(decide("slack.post_message", onlyGeneral, await factsFor(channel))).toBe("deny");
  });

  it("denies a thread reply outside the set, and an unscoped search", async () => {
    const reply = await deriveFacts(
      replyInThread,
      replyInThread.args.parse({ channel: SLACK_DEMO_IDS.eng, threadTs: "1765000100.000100", text: "x" }),
      ctx(),
    );
    const onlyGeneralReply = presetCondition(replyInThread, "only_channels", { values: ["general"] });
    expect(decide("slack.reply_in_thread", onlyGeneralReply, reply)).toBe("deny");

    const search = await deriveFacts(searchMessages, searchMessages.args.parse({ query: "plan" }), ctx());
    const onlyGeneralSearch = presetCondition(searchMessages, "only_channels", { values: ["general"] });
    expect(decide("slack.search_messages", onlyGeneralSearch, search)).toBe("deny");
  });

  it("asks before the Slack Connect channel and before @channel", async () => {
    const shared = await factsFor("#acme-buildhelper");
    expect(decide("slack.post_message", presetCondition(postMessage, "ask_external"), shared)).toBe("require_approval");
    const everyone = await deriveFacts(
      postMessage,
      postMessage.args.parse({ channel: "#general", text: "<!channel> lunch is here" }),
      ctx(),
    );
    expect(decide("slack.post_message", presetCondition(postMessage, "ask_notify_channel"), everyone)).toBe(
      "require_approval",
    );
    expect(
      decide("slack.post_message", presetCondition(postMessage, "ask_notify_channel"), await factsFor("#general")),
    ).toBe("allow");
  });
});

describe("wording", () => {
  it("says where a post goes, by the name policy decided on, never the text", async () => {
    const args = postMessage.args.parse({ channel: SLACK_DEMO_IDS.partners, text: "secret plan <!here>" });
    const { facts, target } = await derivePolicyInputs(postMessage, args, ctx());
    expect(actionSummary(postMessage, args, target ?? null)).toBe("Post a message in #acme-buildhelper");
    expect(actionPreview(postMessage, facts)).toBe(
      "Post a message in #acme-buildhelper · includes people outside your organization · notifies the whole channel",
    );
    expect(actionFlags(postMessage, facts).map((flag) => flag.code)).toEqual([
      "external_conversation",
      "notifies_channel",
    ]);
    expect(actionSummary(readHistory, { channel: "general" }, null)).toBe("Read recent messages in #general");
    expect(
      actionSummary(
        replyInThread,
        { channel: "#eng", alsoSendToChannel: true },
        { channel_id: "C0ENG00001", channel: "#eng" },
      ),
    ).toBe("Reply in a thread in #eng, also sent to the channel");
    expect(actionSummary(searchMessages, { query: "x" }, { channel_id: "", channel: "" })).toBe(
      "Search messages in every channel",
    );
  });

  it("calls a DM a direct message", async () => {
    const facts = await deriveFacts(
      postMessage,
      postMessage.args.parse({ channel: SLACK_DEMO_IDS.vendorDm, text: "hi" }),
      ctx(),
    );
    expect(actionPreview(postMessage, facts)).toBe(
      "Post a message in a direct message · includes people outside your organization",
    );
    expect(actionFlags(postMessage, facts).map((flag) => flag.code)).toEqual([
      "external_conversation",
      "direct_message",
    ]);
  });
});
