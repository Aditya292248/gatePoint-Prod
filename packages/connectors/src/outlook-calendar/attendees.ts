// Guest facts for the Outlook Calendar actions. Address parsing and domain normalization (display names,
// case, IDNA/punycode) are Gmail's recipient logic, which in turn uses @gatepoint/policy, so a guest's
// domain here, a Gmail recipient's domain and the policy engine's any_domain_* operators always agree.
// The rules match the Google Calendar connector's, so one preset reads the same on both calendars.
import { domainSet } from "@gatepoint/policy";

import { parseMailbox } from "../gmail/recipients.js";
import type { OutlookAttendee, OutlookEvent } from "./client.js";

export interface Guest {
  // The address, lowercased: two guests with the same key are the same guest. A plus-address
  // ("bob+x@acme.com") is a different key from "bob@acme.com", so adding one counts as adding a guest.
  key: string;
  // Normalized domain, or null when the address could not be parsed (counted as external).
  domain: string | null;
}

export function guestOf(address: string): Guest {
  const mailbox = parseMailbox(address);
  if (!mailbox) return { key: address.trim().toLowerCase(), domain: null };
  return { key: mailbox.address.toLowerCase(), domain: mailbox.domain };
}

export type IsExternal = (guest: Guest) => boolean;

export function externalTest(tenantVerifiedDomains: readonly string[]): IsExternal {
  const verified = domainSet([...tenantVerifiedDomains]);
  return (guest) => guest.domain === null || !verified.has(guest.domain);
}

// A room or equipment mailbox: marked "resource" and inside the organization. Graph lets whoever edits
// an event mark any attendee a resource, so an outside address marked "resource" is still a guest (a
// tenant's rooms are mailboxes on its own domain).
export function isRoom(attendee: Pick<OutlookAttendee, "address" | "type">, isExternal: IsExternal): boolean {
  return attendee.type === "resource" && !isExternal(guestOf(attendee.address));
}

function dedupe(guests: Guest[]): Guest[] {
  const byKey = new Map<string, Guest>();
  for (const guest of guests) if (!byKey.has(guest.key)) byKey.set(guest.key, guest);
  return [...byKey.values()];
}

// The people on an event as Graph returned it: the organizer (whom Graph lists apart from the attendees,
// and who stays on the event whatever its attendee list says) and every attendee but rooms, duplicates
// merged.
export function guestsOfEvent(event: Pick<OutlookEvent, "organizer" | "attendees">, isExternal: IsExternal): Guest[] {
  const organizer = event.organizer ? [guestOf(event.organizer.address)] : [];
  const attendees = event.attendees.filter((attendee) => !isRoom(attendee, isExternal));
  return dedupe([...organizer, ...attendees.map((attendee) => guestOf(attendee.address))]);
}

// Guests from validated arguments. Arguments are validated before derive runs; refuse rather than
// compute facts that miss someone.
export function guestsOfArgs(addresses: readonly string[]): Guest[] {
  return dedupe(
    addresses.map((address) => {
      const guest = guestOf(address);
      if (guest.domain === null) throw new Error("Cannot derive facts from an invalid guest address");
      return guest;
    }),
  );
}

// The guests an update leaves on the event: the organizer, who cannot be removed, plus the new list,
// less the rooms already booked on the event (an agent re-sending a room's address books the room, it
// does not invite a person).
export function guestsAfterUpdate(
  event: Pick<OutlookEvent, "organizer" | "attendees">,
  addresses: readonly string[],
  isExternal: IsExternal,
): Guest[] {
  const organizer = event.organizer ? [guestOf(event.organizer.address)] : [];
  const rooms = new Set(
    event.attendees.filter((attendee) => isRoom(attendee, isExternal)).map((attendee) => guestOf(attendee.address).key),
  );
  return dedupe([...organizer, ...guestsOfArgs(addresses).filter((guest) => !rooms.has(guest.key))]);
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
