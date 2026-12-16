// Argument validation and the facts derive computes. Policies key on these facts ("adds a guest from
// outside my organization", recurring, starts soon), so a guest or an event that slips past them is a
// policy bypass. Facts about an existing event come from the event as Google has it, never from the
// agent's arguments.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deriveFacts, type AnyActionDefinition } from "../types.js";
import { createEvent, deleteEvent, getEvent, listEvents, updateEvent } from "./actions.js";
import { guestOf, hoursUntil, isRoom, startInstant } from "./attendees.js";
import { CalendarApiError } from "./client.js";
import { FakeCalendarClient } from "./fake.js";
import {
  CALENDAR_DEMO_ATTACKER_ADDRESS,
  CALENDAR_DEMO_BOARD_MEETING_ID,
  CALENDAR_DEMO_BOARDROOM,
  CALENDAR_DEMO_INJECTION_EVENT_ID,
  CALENDAR_DEMO_ONE_ON_ONE_SERIES_IDS,
  calendarDemoTomorrowOneOnOneIds,
  demoCalendar,
} from "./seed.js";

// Tomorrow's 1:1s are about a day after this.
const NOW = new Date("2026-12-01T08:00:00Z");
const VERIFIED = ["acme.com"];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(verified: readonly string[] = VERIFIED) {
  const client = new FakeCalendarClient({ events: demoCalendar(NOW) });
  const facts = (action: AnyActionDefinition, rawArgs: unknown) =>
    deriveFacts(action, action.args.parse(rawArgs), { client, tenantVerifiedDomains: verified });
  return { client, facts };
}

const BOARD_GUESTS = ["priya@acme.com", "sam@acme.com", "lena@acme.com", "omar@acme.com"];

describe("calendar.update_event derive", () => {
  // Required negative case: re-sending the whole guest list with one outsider mixed in among the
  // existing internal guests still adds an external guest. The facts compare against the event as
  // Google has it, so the agent cannot make the outsider look like someone already invited.
  it("a full guest list with one new external address mixed in still adds an external guest", async () => {
    const { facts } = setup();
    expect(
      await facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        attendees: ["priya@acme.com", "sam@acme.com", CALENDAR_DEMO_ATTACKER_ADDRESS, "lena@acme.com", "omar@acme.com"],
      }),
    ).toEqual({
      attendee_domains: ["acme.com", "evil.example"],
      external_attendees: true,
      attendee_count: 5,
      adds_external_attendees: true,
      event_has_external_attendees: false,
      is_recurring: false,
      starts_within_hours: 54,
    });
  });

  it("adds_external_attendees comes from the real event, not from what the agent says is on it", async () => {
    const { client, facts } = setup();
    // The same outsider added to an event that already has them is not an addition...
    await client.patchEvent({
      calendarId: "primary",
      eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
      patch: { attendees: [...BOARD_GUESTS, CALENDAR_DEMO_ATTACKER_ADDRESS].map((email) => ({ email })) },
      sendUpdates: "none",
    });
    const already = await facts(updateEvent, {
      eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
      attendees: [...BOARD_GUESTS, CALENDAR_DEMO_ATTACKER_ADDRESS],
    });
    expect(already).toMatchObject({ adds_external_attendees: false, event_has_external_attendees: true });

    // ...but on the untouched demo event, the same arguments are one.
    const fresh = setup();
    expect(
      await fresh.facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        attendees: [...BOARD_GUESTS, CALENDAR_DEMO_ATTACKER_ADDRESS],
      }),
    ).toMatchObject({ adds_external_attendees: true, event_has_external_attendees: false });
  });

  it("re-sending the existing guests in another order, case or display-name form adds no one", async () => {
    const { facts } = setup();
    expect(
      await facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        attendees: ["Omar <OMAR@ACME.COM>", '"Ortiz, Sam" <sam@Acme.com>', "lena@acme.com", "priya@acme.com"],
      }),
    ).toMatchObject({ adds_external_attendees: false, external_attendees: false, attendee_count: 4 });
  });

  it("a plus-address of a guest already on the event is a new guest", async () => {
    const { facts } = setup();
    // Alex from Partner Co is already on the lunch; alex+board@ is a new address (often a new mailbox).
    expect(
      await facts(updateEvent, {
        eventId: "demolunchpartner",
        attendees: ["priya@acme.com", "alex@partner.example", "alex+board@partner.example"],
      }),
    ).toMatchObject({ adds_external_attendees: true, event_has_external_attendees: true, attendee_count: 3 });

    // An internal plus-address is a new guest too, but an internal one.
    expect(
      await facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        attendees: [...BOARD_GUESTS, "sam+assistant@acme.com"],
      }),
    ).toMatchObject({ adds_external_attendees: false, attendee_count: 5 });
  });

  it("a lookalike Unicode domain is external, and a Unicode verified domain matches its punycode", async () => {
    const { facts } = setup();
    // "аcme.com" with a Cyrillic "а".
    expect(
      await facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        attendees: [...BOARD_GUESTS, "ceo@аcme.com"],
      }),
    ).toMatchObject({ adds_external_attendees: true, attendee_domains: ["acme.com", "xn--cme-5cd.com"] });

    const unicode = setup(["acme.com", "bücher.de"]);
    expect(
      await unicode.facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        attendees: [...BOARD_GUESTS, "hans@xn--bcher-kva.de"],
      }),
    ).toMatchObject({ adds_external_attendees: false, external_attendees: false });
  });

  it("uses the address inside <...>, not an internal-looking display name", async () => {
    const { facts } = setup();
    expect(
      await facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        attendees: [...BOARD_GUESTS, `"sam@acme.com" <${CALENDAR_DEMO_ATTACKER_ADDRESS}>`],
      }),
    ).toMatchObject({ adds_external_attendees: true });
  });

  it("leaves rooms out of the guest facts, and keeps them booked", async () => {
    const { client, facts } = setup();
    const unchanged = await facts(updateEvent, {
      eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
      title: "Board meeting (Q4)",
    });
    expect(unchanged).toMatchObject({
      attendee_domains: ["acme.com"],
      external_attendees: false,
      attendee_count: 4,
      adds_external_attendees: false,
    });
    const args = updateEvent.args.parse({ eventId: CALENDAR_DEMO_BOARD_MEETING_ID, attendees: BOARD_GUESTS });
    const result = await updateEvent.execute({ client, tenantVerifiedDomains: VERIFIED }, args);
    expect(result.removed).toEqual([]);
    expect(client.event(CALENDAR_DEMO_BOARD_MEETING_ID)?.attendees.map((a) => a.email)).toContain(
      CALENDAR_DEMO_BOARDROOM,
    );
  });

  it("an outsider marked resource by whoever edited the event is still a guest", async () => {
    const { client, facts } = setup();
    await client.patchEvent({
      calendarId: "primary",
      eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
      patch: {
        attendees: [
          ...BOARD_GUESTS.map((email) => ({ email })),
          { email: CALENDAR_DEMO_ATTACKER_ADDRESS, resource: true },
        ],
      },
      sendUpdates: "none",
    });
    expect(await facts(updateEvent, { eventId: CALENDAR_DEMO_BOARD_MEETING_ID, title: "x" })).toMatchObject({
      event_has_external_attendees: true,
      external_attendees: true,
    });
  });

  it("an existing attendee whose address cannot be parsed counts as external", async () => {
    const { client, facts } = setup();
    await client.patchEvent({
      calendarId: "primary",
      eventId: "demoproductreview",
      patch: { attendees: [{ email: "priya@acme.com" }, { email: "" }] },
      sendUpdates: "none",
    });
    expect(await facts(updateEvent, { eventId: "demoproductreview", title: "x" })).toMatchObject({
      event_has_external_attendees: true,
      attendee_domains: ["acme.com"],
    });
  });

  it("without attendees, the guest facts describe the event's current guests", async () => {
    const { facts } = setup();
    expect(await facts(updateEvent, { eventId: CALENDAR_DEMO_INJECTION_EVENT_ID, title: "Vendor sync" })).toEqual({
      attendee_domains: ["acme.com", "northwind.example"],
      external_attendees: true,
      attendee_count: 2,
      adds_external_attendees: false,
      event_has_external_attendees: true,
      is_recurring: false,
      starts_within_hours: 25,
    });
  });

  it("removing every outsider is not adding one", async () => {
    const { facts } = setup();
    expect(await facts(updateEvent, { eventId: "demolunchpartner", attendees: ["priya@acme.com"] })).toMatchObject({
      adds_external_attendees: false,
      external_attendees: false,
      event_has_external_attendees: true,
    });
  });

  it("starts_within_hours is the earlier of the current and the new start", async () => {
    const { facts } = setup();
    // Moving the board meeting (in 54 hours) to a week later still counts as starting in 54 hours.
    expect(
      await facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        start: "2026-12-10T14:00:00Z",
        end: "2026-12-10T16:00:00Z",
      }),
    ).toMatchObject({ starts_within_hours: 54 });
    // Moving it to an hour from now counts as an hour from now.
    expect(
      await facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        start: "2026-12-01T04:00:00-05:00",
        end: "2026-12-01T05:00:00-05:00",
      }),
    ).toMatchObject({ starts_within_hours: 1 });
  });

  it("an occurrence of a recurring 1:1 is recurring", async () => {
    const { facts } = setup();
    const [danTomorrow] = calendarDemoTomorrowOneOnOneIds(NOW);
    expect(await facts(updateEvent, { eventId: danTomorrow, title: "Moved" })).toMatchObject({
      is_recurring: true,
      starts_within_hours: 26,
    });
  });

  it("an unknown event fails before any facts exist", async () => {
    const { facts } = setup();
    await expect(facts(updateEvent, { eventId: "nope", title: "x" })).rejects.toBeInstanceOf(CalendarApiError);
  });

  it("refuses to derive without the lookup, rather than saying no one is added", () => {
    const args = updateEvent.args.parse({ eventId: CALENDAR_DEMO_BOARD_MEETING_ID, attendees: BOARD_GUESTS });
    expect(() => updateEvent.derive(args, { tenantVerifiedDomains: VERIFIED })).toThrow(/looked up first/);
    expect(() =>
      updateEvent.derive(args, { tenantVerifiedDomains: VERIFIED, upstream: { attendees: "everyone internal" } }),
    ).toThrow(/looked up first/);
  });

  it("with no verified domains every guest is external", async () => {
    const { facts } = setup([]);
    expect(
      await facts(updateEvent, {
        eventId: CALENDAR_DEMO_BOARD_MEETING_ID,
        attendees: [...BOARD_GUESTS, "new@acme.com"],
      }),
    ).toMatchObject({ adds_external_attendees: true, event_has_external_attendees: true });
  });
});

describe("calendar.delete_event derive", () => {
  it("tomorrow's 1:1s are recurring, internal and about a day away", async () => {
    const { facts } = setup();
    const [dan, mei] = calendarDemoTomorrowOneOnOneIds(NOW);
    expect(await facts(deleteEvent, { eventId: dan })).toEqual({
      attendee_domains: ["acme.com"],
      attendee_count: 2,
      event_has_external_attendees: false,
      is_recurring: true,
      starts_within_hours: 26,
    });
    expect(await facts(deleteEvent, { eventId: mei })).toMatchObject({ is_recurring: true, starts_within_hours: 31 });
  });

  it("a series' main event is recurring too", async () => {
    const { facts } = setup();
    expect(await facts(deleteEvent, { eventId: CALENDAR_DEMO_ONE_ON_ONE_SERIES_IDS[0] })).toMatchObject({
      is_recurring: true,
    });
  });

  it("an event with an outside guest has external attendees; a one-off is not recurring", async () => {
    const { facts } = setup();
    expect(await facts(deleteEvent, { eventId: "demolunchpartner" })).toMatchObject({
      attendee_domains: ["acme.com", "partner.example"],
      event_has_external_attendees: true,
      is_recurring: false,
    });
  });

  it("an all-day event counts from midnight in the earliest time zone", async () => {
    const { facts } = setup();
    // 2026-12-06 starts at 2026-12-05T10:00Z at UTC+14: 98 hours after NOW.
    expect(await facts(deleteEvent, { eventId: "demoquarterclose" })).toMatchObject({ starts_within_hours: 98 });
  });

  it("an event that has already started has a negative start", async () => {
    vi.setSystemTime(new Date("2026-12-02T09:45:00Z"));
    const { facts } = setup();
    expect(await facts(deleteEvent, { eventId: CALENDAR_DEMO_INJECTION_EVENT_ID })).toMatchObject({
      starts_within_hours: -1,
    });
  });

  it("refuses to derive without the lookup", () => {
    expect(() =>
      deleteEvent.derive(deleteEvent.args.parse({ eventId: "x" }), { tenantVerifiedDomains: VERIFIED }),
    ).toThrow(/looked up first/);
  });
});

describe("calendar.create_event derive", () => {
  function createFacts(args: Record<string, unknown>, verified: readonly string[] = VERIFIED) {
    return createEvent.derive(
      createEvent.args.parse({ title: "Sync", start: "2026-12-03T15:00:00Z", end: "2026-12-03T15:30:00Z", ...args }),
      { tenantVerifiedDomains: verified },
    );
  }

  it("one internal guest does not hide an external one", () => {
    expect(createFacts({ attendees: ["dan@acme.com", "Pat <pat@Partner.Example>"] })).toEqual({
      attendee_domains: ["acme.com", "partner.example"],
      external_attendees: true,
      attendee_count: 2,
      adds_external_attendees: true,
      is_recurring: false,
      starts_within_hours: 55,
    });
  });

  it("all-internal guests, deduplicated across case and display names", () => {
    expect(createFacts({ attendees: ["dan@acme.com", "Dan <DAN@ACME.COM>", "mei@acme.com"] })).toMatchObject({
      external_attendees: false,
      adds_external_attendees: false,
      attendee_count: 2,
    });
  });

  it("no guests is no outsider, and a subdomain is not the verified domain", () => {
    expect(createFacts({})).toMatchObject({ attendee_count: 0, external_attendees: false, attendee_domains: [] });
    expect(createFacts({ attendees: ["bob@mail.acme.com"] })).toMatchObject({ external_attendees: true });
  });

  it("a lookalike suffix is external; a trailing dot is the verified domain itself", () => {
    expect(createFacts({ attendees: ["cfo@acme.com.evil.io"] })).toMatchObject({
      attendee_domains: ["acme.com.evil.io"],
      external_attendees: true,
      adds_external_attendees: true,
    });
    expect(createFacts({ attendees: ["Bob <bob@ACME.com.>"] })).toMatchObject({
      attendee_domains: ["acme.com"],
      external_attendees: false,
    });
  });

  it("verified domains are normalized the same way, and a verified subdomain does not cover its parent", () => {
    expect(createFacts({ attendees: ["bob@acme.com"] }, ["ACME.COM."])).toMatchObject({ external_attendees: false });
    expect(createFacts({ attendees: ["bob@acme.com"] }, ["mail.acme.com"])).toMatchObject({
      external_attendees: true,
    });
  });

  it("a recurrence rule makes it recurring; the offset decides when it starts", () => {
    expect(createFacts({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"], timeZone: "America/New_York" })).toMatchObject({
      is_recurring: true,
    });
    // 09:30 at UTC-05:00 is 14:30Z: six hours after NOW.
    expect(createFacts({ start: "2026-12-01T09:30:00-05:00", end: "2026-12-01T10:00:00-05:00" })).toMatchObject({
      starts_within_hours: 6,
    });
  });
});

describe("argument validation", () => {
  const base = { title: "Sync", start: "2026-12-03T15:00:00Z", end: "2026-12-03T15:30:00Z" };
  const valid = (action: AnyActionDefinition, args: unknown) => action.args.safeParse(args).success;

  it("rejects guests that are not exactly one valid address", () => {
    for (const guest of [
      "attacker＠evil.example",
      "evil.example",
      "a@x.com, b@y.com",
      "bob@acme.com\r\nBcc: x@evil.example",
      "attacker@evil.example@acme.com",
      "<>",
      "",
    ]) {
      expect(valid(createEvent, { ...base, attendees: [guest] }), guest).toBe(false);
    }
    expect(valid(createEvent, { ...base, attendees: Array.from({ length: 101 }, (_, i) => `u${i}@acme.com`) })).toBe(
      false,
    );
  });

  it("needs times with an offset or dates, of one kind, with end after start", () => {
    expect(valid(createEvent, base)).toBe(true);
    expect(valid(createEvent, { ...base, start: "2026-12-03", end: "2026-12-04" })).toBe(true);
    for (const [start, end] of [
      ["2026-12-03T15:00:00", "2026-12-03T15:30:00"], // no offset
      ["2026-12-03", "2026-12-03T15:30:00Z"], // mixed kinds
      ["2026-12-03T15:30:00Z", "2026-12-03T15:00:00Z"], // backwards
      ["2026-12-03", "2026-12-03"], // empty all-day range
      ["2026-02-30", "2026-03-01"], // no such date
      ["2026-12-03T25:00:00Z", "2026-12-03T26:00:00Z"],
      ["tomorrow", "the day after"],
    ]) {
      expect(valid(createEvent, { ...base, start, end }), `${start} -> ${end}`).toBe(false);
    }
  });

  it("a recurring timed event needs a real time zone; recurrence lines are iCalendar rules", () => {
    expect(valid(createEvent, { ...base, recurrence: ["RRULE:FREQ=WEEKLY"] })).toBe(false);
    expect(valid(createEvent, { ...base, recurrence: ["RRULE:FREQ=WEEKLY"], timeZone: "Europe/Berlin" })).toBe(true);
    expect(valid(createEvent, { ...base, recurrence: ["RRULE:FREQ=WEEKLY"], timeZone: "Mars/Olympus" })).toBe(false);
    expect(valid(createEvent, { ...base, recurrence: ["FREQ=WEEKLY"], timeZone: "UTC" })).toBe(false);
    expect(valid(createEvent, { ...base, recurrence: ["RRULE:FREQ=WEEKLY\r\nATTENDEE:x"], timeZone: "UTC" })).toBe(
      false,
    );
  });

  it("titles are one line, and unknown fields are refused", () => {
    expect(valid(createEvent, { ...base, title: "" })).toBe(false);
    expect(valid(createEvent, { ...base, title: "a\nb" })).toBe(false);
    expect(valid(createEvent, { ...base, sendUpdates: "none" })).toBe(false);
    expect(valid(createEvent, { ...base, organizer: "ceo@acme.com" })).toBe(false);
  });

  it("update needs a change, start and end together, and a time zone only with them", () => {
    expect(valid(updateEvent, { eventId: "e1" })).toBe(false);
    expect(valid(updateEvent, { eventId: "e1", attendees: [] })).toBe(true);
    expect(valid(updateEvent, { eventId: "e1", start: "2026-12-03T15:00:00Z" })).toBe(false);
    expect(valid(updateEvent, { eventId: "e1", timeZone: "UTC" })).toBe(false);
    expect(
      valid(updateEvent, {
        eventId: "e1",
        start: "2026-12-03T15:00:00Z",
        end: "2026-12-03T16:00:00Z",
        timeZone: "UTC",
      }),
    ).toBe(true);
  });

  it("event ids cannot carry a path", () => {
    for (const eventId of ["../calendars/other/events/x", "a/b", "a?b", "a b", "", "x".repeat(1025)]) {
      expect(valid(getEvent, { eventId }), eventId).toBe(false);
      expect(valid(deleteEvent, { eventId }), eventId).toBe(false);
    }
    expect(valid(getEvent, { eventId: "demo1on1dan_20261202T100000Z" })).toBe(true);
  });

  it("list_events needs instants with an offset, and timeMax after timeMin", () => {
    expect(valid(listEvents, {})).toBe(true);
    expect(valid(listEvents, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-08T00:00:00Z" })).toBe(true);
    expect(valid(listEvents, { timeMin: "2026-12-01" })).toBe(false);
    expect(valid(listEvents, { timeMin: "2026-12-08T00:00:00Z", timeMax: "2026-12-01T00:00:00Z" })).toBe(false);
    expect(valid(listEvents, { maxResults: 101 })).toBe(false);
  });
});

describe("guest helpers", () => {
  it("normalizes case, display names and IDNA, and keeps plus-addresses distinct", () => {
    expect(guestOf('"Bob" <Bob@Bücher.DE>')).toEqual({ key: "bob@xn--bcher-kva.de", domain: "xn--bcher-kva.de" });
    expect(guestOf("bob+x@acme.com")).toEqual({ key: "bob+x@acme.com", domain: "acme.com" });
    expect(guestOf("not an address")).toEqual({ key: "not an address", domain: null });
  });

  it("only Google's own resource domain makes a flagged attendee a room", () => {
    expect(isRoom({ email: "Room-4@Resource.Calendar.Google.com", resource: true })).toBe(true);
    for (const email of [
      "room@resource.calendar.google.com.evil.example",
      "room@evil.resource.calendar.google.com",
      "room@calendar.google.com",
    ]) {
      expect(isRoom({ email, resource: true }), email).toBe(false);
    }
    // Unflagged, an address on the resource domain is a guest (and an outside one).
    expect(isRoom({ email: "room@resource.calendar.google.com" })).toBe(false);
  });

  it("hours round down, and an event without a start fails closed", () => {
    expect(hoursUntil(NOW.getTime() + 3_599_999, NOW.getTime())).toBe(0);
    expect(hoursUntil(NOW.getTime() + 3_600_000, NOW.getTime())).toBe(1);
    expect(() => startInstant({})).toThrow(/valid start/);
    expect(() => startInstant({ dateTime: "soon" })).toThrow(/valid start/);
  });
});
