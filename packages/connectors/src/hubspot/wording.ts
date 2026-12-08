// How the dashboard words HubSpot's actions: the reviewer's sentence for a held call, its warnings,
// and the rule preview's line. Note bodies and deal descriptions are never put into any of them.
import type { ActionWording, ApprovalFlag, DerivedFacts } from "../types.js";
import { displayText, quotedText } from "../wording.js";

const SINGULAR: Readonly<Record<string, string>> = { contacts: "contact", companies: "company", deals: "deal" };

// "contact", "company", "deal", or "record" for anything else.
const noun = (objectType: unknown) =>
  typeof objectType === "string" && Object.prototype.hasOwnProperty.call(SINGULAR, objectType)
    ? SINGULAR[objectType]
    : "record";

const article = (word: string) => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`);

// "a deal in pipeline default, stage closedwon" or "a contact at globex.example": facts only.
function recordLine(doing: string, derived: DerivedFacts): string {
  const kind = noun(derived.object_type);
  const parts = [`${doing} ${article(kind)}`];
  if (kind === "deal" && typeof derived.deal_pipeline === "string" && derived.deal_pipeline) {
    parts[0] += ` in pipeline ${displayText(derived.deal_pipeline, 60)}`;
    if (typeof derived.deal_stage === "string" && derived.deal_stage) {
      parts[0] += `, stage ${displayText(derived.deal_stage, 60)}`;
    }
  }
  if (kind === "contact" && typeof derived.contact_email_domain === "string" && derived.contact_email_domain) {
    parts[0] += ` at ${displayText(derived.contact_email_domain, 60)}`;
  }
  if (derived.contact_is_external === true) parts.push("outside your organization");
  return parts.join(" · ");
}

function contactFlags(derived: DerivedFacts): ApprovalFlag[] {
  return derived.contact_is_external === true
    ? [{ code: "external_contact", label: "Contact outside your organization" }]
    : [];
}

function dealFlags(derived: DerivedFacts): ApprovalFlag[] {
  const flags: ApprovalFlag[] = [];
  if (derived.moves_pipeline === true)
    flags.push({ code: "moves_pipeline", label: "Moves the deal to another pipeline" });
  if (derived.closes_deal === true) flags.push({ code: "closes_deal", label: "Closes the deal" });
  return flags;
}

const recordRef = (args: Readonly<Record<string, unknown>>) =>
  `${noun(args.objectType)} ${displayText(args.recordId, 30)}`;

export const HUBSPOT_WORDING = {
  searchRecords: {
    phrase: "search HubSpot records",
    noun: "HubSpot search",
    summary: (args) => {
      const kind = typeof args.objectType === "string" ? displayText(args.objectType, 20) : "records";
      return typeof args.query === "string" && args.query.trim()
        ? `Search ${kind} for ${quotedText(args.query)}`
        : `List recent ${kind}`;
    },
    preview: (derived) =>
      typeof derived.deal_pipeline === "string" && derived.deal_pipeline
        ? `Searched deals in pipeline ${displayText(derived.deal_pipeline, 60)}`
        : `Searched ${typeof derived.object_type === "string" ? displayText(derived.object_type, 20) : "records"}`,
  },
  getRecord: {
    phrase: "read a HubSpot record",
    noun: "HubSpot read",
    summary: (args) => `Read ${recordRef(args)}`,
    preview: (derived) => recordLine("Read", derived),
    flags: contactFlags,
  },
  createContact: {
    phrase: "create a HubSpot contact",
    noun: "HubSpot create contact",
    quotedArg: "email",
    summary: (args) => {
      const name = [args.firstname, args.lastname].filter((part) => typeof part === "string").join(" ");
      return `Create contact ${quotedText(args.email)}${name ? ` (${displayText(name, 60)})` : ""}`;
    },
    preview: (derived) => recordLine("Create", derived),
    flags: contactFlags,
  },
  updateDeal: {
    phrase: "update a HubSpot deal",
    noun: "HubSpot update deal",
    summary: (args, target) => {
      const changes = ["pipeline", "stage", "dealname", "amount", "closedate", "description"].filter(
        (field) => args[field] !== undefined,
      );
      const moveTo = target?.pipeline ? ` to pipeline ${displayText(target.pipeline, 60)}` : "";
      const stage = target?.stage ? `, stage ${displayText(target.stage, 60)}` : "";
      return `Change ${changes.join(", ") || "nothing"} of deal ${displayText(args.dealId, 30)}${moveTo}${stage}`;
    },
    preview: (derived) => {
      const line = recordLine("Change", derived);
      const after =
        derived.new_deal_stage !== derived.deal_stage || derived.moves_pipeline === true
          ? ` · to ${displayText(derived.new_deal_pipeline, 60)}, stage ${displayText(derived.new_deal_stage, 60)}`
          : "";
      return `${line}${after}`;
    },
    flags: dealFlags,
  },
  addNote: {
    phrase: "add a note in HubSpot",
    noun: "HubSpot note",
    summary: (args) => `Add a note to ${recordRef(args)}`,
    preview: (derived) => recordLine("Add a note to", derived),
    flags: contactFlags,
  },
  archiveRecord: {
    phrase: "archive a HubSpot record",
    noun: "HubSpot archive",
    summary: (args) => `Archive ${recordRef(args)}`,
    preview: (derived) => recordLine("Archive", derived),
    flags: contactFlags,
  },
} satisfies Record<string, ActionWording>;
