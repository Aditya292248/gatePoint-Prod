// How the dashboard words Slack actions for a reviewer: where the message goes, as policy decided it
// (the recorded target, so a channel named by id reads by its name). Never the message text.
import type { ActionTarget, ActionWording, ApprovalFlag, DerivedFacts } from "../types.js";
import { displayText } from "../wording.js";

// "#general", "a direct message", from the target policy decided on, else from the args as given.
function where(args: Readonly<Record<string, unknown>>, target: ActionTarget | null): string {
  if (target?.channel) return displayText(target.channel, 60);
  const ref = displayText(args.channel, 60);
  return ref.startsWith("#") || /^[CGD][A-Z0-9]+$/.test(ref) ? ref : `#${ref}`;
}

// The same from the facts alone, for the rule preview.
function factsWhere(derived: DerivedFacts): string {
  if (derived.is_dm === true) return "a direct message";
  return typeof derived.channel_name === "string" && derived.channel_name !== ""
    ? `#${displayText(derived.channel_name, 60)}`
    : "a channel";
}

function notes(derived: DerivedFacts): string {
  const parts = [
    derived.is_external === true ? "includes people outside your organization" : "",
    derived.mentions_everyone === true ? "notifies the whole channel" : "",
    derived.broadcasts_to_channel === true ? "also sent to the channel" : "",
  ].filter(Boolean);
  return parts.map((part) => ` · ${part}`).join("");
}

function flags(derived: DerivedFacts): ApprovalFlag[] {
  return [
    ...(derived.is_external === true ? [{ code: "external_conversation", label: "Outside your organization" }] : []),
    ...(derived.is_dm === true ? [{ code: "direct_message", label: "Direct message" }] : []),
    ...(derived.mentions_everyone === true ? [{ code: "notifies_channel", label: "Notifies the whole channel" }] : []),
  ];
}

export const SLACK_WORDING = {
  listChannels: {
    phrase: "list Slack channels",
    noun: "Slack list channels",
  },
  readHistory: {
    phrase: "read Slack messages",
    noun: "Slack read messages",
    summary: (args, target) => `Read recent messages in ${where(args, target)}`,
    preview: (derived) => `Read messages in ${factsWhere(derived)}${notes(derived)}`,
    flags,
  },
  searchMessages: {
    phrase: "search Slack messages",
    noun: "Slack search",
    quotedArg: "query",
    summary: (args, target) =>
      target?.channel ? `Search messages in ${where(args, target)}` : "Search messages in every channel",
    preview: (derived) =>
      derived.searches_all_channels === true
        ? "Search messages in every channel (private, DM and shared ones withheld)"
        : `Search messages in ${factsWhere(derived)}${notes(derived)}`,
    flags,
  },
  postMessage: {
    phrase: "post a Slack message",
    noun: "Slack post",
    summary: (args, target) => `Post a message in ${where(args, target)}`,
    preview: (derived) => `Post a message in ${factsWhere(derived)}${notes(derived)}`,
    flags,
  },
  replyInThread: {
    phrase: "reply in a Slack thread",
    noun: "Slack thread reply",
    summary: (args, target) =>
      `Reply in a thread in ${where(args, target)}${args.alsoSendToChannel === true ? ", also sent to the channel" : ""}`,
    preview: (derived) => `Reply in a thread in ${factsWhere(derived)}${notes(derived)}`,
    flags,
  },
  addReaction: {
    phrase: "add a Slack reaction",
    noun: "Slack reaction",
    summary: (args, target) => `React with :${displayText(args.name, 40)}: in ${where(args, target)}`,
    preview: (derived) => `Add a reaction in ${factsWhere(derived)}${notes(derived)}`,
    flags,
  },
} satisfies Record<string, ActionWording>;
