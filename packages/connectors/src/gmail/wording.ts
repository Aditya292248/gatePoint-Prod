// How the dashboard words Gmail's actions: the reviewer's sentence for a held call, the Activity
// page's phrases and the rule preview's line. Email text (a draft's body, a forward's note) and
// attachment content are never put into any of them.
import type { ActionWording, ApprovalFlag, DerivedFacts } from "../types.js";
import { displayText, quotedText } from "../wording.js";

const MAX_RECIPIENTS_SHOWN = 3;

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

// "a@acme.com, b@acme.com and 2 more", or "nobody".
function recipientsText(args: Readonly<Record<string, unknown>>): string {
  const all = [...stringList(args.to), ...stringList(args.cc), ...stringList(args.bcc)].map((r) => displayText(r));
  if (all.length === 0) return "nobody";
  const shown = all.slice(0, MAX_RECIPIENTS_SHOWN).join(", ");
  const more = all.length - MAX_RECIPIENTS_SHOWN;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

// "Forward to 2 recipients at evil.example · outside your organization · 1 attachment": domains and
// counts only, never addresses or text.
function recipientPreview(verb: string, derived: DerivedFacts): string {
  const domains = Array.isArray(derived.recipient_domains)
    ? derived.recipient_domains.filter((d): d is string => typeof d === "string").map((d) => displayText(d, 60))
    : [];
  const count = typeof derived.recipient_count === "number" ? derived.recipient_count : domains.length;
  const shown = domains.slice(0, 3).join(", ");
  const more = domains.length > 3 ? ` and ${domains.length - 3} more` : "";
  const parts = [
    domains.length
      ? `${verb} to ${plural(count, "recipient")} at ${shown}${more}`
      : `${verb} to ${plural(count, "recipient")}`,
  ];
  if (derived.external_recipients === true) parts.push("outside your organization");
  if (typeof derived.attachment_count === "number" && derived.attachment_count > 0) {
    parts.push(plural(derived.attachment_count, "attachment"));
  }
  return parts.join(" · ");
}

// "External recipient(s)" when the gateway found an address outside the tenant's domains.
function recipientFlags(derived: DerivedFacts): ApprovalFlag[] {
  if (derived.external_recipients !== true) return [];
  const count = typeof derived.recipient_count === "number" ? derived.recipient_count : 1;
  return [{ code: "external_recipient", label: count > 1 ? "External recipients" : "External recipient" }];
}

export const GMAIL_WORDING = {
  searchMessages: {
    phrase: "search Gmail",
    noun: "Gmail search",
    summary: (args) =>
      typeof args.query === "string" && args.query.trim()
        ? `Search email for ${quotedText(args.query)}`
        : "List the newest emails",
    preview: () => "Searched email",
  },
  getMessage: {
    phrase: "read an email",
    noun: "Gmail read",
    summary: (args) => `Read message ${quotedText(args.messageId)}`,
    preview: () => "Read an email",
  },
  createDraft: {
    phrase: "save a draft",
    noun: "Gmail draft",
    quotedArg: "subject",
    summary: (args) => {
      const attachments = Array.isArray(args.attachments) ? args.attachments.length : 0;
      const withAttachments = attachments > 0 ? ` with ${attachments} attachment${attachments > 1 ? "s" : ""}` : "";
      return `Draft ${quotedText(args.subject)} to ${recipientsText(args)}${withAttachments}`;
    },
    preview: (derived) => recipientPreview("Draft", derived),
    flags: recipientFlags,
  },
  forward: {
    phrase: "forward an email",
    noun: "Gmail forward",
    summary: (args) => `Forward message ${quotedText(args.messageId)} to ${recipientsText(args)}`,
    preview: (derived) => recipientPreview("Forward", derived),
    flags: recipientFlags,
  },
} satisfies Record<string, ActionWording>;
