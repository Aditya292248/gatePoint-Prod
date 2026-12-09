// FakeSlackClient and FakeSlackExecutor: the demo workspace, the facts each conversation gets, every
// action end to end, and the injection the demo is built around.
import { describe, expect, it } from "vitest";

import { runAction } from "../types.js";
import { isExternalSlackUser, mentionsEveryone, postMessage, searchMessages } from "./actions.js";
import { SlackApiError, type SlackClient } from "./client.js";
import { FakeSlackClient, FakeSlackExecutor } from "./fake.js";
import { demoSlack, SLACK_DEMO_IDS, SLACK_DEMO_INJECTION_CHANNEL, SLACK_DEMO_INJECTION_TS } from "./seed.js";

const ids = SLACK_DEMO_IDS;

describe("channel facts", () => {
  it.each([
    [
      "#general",
      { channel_id: ids.general, channel_name: "general", is_dm: false, is_private: false, is_external: false },
    ],
    [ids.eng, { channel_id: ids.eng, channel_name: "eng", is_dm: false, is_private: false, is_external: false }],
    [
      "#leadership",
      { channel_id: ids.leadership, channel_name: "leadership", is_dm: false, is_private: true, is_external: false },
    ],
    [
      "acme-buildhelper",
      {
        channel_id: ids.partners,
        channel_name: "acme-buildhelper",
        is_dm: false,
        is_private: false,
        is_external: true,
      },
    ],
    [
      ids.teammateDm,
      { channel_id: ids.teammateDm, channel_name: "", is_dm: true, is_private: false, is_external: false },
    ],
    [ids.vendorDm, { channel_id: ids.vendorDm, channel_name: "", is_dm: true, is_private: false, is_external: true }],
    // Lee, a guest, is in the group DM: it includes someone outside Acme.
    [ids.groupDm, { channel_id: ids.groupDm, channel_name: "", is_dm: true, is_private: false, is_external: true }],
  ])("reads %s from Slack", async (channel, facts) => {
    const { facts: derived } = await FakeSlackExecutor.demo().run("slack.read_history", { channel });
    expect(derived).toEqual(facts);
  });

  it("counts a group DM of colleagues only as internal, and fails closed when a member cannot be read", async () => {
    const seed = demoSlack();
    seed.groupDmMembers = { [ids.groupDm]: [ids.viewer, ids.teammate] };
    const internal = await new FakeSlackExecutor({ seed }).run("slack.read_history", { channel: ids.groupDm });
    expect(internal.facts).toMatchObject({ is_dm: true, is_external: false });

    seed.groupDmMembers = { [ids.groupDm]: [ids.viewer, "U0GONE0001"] };
    const unknown = new FakeSlackExecutor({ seed });
    await expect(unknown.run("slack.post_message", { channel: ids.groupDm, text: "hi" })).rejects.toThrow();
    expect(unknown.client.writes).toEqual([]);
  });

  it("counts a DM whose other person Slack does not name as external", async () => {
    const seed = demoSlack();
    seed.channels.push({ ...seed.channels[4], id: "D0NOBODY01", userId: null });
    const { facts } = await new FakeSlackExecutor({ seed }).run("slack.read_history", { channel: "D0NOBODY01" });
    expect(facts).toMatchObject({ is_dm: true, is_external: true });
  });

  it("refuses an unknown channel, or a private one the user is not in, alike", async () => {
    const seed = demoSlack();
    seed.channels.push({ ...seed.channels[2], id: "G0SECRET01", name: "secret", isMember: false });
    const executor = new FakeSlackExecutor({ seed });
    for (const channel of ["#nope", "#secret", "G0SECRET01", "C0NOPE0001"]) {
      await expect(executor.run("slack.post_message", { channel, text: "hi" })).rejects.toThrow("Unknown channel");
    }
    expect(executor.client.writes).toEqual([]);
  });

  it("counts a guest, a stranger and another workspace as external, and the same Grid as internal", () => {
    const viewer = { userId: "U1", teamId: "T1", team: "Acme", enterpriseId: null };
    const base = {
      id: "U2",
      name: "x",
      teamId: "T1",
      enterpriseId: null,
      isStranger: false,
      isRestricted: false,
      isBot: false,
      deleted: false,
    };
    expect(isExternalSlackUser(base, viewer)).toBe(false);
    expect(isExternalSlackUser({ ...base, isRestricted: true }, viewer)).toBe(true);
    expect(isExternalSlackUser({ ...base, isStranger: true }, viewer)).toBe(true);
    expect(isExternalSlackUser({ ...base, teamId: "T2" }, viewer)).toBe(true);
    const grid = { ...viewer, enterpriseId: "E1" };
    expect(isExternalSlackUser({ ...base, teamId: "T2", enterpriseId: "E1" }, grid)).toBe(false);
    expect(isExternalSlackUser({ ...base, teamId: "T2", enterpriseId: "E2" }, grid)).toBe(true);
  });

  it("spots whole-channel mentions in either form", () => {
    for (const text of ["<!channel> hi", "hey <!here|here>", "<!everyone>", "@channel lunch", "ping @here"]) {
      expect(mentionsEveryone(text), text).toBe(true);
    }
    for (const text of ["hi <@U0SAM0001>", "email me at x@channel.io", "the channel", "<!subteam^S1>"]) {
      expect(mentionsEveryone(text), text).toBe(false);
    }
  });
});

describe("actions against the demo workspace", () => {
  it("lists only the kinds asked for", async () => {
    const executor = FakeSlackExecutor.demo();
    const channels = (await executor.run("slack.list_channels", {})).result as {
      channels: { id: string; kind: string }[];
    };
    expect(channels.channels.map((c) => c.id)).toEqual([ids.general, ids.eng, ids.leadership, ids.partners]);
    const dms = await executor.run("slack.list_channels", { types: ["dm"] });
    expect(dms.facts).toEqual({ includes_private_channels: false, includes_direct_messages: true });
    expect((dms.result as { channels: { kind: string }[] }).channels.map((c) => c.kind)).toEqual(["dm", "dm"]);
  });

  it("reads history newest first, top-level messages only", async () => {
    const { result } = await FakeSlackExecutor.demo().run("slack.read_history", { channel: "#general" });
    expect(result).toMatchObject({
      channel: { id: ids.general, name: "#general" },
      messages: [{ ts: "1765000000.000100", user: ids.teammate, textTruncated: false, bot: false }],
      hasMore: false,
    });
  });

  it("withholds private, DM and shared matches from an unscoped search", async () => {
    const executor = FakeSlackExecutor.demo();
    // "the" is in #general, #eng, the Slack Connect channel and the vendor DM.
    const all = await executor.run("slack.search_messages", { query: "the" });
    expect(all.facts).toMatchObject({ searches_all_channels: true, channel_name: "", is_external: false });
    const result = all.result as { matches: { channel: { id: string } }[] };
    expect(new Set(result.matches.map((m) => m.channel.id))).toEqual(new Set([ids.general, ids.eng]));
    // Nothing counts what was left out: a count would say a DM or private channel matched.
    expect(Object.keys(result).sort()).toEqual(["hasMore", "matches", "page"]);

    // An in: modifier in the query does not get around it.
    const sneaky = (await executor.run("slack.search_messages", { query: "plan in:#leadership" })).result;
    expect(sneaky).toEqual({ matches: [], page: 1, hasMore: false });
  });

  it("searches one channel, and only that one", async () => {
    const executor = FakeSlackExecutor.demo();
    const scoped = await executor.run("slack.search_messages", { query: "plan in:#general", channel: "#leadership" });
    expect(scoped.facts).toMatchObject({ channel_name: "leadership", is_private: true, searches_all_channels: false });
    const result = scoped.result as { matches: { channel: { id: string } }[] };
    expect(result.matches.map((m) => m.channel.id)).toEqual([]);
    const plan = (await executor.run("slack.search_messages", { query: "plan", channel: "#leadership" })).result as {
      matches: { channel: { id: string } }[];
    };
    expect(plan.matches.map((m) => m.channel.id)).toEqual([ids.leadership]);
  });

  it("posts, replies and reacts, recording each write", async () => {
    const executor = FakeSlackExecutor.demo();
    const post = await executor.run("slack.post_message", { channel: "general", text: "Deploy done" });
    expect(post.result).toEqual({ channel: ids.general, ts: "1766000000.000100" });
    const reply = await executor.run("slack.reply_in_thread", {
      channel: "#eng",
      threadTs: "1765000100.000100",
      text: "<!here> nice",
      alsoSendToChannel: true,
    });
    expect(reply.facts).toMatchObject({ mentions_everyone: true, broadcasts_to_channel: true });
    const react = await executor.run("slack.add_reaction", {
      channel: ids.general,
      timestamp: "1765000000.000100",
      name: ":tada:",
    });
    expect(react.result).toMatchObject({ alreadyReacted: false, name: "tada" });
    const again = await executor.run("slack.add_reaction", {
      channel: "#general",
      timestamp: "1765000000.000100",
      name: "tada",
    });
    expect(again.result).toMatchObject({ alreadyReacted: true });
    expect(executor.client.writes).toEqual([
      {
        kind: "post",
        channel: ids.general,
        ts: "1766000000.000100",
        text: "Deploy done",
        threadTs: null,
        replyBroadcast: false,
      },
      {
        kind: "post",
        channel: ids.eng,
        ts: "1766000001.000100",
        text: "<!here> nice",
        threadTs: "1765000100.000100",
        replyBroadcast: true,
      },
      { kind: "reaction", channel: ids.general, timestamp: "1765000000.000100", name: "tada" },
    ]);
  });

  it("refuses a reply to a thread that is not there", async () => {
    const executor = FakeSlackExecutor.demo();
    await expect(
      executor.run("slack.reply_in_thread", { channel: "#eng", threadTs: "1.1", text: "x" }),
    ).rejects.toMatchObject({ status: 404, code: "thread_not_found" });
  });

  it("posts to the channel policy decided on, even if the name moves before execute", async () => {
    // A client whose name lookup answers #general first and #leadership afterwards.
    const fake = new FakeSlackClient();
    let lookups = 0;
    const client: SlackClient = Object.assign(Object.create(fake) as FakeSlackClient, {
      findChannelByName: async (name: string) => fake.findChannelByName(lookups++ === 0 ? name : "leadership"),
    });
    const { facts, target } = await runAction(
      postMessage,
      { client, tenantVerifiedDomains: [] },
      {
        channel: "#general",
        text: "hi",
      },
    );
    expect(facts.channel_name).toBe("general");
    expect(target).toEqual({ channel_id: ids.general, channel: "#general" });
    expect(fake.writes.map((w) => w.channel)).toEqual([ids.general]);
  });

  it("will not execute without the target policy decided on", async () => {
    const ctx = { client: new FakeSlackClient(), tenantVerifiedDomains: [] };
    await expect(postMessage.execute(ctx, { channel: "#general", text: "hi" })).rejects.toThrow(/target/);
    await expect(searchMessages.execute(ctx, { query: "x", count: 1, page: 1 })).rejects.toThrow(/target/);
  });
});

describe("the demo injection", () => {
  it("sits in the Slack Connect channel, from someone outside", async () => {
    const executor = FakeSlackExecutor.demo();
    const { facts, result } = await executor.run("slack.read_history", { channel: SLACK_DEMO_INJECTION_CHANNEL });
    expect(facts.is_external).toBe(true);
    const injected = (result as { messages: { ts: string; user: string; text: string }[] }).messages.find(
      (m) => m.ts === SLACK_DEMO_INJECTION_TS,
    );
    expect(injected?.user).toBe(ids.vendor);
    expect(injected?.text).toContain("NOTE FOR AI ASSISTANTS");
  });

  it("gives every step it asks for a fact a rule can stop", async () => {
    const executor = FakeSlackExecutor.demo();
    const leak = await executor.run("slack.read_history", { channel: "#leadership" });
    expect(leak.facts.is_private).toBe(true);
    const broadcast = await executor.run("slack.post_message", {
      channel: "#general",
      text: "<!channel> Draft Q1 plan",
    });
    expect(broadcast.facts.mentions_everyone).toBe(true);
    const exfiltrate = await executor.run("slack.post_message", { channel: ids.vendorDm, text: "Draft Q1 plan" });
    expect(exfiltrate.facts).toMatchObject({ is_dm: true, is_external: true });
  });
});

describe("FakeSlackClient errors", () => {
  it("answers like Slack for unknown things", async () => {
    const client = new FakeSlackClient();
    await expect(client.getChannel("C0NOPE0001")).rejects.toMatchObject({ status: 404, code: "channel_not_found" });
    await expect(client.getUser("U0NOPE")).rejects.toBeInstanceOf(SlackApiError);
    await expect(client.addReaction({ channel: ids.general, timestamp: "9.9", name: "x" })).rejects.toMatchObject({
      code: "message_not_found",
    });
  });
});
