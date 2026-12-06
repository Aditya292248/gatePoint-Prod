// Guest facts for the calendar actions. Address parsing and domain normalization (display names,
// case, IDNA/punycode) are Gmail's recipient logic, which in turn uses @gatepoint/policy, so a guest's
// domain here, a Gmail recipient's domain and the policy engine's any_domain_* operators always agree.
import { domainSet } from "@gatepoint/policy";

import { parseMailbox } from "../gmail/recipients.js";
import type { CalendarAttendee, CalendarEventTime } from "./client.js";

// Google's domain for room and equipment calendars. A booked room is not a person who learns about the
// event, so a room Google itself marks as a resource is left out of the guest facts.
const RESOURCE_DOMAIN = "resource.calendar.google.com";

export interface Guest {
  // The address, lowercased: two guests with the same key are the same guest. A plus-address
  // ("bob+x@acme.com") is a different key from "bob@acme.com", so adding one counts as adding a guest.
  key: string;
  // Normalized domain, or null when the address could not be parsed (counted as external).
  domain: string | null;
}

export function guestOf(email: string): Guest {
  const mailbox = parseMailbox(email);
  if (!mailbox) return { key: email.trim().toLowerCase(), domain: null };
  return { key: mailbox.address.toLowerCase(), domain: mailbox.domain };
}

// A room or other resource Google itself marks as one: flagged, and on Google's resource domain (which
// only Google hands out), so an outsider's address flagged "resource" by whoever edited the event is
// still a guest.
export function isRoom(attendee: Pick<CalendarAttendee, "email" | "resource">): boolean {
  return attendee.resource === true && guestOf(attendee.email).domain === RESOURCE_DOMAIN;
}

// The people on an event as Google returned it: rooms dropped, duplicates merged.
export function guestsOfEvent(attendees: readonly Pick<CalendarAttendee, "email" | "resource">[]): Guest[] {
  return dedupe(attendees.filter((attendee) => !isRoom(attendee)).map((attendee) => guestOf(attendee.email)));
}

// Guests from validated arguments. Arguments are validated before derive runs; refuse rather than
// compute facts that miss someone.
export function guestsOfArgs(emails: readonly string[]): Guest[] {
  return dedupe(
    emails.map((email) => {
      const guest = guestOf(email);
      if (guest.domain === null) throw new Error("Cannot derive facts from an invalid guest address");
      return guest;
    }),
  );
}

function dedupe(guests: Guest[]): Guest[] {
  const byKey = new Map<string, Guest>();
  for (const guest of guests) if (!byKey.has(guest.key)) byKey.set(guest.key, guest);
  return [...byKey.values()];
}

export type IsExternal = (guest: Guest) => boolean;

export function externalTest(tenantVerifiedDomains: readonly string[]): IsExternal {
  const verified = domainSet([...tenantVerifiedDomains]);
  return (guest) => guest.domain === null || !verified.has(guest.domain);
}

// Guests in `next` that are not in `current`.
export function addedGuests(current: readonly Guest[], next: readonly Guest[]): Guest[] {
  const keys = new Set(current.map((guest) => guest.key));
  return next.filter((guest) => !keys.has(guest.key));
}

export function guestFacts(
  guests: readonly Guest[],
  isExternal: IsExternal,
): { attendee_domains: string[]; external_attendees: boolean; attendee_count: number } {
  const domains = new Set(guests.flatMap((guest) => (guest.domain === null ? [] : [guest.domain])));
  return {
    attendee_domains: [...domains].sort(),
    external_attendees: guests.some(isExternal),
    attendee_count: guests.length,
  };
}

const HOUR_MS = 3_600_000;

// The earliest instant a start can mean. An all-day date starts at midnight wherever the calendar is,
// so it is read as midnight at UTC+14, the earliest time zone: "starts within N hours" errs toward true.
export function startInstant(time: CalendarEventTime): number {
  const instant = time.dateTime
    ? Date.parse(time.dateTime)
    : time.date
      ? Date.parse(`${time.date}T00:00:00+14:00`)
      : Number.NaN;
  if (Number.isNaN(instant)) throw new Error("Cannot derive facts from an event without a valid start");
  return instant;
}

// Whole hours from now until the start, rounded down (negative once it has started), so a rule such
// as "starts within 24 hours" (less than 24) errs toward applying.
export function hoursUntil(instant: number, now: number): number {
  return Math.floor((instant - now) / HOUR_MS);
}
