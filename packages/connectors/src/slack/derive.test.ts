// The facts Slack actions derive, on their boundaries: who counts as outside the organization, which
// texts notify a whole channel, how a conversation reference resolves, and lookups that must fail the
// call rather than return facts that say "internal" or "not a DM" by omission.
import { describe, expect, it } from "vitest";

import { deriveFacts, runAction } from "../types.js";
import { isExternalSlackUser, mentionsEveryone, postMessage, readHistory } from "./actions.js";
import { slackError, type SlackClient, type SlackUser } from "./client.js";
import { FakeSlackClient, FakeSlackExecutor } from "./fake.js";
import { demoSlack, SLACK_DEMO_IDS } from "./seed.js";

const ids = SLACK_DEMO_IDS;

const viewer = { userId: "U1", teamId: "T1", team: "Acme", enterpriseId: null };
const member: SlackUser = {
  id: "U2",
  name: "x",
  teamId: "T1",
  enterpriseId: null,
  isStranger: false,
  isRestricted: false,
  isBot: false,
  deleted: false,
};

// A FakeSlackClient with some methods replaced.
function withOverrides(overrides: Partial<SlackClient>): { fake: FakeSlackClient; client: SlackClient } {
  const fake = new FakeSlackClient();
  return { fake, client: Object.assign(Object.create(fake) as FakeSlackClient, overrides) };
}

describe("who is outside the organization", () => {
  it("counts a user whose workspace Slack left out as outside", () => {
    expect(isExternalSlackUser({ ...member, teamId: "" }, viewer)).toBe(true);
    expect(isExternalSlackUser({ ...member, teamId: "" }, { ...viewer, enterpriseId: "E1" })).toBe(true);
  });

  it("never counts the connected user, and counts a guest even in the same workspace and Grid", () => {
    expect(isExternalSlackUser({ ...member, id: "U1", isStranger: true, teamId: "T9" }, viewer)).toBe(false);
    const grid = { ...viewer, enterpriseId: "E1" };
    expect(isExternalSlackUser({ ...member, enterpriseId: "E1", isRestricted: true }, grid)).toBe(true);
  });

  it("compares workspaces when only one side is in a Grid", () => {
    expect(isExternalSlackUser({ ...member, enterpriseId: "E1" }, viewer)).toBe(false);
    expect(isExternalSlackUser({ ...member, teamId: "T2", enterpriseId: "E1" }, viewer)).toBe(true);
    expect(isExternalSlackUser({ ...member, teamId: "T2" }, { ...viewer, enterpriseId: "E1" })).toBe(true);
  });

  it("a DM with a deleted or bot member of another workspace is still outside", async () => {
    const seed = demoSlack();
    seed.users = seed.users.map((user) => (user.id === ids.vendor ? { ...user, deleted: true, isBot: true } : user));
    const { facts } = await new FakeSlackExecutor({ seed }).run("slack.read_history", { channel: ids.vendorDm });
    expect(facts).toMatchObject({ is_dm: true, is_external: true });
  });
});

describe("whole-channel mentions", () => {
  it.each([
    ["<!CHANNEL> upper case", true],
    ["<!everyone|all>", true],
    ["(@here) at the start of a bracket", true],
    ["ship it @everyone!", true],
    ["line one\n@channel", true],
    ["🎉@here", true],
    ["@heretofore", false],
    ["ops@here.example", false],
    ["<@U0SAM0001> and <#C0GENERAL1|general>", false],
  ])("%j -> %s", (text, expected) => {
    expect(mentionsEveryone(text)).toBe(expected);
  });

  it("a reply's text is checked, not only a post's", async () => {
    const { facts } = await FakeSlackExecutor.demo().run("slack.reply_in_thread", {
      channel: "#eng",
      threadTs: "1765000100.000100",
      text: "fyi <!here|here>",
    });
    expect(facts).toMatchObject({ mentions_everyone: true, broadcasts_to_channel: false });
  });
});

describe("resolving the conversation", () => {
  it("an id-shaped name Slack does not know as an id is looked up as a name", async () => {
    const { facts, target } = await runAction(
      postMessage,
      { client: new FakeSlackClient(), tenantVerifiedDomains: [] },
      { channel: "GENERAL", text: "hi" },
    );
    expect(facts).toMatchObject({ channel_id: ids.general, channel_name: "general" });
    expect(target).toEqual({ channel_id: ids.general, channel: "#general" });
  });

  it("refuses a non-ASCII channel name and an over-long message before any lookup", () => {
    for (const channel of ["#café", "#ｇｅｎｅｒａｌ", "#general\u200b"]) {
      expect(postMessage.args.safeParse({ channel, text: "hi" }).success, channel).toBe(false);
    }
    expect(postMessage.args.safeParse({ channel: "#general", text: "x".repeat(40_001) }).success).toBe(false);
    expect(postMessage.args.safeParse({ channel: "#general", text: "🎉".repeat(10_000) }).success).toBe(true);
  });

  it("a refused conversations.info is not retried as a name", async () => {
    let nameLookups = 0;
    const { client } = withOverrides({
      getChannel: async () => {
        throw slackError("conversations.info", "missing_scope");
      },
      findChannelByName: async () => {
        nameLookups++;
        return null;
      },
    });
    await expect(
      deriveFacts(readHistory, { channel: ids.general, limit: 1 }, { client, tenantVerifiedDomains: [] }),
    ).rejects.toMatchObject({ status: 403, code: "missing_scope" });
    expect(nameLookups).toBe(0);
  });
});

describe("lookups fail closed", () => {
  it.each([
    ["auth.test", ids.teammateDm, { authTest: () => Promise.reject(slackError("auth.test", "ratelimited")) }],
    ["users.info", ids.teammateDm, { getUser: () => Promise.reject(slackError("users.info", "internal_error")) }],
    ["users.info", ids.groupDm, { getUser: () => Promise.reject(slackError("users.info", "user_not_found")) }],
    [
      "conversations.members",
      ids.groupDm,
      { groupDmMembers: () => Promise.reject(slackError("conversations.members", "fatal_error")) },
    ],
  ] as const)("a failed %s fails a post to %s without posting", async (_method, channel, overrides) => {
    const { fake, client } = withOverrides(overrides);
    await expect(
      runAction(postMessage, { client, tenantVerifiedDomains: [] }, { channel, text: "hi" }),
    ).rejects.toThrow(/Slack/);
    expect(fake.writes).toEqual([]);
  });

  it("a channel that is not a DM needs no member lookup", async () => {
    const { client } = withOverrides({
      authTest: () => Promise.reject(new Error("must not be called")),
      getUser: () => Promise.reject(new Error("must not be called")),
    });
    const ctx = { client, tenantVerifiedDomains: [] };
    expect(await deriveFacts(readHistory, { channel: ids.partners, limit: 1 }, ctx)).toMatchObject({
      is_dm: false,
      is_external: true,
    });
  });
});
