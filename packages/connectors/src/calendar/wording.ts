// How the dashboard words Calendar's actions: the reviewer's sentence for a held call, its warnings,
// and the rule preview's line. Event descriptions are never put into any of them.
import type { ActionWording, ApprovalFlag, DerivedFacts } from "../types.js";
import { displayText, quotedText } from "../wording.js";

const MAX_GUESTS_SHOWN = 3;

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

// "a@acme.com, b@acme.com and 2 more".
function guestsText(value: unknown): string {
  const all = stringList(value).map((guest) => displayText(guest));
  const shown = all.slice(0, MAX_GUESTS_SHOWN).join(", ");
  return all.length > MAX_GUESTS_SHOWN ? `${shown} and ${all.length - MAX_GUESTS_SHOWN} more` : shown;
}

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

// "with 2 guests at acme.com, evil.example · invites someone outside your organization · recurring ·
// starts in 3 hours": facts only, never addresses or text.
function factsLine(doing: string, derived: DerivedFacts): string {
  const parts = [doing];
  const domains = stringList(derived.attendee_domains).map((domain) => displayText(domain, 60));
  if (typeof derived.attendee_count === "number" && derived.attendee_count > 0) {
    parts[0] += ` with ${plural(derived.attendee_count, "guest")}${domains.length ? ` at ${domains.slice(0, 3).join(", ")}` : ""}`;
  }
  if (derived.adds_external_attendees === true) parts.push("invites someone outside your organization");
  else if (derived.event_has_external_attendees === true) parts.push("has guests outside your organization");
  if (derived.is_recurring === true) parts.push("recurring");
  if (typeof derived.starts_within_hours === "number") {
    parts.push(
      derived.starts_within_hours < 0 ? "already started" : `starts in ${plural(derived.starts_within_hours, "hour")}`,
    );
  }
  return parts.join(" · ");
}

function guestFlags(derived: DerivedFacts): ApprovalFlag[] {
  if (derived.adds_external_attendees === true)
    return [{ code: "external_attendee", label: "Invites an outside guest" }];
  if (derived.event_has_external_attendees === true) {
    return [{ code: "external_attendee", label: "Has outside guests" }];
  }
  return [];
}

export const CALENDAR_WORDING = {
  listEvents: {
    phrase: "list calendar events",
    noun: "Calendar list",
    summary: (args) =>
      typeof args.query === "string" && args.query.trim()
        ? `List events matching ${quotedText(args.query)}`
        : "List upcoming events",
    preview: () => "Listed events",
  },
  getEvent: {
    phrase: "read a calendar event",
    noun: "Calendar read",
    summary: (args) => `Read event ${quotedText(args.eventId)}`,
    preview: () => "Read an event",
  },
  createEvent: {
    phrase: "create a calendar event",
    noun: "Calendar create",
    quotedArg: "title",
    summary: (args) => {
      const guests = guestsText(args.attendees);
      return `Create ${quotedText(args.title)} starting ${displayText(args.start, 40)}${guests ? ` with ${guests}` : ""}`;
    },
    preview: (derived) => factsLine("Create an event", derived),
    flags: guestFlags,
  },
  updateEvent: {
    phrase: "change a calendar event",
    noun: "Calendar change",
    summary: (args) => {
      const changes = ["title", "start", "end", "description", "location", "attendees"].filter(
        (field) => args[field] !== undefined,
      );
      const guests = args.attendees === undefined ? "" : `; guests become ${guestsText(args.attendees) || "nobody"}`;
      return `Change ${changes.join(", ") || "nothing"} of event ${quotedText(args.eventId)}${guests}`;
    },
    preview: (derived) => factsLine("Change an event", derived),
    flags: guestFlags,
  },
  deleteEvent: {
    phrase: "delete a calendar event",
    noun: "Calendar delete",
    summary: (args) => `Delete event ${quotedText(args.eventId)}, notifying its guests`,
    preview: (derived) => factsLine("Delete an event", derived),
    flags: guestFlags,
  },
} satisfies Record<string, ActionWording>;
