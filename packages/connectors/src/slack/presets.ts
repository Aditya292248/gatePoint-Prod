// The Slack condition presets: "Only these channels", "Ask before conversations with people outside
// my organization", "Ask before direct messages" and "Ask before notifying a whole channel". Each is
// an ordinary grid row on a fact the gateway derives from Slack itself (see actions.ts), so an agent
// cannot get around it by naming the channel by id instead of by name, or by a name in another case.
import type { ConditionPreset } from "../types.js";

// derived.channel_name is Slack's own name for the channel, without "#", and "" for a direct
// message, so a direct message is never one of the listed channels: "Only these channels" refuses it.
export function onlyChannelsPreset(doing: string): ConditionPreset {
  return {
    id: "only_channels",
    label: "Only these channels",
    description:
      "Refuses any other channel, and direct messages. You can change the condition to Ask once it is added.",
    field: "derived.channel_name",
    operator: "not_in",
    effect: "BLOCK",
    entryLabel: "Channel names (without #)",
    sentences: {
      BLOCK: `Can only ${doing} {values}`,
      ASK: `Will ask you before it can ${doing} a conversation other than {values}`,
      ALLOW: `Won't ask before it can ${doing} a conversation other than {values}`,
    },
  };
}

function sentencesFor(doing: string): ConditionPreset["sentences"] {
  return {
    ASK: `Will ask you before ${doing}`,
    BLOCK: `Blocked from ${doing}`,
    ALLOW: `Won't ask before ${doing}`,
  };
}

export function externalPreset(doing: string): ConditionPreset {
  return {
    id: "ask_external",
    label: "Ask before conversations with people outside my organization",
    description:
      "Holds a call on a Slack Connect channel, or a direct message with a guest or someone from another organization, until someone approves it.",
    field: "derived.is_external",
    operator: "equals",
    value: true,
    effect: "ASK",
    sentences: sentencesFor(`${doing} a conversation with people outside your organization`),
  };
}

export function directMessagePreset(doing: string): ConditionPreset {
  return {
    id: "ask_direct_messages",
    label: "Ask before direct messages",
    description: "Holds a call on a direct message or group DM until someone approves it.",
    field: "derived.is_dm",
    operator: "equals",
    value: true,
    effect: "ASK",
    sentences: sentencesFor(`${doing} a direct message`),
  };
}

export const NOTIFY_CHANNEL_PRESET: ConditionPreset = {
  id: "ask_notify_channel",
  label: "Ask before notifying a whole channel",
  description: "Holds a message that mentions @channel, @here or @everyone until someone approves it.",
  field: "derived.mentions_everyone",
  operator: "equals",
  value: true,
  effect: "ASK",
  sentences: sentencesFor("notifying a whole channel with @channel, @here or @everyone"),
};
