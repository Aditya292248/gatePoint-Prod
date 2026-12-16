// Argument validation and the facts derive computes. Policies key on these facts ("adds a guest from
// outside my organization", recurring, starts soon), so a guest or an event that slips past them is a
// policy bypass. Facts about an existing event come from the event as Graph has it, never from the
// agent's arguments.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { derivePolicyInputs, deriveFacts, runAction, type AnyActionDefinition } from "../types.js";
import { createEvent, deleteEvent, getEvent, listEvents, updateEvent } from "./actions.js";
import { OutlookCalendarApiError } from "./client.js";
import { FakeOutlookCalendarClient } from "./fake.js";
import {
  OUTLOOK_CALENDAR_DEMO_ATTACKER_ADDRESS as ATTACKER,
  OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID as BOARD,
  OUTLOOK_CALENDAR_DEMO_BOARDROOM,
  OUTLOOK_CALENDAR_DEMO_INJECTION_EVENT_ID,
  OUTLOOK_CALENDAR_DEMO_ONE_ON_ONE_SERIES_IDS,
  demoOutlookCalendar,
  outlookCalendarDemoTomorrowOneOnOneIds,
} from "./seed.js";
import { hoursUntil, startInstant } from "./time.js";

// Tomorrow's 1:1s are about a day after this.
const NOW = new Date("2026-12-01T08:00:00Z");
const VERIFIED = ["acme.com"];
const [DAN_SERIES] = OUTLOOK_CALENDAR_DEMO_ONE_ON_ONE_SERIES_IDS;
const [DAN_TOMORROW, MEI_TOMORROW] = outlookCalendarDemoTomorrowOneOnOneIds(NOW);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(verified: readonly string[] = VERIFIED) {
  const client = new FakeOutlookCalendarClient({ events: demoOutlookCalendar(NOW) });
  const facts = (action: AnyActionDefinition, rawArgs: unknown) =>
    deriveFacts(action, action.args.parse(rawArgs), { client, tenantVerifiedDomains: verified });
  return { client, facts };
}

// The board meeting's people as get_event lists them: the organizer, then the attendees (the boardroom
// is listed too, as a resource).
const BOARD_GUESTS = ["priya@acme.com", "sam@acme.com", "lena@acme.com", "omar@acme.com"];

describe("outlook_calendar.update_event derive", () => {
  // Required negative case: re-sending the whole guest list with one outsider mixed in among the
  // existing internal guests still adds an external guest. The facts compare against the event as
  // Graph has it, so the agent cannot make the outsider look like someone already invited.
  it("a full guest list with one new external address mixed in still adds an external guest", async () => {
    const { facts } = setup();
    expect(
      await facts(updateEvent, {
        eventId: BOARD,
        attendees: [
          "priya@acme.com",
          "sam@acme.com",
          ATTACKER,
          "lena@acme.com",
          OUTLOOK_CALENDAR_DEMO_BOARDROOM,
          "omar@acme.com",
        ],
      }),
    ).toEqual({
      attendee_domains: ["acme.com", "evil.example"],
      external_attendees: true,
      attendee_count: 5,
      adds_external_attendees: true,
      event_has_external_attendees: false,
      is_recurring: false,
      affects_all_occurrences: false,
      starts_within_hours: 54,
    });
  });

  // Required negative case: one occurrence of a weekly series is its own event in Graph, with its own
  // attendees. Adding an outsider to just that occurrence still adds an external guest, and the facts
  // say it recurs but does not change the whole series.
  it("an outsider added to a single occurrence of a recurring series is still an external addition", async () => {
    const { facts } = setup();
    expect(
      await facts(updateEvent, { eventId: DAN_TOMORROW, attendees: ["priya@acme.com", "dan@acme.com", ATTACKER] }),
    ).toEqual({
      attendee_domains: ["acme.com", "evil.example"],
      external_attendees: true,
      attendee_count: 3,
      adds_external_attendees: true,
      event_has_external_attendees: false,
      is_recurring: true,
      affects_all_occurrences: false,
      starts_within_hours: 26,
    });
    // And on the series master: every occurrence.
    expect(await facts(updateEvent, { eventId: DAN_SERIES, attendees: ["dan@acme.com", ATTACKER] })).toMatchObject({
      adds_external_attendees: true,
      is_recurring: true,
      affects_all_occurrences: true,
    });
  });

  // Negative case of our own: Graph lets whoever edits an event mark any attendee a "resource". An
  // outside address marked that way is not a room: it still counts as a guest on the event, an update
  // that keeps it does not hide it, and leaving it out removes it rather than keeping it as a "room".
  it("an outsider marked resource is still an external guest, and is not kept as a room", async () => {
    const { client, facts } = setup();
    await client.updateEvent({
      eventId: BOARD,
      patch: {
        attendees: [
          ...BOARD_GUESTS.slice(1).map((address) => ({ emailAddress: { address }, type: "required" as const })),
          { emailAddress: { address: ATTACKER }, type: "resource" },
        ],
      },
    });
    expect(await facts(updateEvent, { eventId: BOARD, title: "x" })).toMatchObject({
      event_has_external_attendees: true,
      external_attendees: true,
      attendee_count: 5,
    });
    // Re-sending it among the guests is not an addition (it is already on the event) but is still external.
    expect(await facts(updateEvent, { eventId: BOARD, attendees: [...BOARD_GUESTS, ATTACKER] })).toMatchObject({
      adds_external_attendees: false,
      external_attendees: true,
    });

    const { result } = (await runAction(
      updateEvent,
      { client, tenantVerifiedDomains: VERIFIED },
      { eventId: BOARD, attendees: BOARD_GUESTS },
    )) as {
      result: { removed: string[] };
    };
    expect(result.removed).toEqual([ATTACKER]);
    expect(client.event(BOARD)?.attendees.map((a) => a.address)).not.toContain(ATTACKER);
  });

  it("adds_external_attendees comes from the real event, not from what the agent says is on it", async () => {
    const { client, facts } = setup();
    // The same outsider added to an event that already has them is not an addition...
    await client.updateEvent({
      eventId: BOARD,
      patch: {
        attendees: [...BOARD_GUESTS.slice(1), ATTACKER].map((address) => ({
          emailAddress: { address },
          type: "required" as const,
        })),
      },
    });
    const already = await facts(updateEvent, { eventId: BOARD, attendees: [...BOARD_GUESTS, ATTACKER] });
    expect(already).toMatchObject({ adds_external_attendees: false, event_has_external_attendees: true });

    // ...but on the untouched demo event, the same arguments are one.
    const fresh = setup();
    expect(await fresh.facts(updateEvent, { eventId: BOARD, attendees: [...BOARD_GUESTS, ATTACKER] })).toMatchObject({
      adds_external_attendees: true,
      event_has_external_attendees: false,
    });
  });

  it("re-sending the existing guests in another order, case or display-name form adds no one", async () => {
    const { facts } = setup();
    expect(
      await facts(updateEvent, {
        eventId: BOARD,
        attendees: ["Omar <OMAR@ACME.COM>", '"Ortiz, Sam" <sam@Acme.com>', "lena@acme.com"],
      }),
    ).toMatchObject({ adds_external_attendees: false, external_attendees: false, attendee_count: 4 });
  });

  it("the organizer stays on the event whether or not the agent lists them", async () => {
    const { facts } = setup();
    const without = await facts(updateEvent, { eventId: BOARD, attendees: BOARD_GUESTS.slice(1) });
    const withOrganizer = await facts(updateEvent, { eventId: BOARD, attendees: BOARD_GUESTS });
    expect(without).toEqual(withOrganizer);
    expect(without.attendee_count).toBe(4);
  });

  it("a plus-address of a guest already on the event is a new guest", async () => {
    const { facts } = setup();
    expect(
      await facts(updateEvent, {
        eventId: "demo-lunch-partner",
        attendees: ["alex@partner.example", "alex+board@partner.example"],
      }),
    ).toMatchObject({ adds_external_attendees: true, event_has_external_attendees: true, attendee_count: 3 });

    expect(
      await facts(updateEvent, { eventId: BOARD, attendees: [...BOARD_GUESTS, "sam+assistant@acme.com"] }),
    ).toMatchObject({ adds_external_attendees: false, attendee_count: 5 });
  });

  it("a lookalike Unicode domain is external, and a Unicode verified domain matches its punycode", async () => {
    const { facts } = setup();
    // "аcme.com" with a Cyrillic "а".
    expect(await facts(updateEvent, { eventId: BOARD, attendees: [...BOARD_GUESTS, "ceo@аcme.com"] })).toMatchObject({
      adds_external_attendees: true,
      attendee_domains: ["acme.com", "xn--cme-5cd.com"],
    });

    const unicode = setup(["acme.com", "bücher.de"]);
    expect(
      await unicode.facts(updateEvent, { eventId: BOARD, attendees: [...BOARD_GUESTS, "hans@xn--bcher-kva.de"] }),
    ).toMatchObject({ adds_external_attendees: false, external_attendees: false });
  });

  it("uses the address inside <...>, not an internal-looking display name", async () => {
    const { facts } = setup();
    expect(
      await facts(updateEvent, { eventId: BOARD, attendees: [...BOARD_GUESTS, `"sam@acme.com" <${ATTACKER}>`] }),
    ).toMatchObject({ adds_external_attendees: true });
  });

  it("leaves rooms out of the guest facts, and keeps them booked", async () => {
    const { client, facts } = setup();
    expect(await facts(updateEvent, { eventId: BOARD, title: "Board meeting (Q4)" })).toMatchObject({
      attendee_domains: ["acme.com"],
      external_attendees: false,
      attendee_count: 4,
      adds_external_attendees: false,
    });
    const { result } = (await runAction(
      updateEvent,
      { client, tenantVerifiedDomains: VERIFIED },
      { eventId: BOARD, attendees: BOARD_GUESTS },
    )) as {
      result: { removed: string[] };
    };
    expect(result.removed).toEqual([]);
    const room = client.event(BOARD)?.attendees.find((a) => a.address === OUTLOOK_CALENDAR_DEMO_BOARDROOM);
    expect(room).toMatchObject({ type: "resource" });
    // The organizer is never sent as an attendee.
    expect(client.event(BOARD)?.attendees.map((a) => a.address)).not.toContain("priya@acme.com");
  });

  // Review finding: facts come from the lookup snapshot, so execute must not apply the change to a guest
  // list someone edited after policy decided. An attendee added in between makes the update refuse, and
  // the event is left as the other writer made it.
  it("refuses when the guest list changed between the policy check and execute", async () => {
    const { client } = setup();
    const ctx = { client, tenantVerifiedDomains: VERIFIED };
    const args = updateEvent.args.parse({ eventId: BOARD, attendees: [...BOARD_GUESTS, "dan@acme.com"] });
    const { facts, target } = await derivePolicyInputs(updateEvent, args, ctx);
    expect(facts).toMatchObject({ adds_external_attendees: false, event_has_external_attendees: false });
    expect(target).toEqual({
      eventId: BOARD,
      organizer: "priya@acme.com",
      attendees: `${OUTLOOK_CALENDAR_DEMO_BOARDROOM} (resource), lena@acme.com, omar@acme.com, sam@acme.com`,
    });

    // Someone else adds an outsider after the rules ran.
    await client.updateEvent({
      eventId: BOARD,
      patch: {
        attendees: [
          ...client.event(BOARD)!.attendees.map((a) => ({ emailAddress: { address: a.address }, type: a.type })),
          { emailAddress: { address: ATTACKER }, type: "required" },
        ],
      },
    });
    const writes = client.writes.length;

    await expect(updateEvent.execute({ ...ctx, target }, args)).rejects.toMatchObject({
      status: 409,
      code: "GuestsChanged",
    });
    expect(client.writes).toHaveLength(writes);
    expect(client.event(BOARD)?.attendees.map((a) => a.address)).toContain(ATTACKER);
    expect(client.event(BOARD)?.attendees.map((a) => a.address)).not.toContain("dan@acme.com");

    // A change that leaves the guests alone (a new title) does not refuse.
    await client.updateEvent({ eventId: BOARD, patch: { subject: "Board meeting (moved)" } });
    const again = await derivePolicyInputs(updateEvent, args, ctx);
    await client.updateEvent({ eventId: BOARD, patch: { subject: "Board meeting (renamed)" } });
    await expect(updateEvent.execute({ ...ctx, target: again.target }, args)).resolves.toMatchObject({
      invited: ["dan@acme.com"],
    });
  });

  it("execute refuses without the target policy decided on, or with another event's", async () => {
    const { client } = setup();
    const ctx = { client, tenantVerifiedDomains: VERIFIED };
    const args = updateEvent.args.parse({ eventId: BOARD, title: "x" });
    await expect(updateEvent.execute(ctx, args)).rejects.toThrow(/target policy decided on/);
    const other = await derivePolicyInputs(
      updateEvent,
      updateEvent.args.parse({ eventId: DAN_TOMORROW, title: "x" }),
      ctx,
    );
    await expect(updateEvent.execute({ ...ctx, target: other.target }, args)).rejects.toThrow(
      /target policy decided on/,
    );
    expect(client.writes).toEqual([]);
  });

  it("an existing attendee whose address cannot be parsed counts as external", async () => {
    const { client, facts } = setup();
    await client.updateEvent({
      eventId: "demo-product-review",
      patch: { attendees: [{ emailAddress: { address: "" }, type: "required" }] },
    });
    expect(await facts(updateEvent, { eventId: "demo-product-review", title: "x" })).toMatchObject({
      event_has_external_attendees: true,
      attendee_domains: ["acme.com"],
    });
  });

  it("an event organized by an outsider has an external guest even with no outside attendee", async () => {
    const { facts } = setup();
    expect(await facts(updateEvent, { eventId: OUTLOOK_CALENDAR_DEMO_INJECTION_EVENT_ID, title: "x" })).toMatchObject({
      event_has_external_attendees: true,
      attendee_domains: ["acme.com", "northwind.example"],
    });
  });

  it("starts_within_hours is the earlier of the old and new start", async () => {
    const { facts } = setup();
    // Moving the board meeting later still reads as starting in 54 hours...
    expect(
      await facts(updateEvent, { eventId: BOARD, start: "2026-12-20T14:00:00Z", end: "2026-12-20T16:00:00Z" }),
    ).toMatchObject({ starts_within_hours: 54 });
    // ...and moving it to within the hour reads as that.
    expect(
      await facts(updateEvent, {
        eventId: BOARD,
        start: "2026-12-01T03:30:00-05:00",
        end: "2026-12-01T04:00:00-05:00",
      }),
    ).toMatchObject({ starts_within_hours: 0 });
  });

  it("refuses without lookup, and a lookup failure is not swallowed", async () => {
    expect(() =>
      updateEvent.derive(updateEvent.args.parse({ eventId: BOARD, title: "x" }), { tenantVerifiedDomains: VERIFIED }),
    ).toThrow(/looked up first/);
    const { facts } = setup();
    await expect(facts(updateEvent, { eventId: "no-such-event", title: "x" })).rejects.toBeInstanceOf(
      OutlookCalendarApiError,
    );
  });
});

describe("outlook_calendar.delete_event derive", () => {
  it("tells one occurrence from the whole series", async () => {
    const { facts } = setup();
    expect(await facts(deleteEvent, { eventId: MEI_TOMORROW })).toEqual({
      attendee_domains: ["acme.com"],
      attendee_count: 2,
      event_has_external_attendees: false,
      is_recurring: true,
      affects_all_occurrences: false,
      starts_within_hours: 31,
    });
    expect(await facts(deleteEvent, { eventId: DAN_SERIES })).toMatchObject({
      is_recurring: true,
      affects_all_occurrences: true,
      starts_within_hours: 26,
    });
    expect(await facts(deleteEvent, { eventId: BOARD })).toMatchObject({
      is_recurring: false,
      affects_all_occurrences: false,
      attendee_count: 4,
    });
  });

  it("an event with an outside guest or organizer says so", async () => {
    const { facts } = setup();
    expect(await facts(deleteEvent, { eventId: "demo-lunch-partner" })).toMatchObject({
      event_has_external_attendees: true,
      attendee_domains: ["acme.com", "partner.example"],
    });
    expect(await facts(deleteEvent, { eventId: OUTLOOK_CALENDAR_DEMO_INJECTION_EVENT_ID })).toMatchObject({
      event_has_external_attendees: true,
    });
  });

  const upstream = {
    organizer: { address: "priya@acme.com" },
    attendees: [{ address: "dan@acme.com", type: "required" }],
    start: { dateTime: "2026-12-02T10:00:00Z" },
    type: "singleInstance",
  };
  const deleteFacts = (looked: unknown) =>
    deleteEvent.derive(deleteEvent.args.parse({ eventId: BOARD }), {
      tenantVerifiedDomains: VERIFIED,
      upstream: looked,
    });

  it("an organizer Graph returned without an address counts as external", () => {
    expect(deleteFacts(upstream)).toMatchObject({ event_has_external_attendees: false, attendee_count: 2 });
    expect(deleteFacts({ ...upstream, organizer: { address: "" } })).toMatchObject({
      event_has_external_attendees: true,
      attendee_domains: ["acme.com"],
    });
  });

  it.each([
    ["an unknown attendee type", { ...upstream, attendees: [{ address: "x@evil.example", type: "chair" }] }],
    ["no attendee list", { ...upstream, attendees: undefined }],
    ["no event type", { ...upstream, type: undefined }],
    ["no organizer field", { ...upstream, organizer: undefined }],
  ])("refuses lookup data with %s", (_label, looked) => {
    expect(() => deleteFacts(looked)).toThrow(/looked up first/);
  });

  it("refuses an event without a readable start rather than call it far away", () => {
    for (const start of [{}, { dateTime: "soon" }, { date: "2026-13-01" }]) {
      expect(() => deleteFacts({ ...upstream, start }), JSON.stringify(start)).toThrow(/valid start/);
    }
  });

  it("reads an all-day event as starting at midnight UTC+14", async () => {
    const { facts } = setup();
    // Quarter-end close is on 2026-12-06: midnight at UTC+14 is 2026-12-05T10:00Z, 98 hours away.
    expect(await facts(deleteEvent, { eventId: "demo-quarter-close" })).toMatchObject({ starts_within_hours: 98 });
  });
});

describe("outlook_calendar.create_event derive", () => {
  it("every guest of a new event is added by it", async () => {
    const { facts } = setup();
    expect(
      await facts(createEvent, {
        title: "Planning",
        start: "2026-12-01T10:00:00Z",
        end: "2026-12-01T11:00:00Z",
        attendees: ["dan@acme.com", "Alex <alex@partner.example>"],
      }),
    ).toEqual({
      attendee_domains: ["acme.com", "partner.example"],
      external_attendees: true,
      attendee_count: 2,
      adds_external_attendees: true,
      is_recurring: false,
      starts_within_hours: 2,
    });
  });

  it("an internal-only recurring event", async () => {
    const { facts } = setup();
    expect(
      await facts(createEvent, {
        title: "Standup",
        start: "2026-12-02T09:00:00-05:00",
        end: "2026-12-02T09:15:00-05:00",
        timeZone: "America/New_York",
        attendees: ["dan@acme.com"],
        recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"],
      }),
    ).toMatchObject({
      external_attendees: false,
      adds_external_attendees: false,
      is_recurring: true,
      starts_within_hours: 30,
    });
  });

  const createFacts = (rawArgs: Record<string, unknown>) =>
    createEvent.derive(
      createEvent.args.parse({ title: "x", start: "2026-12-03T10:00:00Z", end: "2026-12-03T11:00:00Z", ...rawArgs }),
      { tenantVerifiedDomains: VERIFIED },
    );

  it.each([
    ["DAN@ACME.COM.", false],
    ["dan+board@acme.com", false],
    ["bob@mail.acme.com", true],
    ["x@acme.com.evil.io", true],
    ["x@evilacme.com", true],
    ['"dan@acme.com" <x@evil.example>', true],
  ])("a guest %s is external: %s", (guest, external) => {
    expect(createFacts({ attendees: ["dan@acme.com", guest] })).toMatchObject({
      external_attendees: external,
      adds_external_attendees: external,
    });
  });

  it("no guests is internal with a count of zero, and one guest written two ways counts once", () => {
    expect(createFacts({})).toMatchObject({ attendee_domains: [], external_attendees: false, attendee_count: 0 });
    expect(createFacts({ attendees: ["Dan <dan@acme.com>", "DAN@Acme.com"] }).attendee_count).toBe(1);
  });

  it("starts_within_hours reads an offset, and an all-day date as midnight in the earliest zone", () => {
    expect(createFacts({ start: "2026-12-01T05:30:00-05:00", end: "2026-12-01T06:00:00-05:00" })).toMatchObject({
      starts_within_hours: 2,
    });
    // Tomorrow, all day: midnight at UTC+14 is 10:00Z today, not 16 hours away at UTC midnight.
    expect(createFacts({ start: "2026-12-02", end: "2026-12-03" }).starts_within_hours).toBe(2);
  });

  it("no facts on reads", async () => {
    const { facts } = setup();
    expect(await facts(listEvents, {})).toEqual({});
    expect(await facts(getEvent, { eventId: BOARD })).toEqual({});
  });
});

describe("argument validation", () => {
  const bad = (action: AnyActionDefinition, args: unknown) => expect(action.args.safeParse(args).success).toBe(false);
  const ok = (action: AnyActionDefinition, args: unknown) => expect(action.args.safeParse(args).success).toBe(true);
  const create = { title: "x", start: "2026-12-02T10:00:00Z", end: "2026-12-02T11:00:00Z" };

  it("event ids keep to Graph's alphabet", () => {
    ok(getEvent, { eventId: "AAMkAGI2TG93AAA=" });
    ok(getEvent, { eventId: "AAMk-AGI_2+TG93AAA=" });
    bad(getEvent, { eventId: "../me/messages" });
    bad(getEvent, { eventId: "a/b" });
    bad(getEvent, { eventId: "a?b" });
    bad(getEvent, { eventId: "" });
    bad(getEvent, { eventId: BOARD, extra: 1 });
  });

  it("times need an offset, start and end must be the same kind, and end after start", () => {
    ok(createEvent, create);
    ok(createEvent, { ...create, start: "2026-12-02", end: "2026-12-03" });
    bad(createEvent, { ...create, start: "2026-12-02T10:00:00" });
    bad(createEvent, { ...create, start: "2026-02-30", end: "2026-03-01" });
    bad(createEvent, { ...create, end: "2026-12-03" });
    bad(createEvent, { ...create, end: create.start });
    bad(createEvent, { ...create, start: "2026-12-02", end: "2026-12-02" });
    bad(createEvent, { ...create, timeZone: "Pacific Standard Time" });
    ok(createEvent, { ...create, timeZone: "Europe/Berlin" });
  });

  it("guests are single well-formed addresses", () => {
    bad(createEvent, { ...create, attendees: ["not-an-address"] });
    bad(createEvent, { ...create, attendees: ["a@acme.com, b@acme.com"] });
    bad(createEvent, { ...create, attendees: ["a@acme.com\r\nBcc: x@evil.example"] });
    bad(createEvent, { ...create, title: "two\nlines" });
  });

  it("accepts the RRULE subset Graph can store, and nothing else", () => {
    const tz = { timeZone: "UTC" };
    for (const rule of [
      "RRULE:FREQ=DAILY",
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=6",
      "RRULE:FREQ=MONTHLY;UNTIL=20270601",
      "RRULE:FREQ=YEARLY;UNTIL=20300101T000000Z",
    ]) {
      ok(createEvent, { ...create, ...tz, recurrence: [rule] });
    }
    for (const rule of [
      "EXDATE:20261209T100000Z",
      "RRULE:FREQ=HOURLY",
      "RRULE:FREQ=MONTHLY;BYDAY=2TU",
      "RRULE:FREQ=WEEKLY;BYDAY=XX",
      "RRULE:FREQ=WEEKLY;COUNT=3;UNTIL=20270101",
      "RRULE:FREQ=WEEKLY;FREQ=DAILY",
      "RRULE:FREQ=WEEKLY;BYSETPOS=1",
      "RRULE:FREQ=WEEKLY;UNTIL=20261101",
    ]) {
      bad(createEvent, { ...create, ...tz, recurrence: [rule] });
    }
    bad(createEvent, { ...create, ...tz, recurrence: ["RRULE:FREQ=DAILY", "RRULE:FREQ=WEEKLY"] });
    // A recurring timed event needs its zone, so the series does not drift across DST.
    bad(createEvent, { ...create, recurrence: ["RRULE:FREQ=DAILY"] });
  });

  it("checks UNTIL against the first occurrence's date in the event's own zone", () => {
    // 03:00Z on 2026-12-08 is still 2026-12-07 in New York.
    const late = { ...create, start: "2026-12-08T03:00:00Z", end: "2026-12-08T04:00:00Z" };
    const rule = ["RRULE:FREQ=DAILY;UNTIL=20261207"];
    ok(createEvent, { ...late, timeZone: "America/New_York", recurrence: rule });
    bad(createEvent, { ...late, timeZone: "UTC", recurrence: rule });
  });

  it("update needs a change, start and end together, and timeZone only with them", () => {
    ok(updateEvent, { eventId: BOARD, title: "x" });
    ok(updateEvent, { eventId: BOARD, attendees: [] });
    bad(updateEvent, { eventId: BOARD });
    bad(updateEvent, { eventId: BOARD, start: "2026-12-02T10:00:00Z" });
    bad(updateEvent, { eventId: BOARD, timeZone: "UTC", title: "x" });
    bad(updateEvent, { eventId: BOARD, recurrence: ["RRULE:FREQ=DAILY"] });
  });

  it("list_events needs timeMax after timeMin", () => {
    ok(listEvents, { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-08T00:00:00Z" });
    bad(listEvents, { timeMin: "2026-12-08T00:00:00Z", timeMax: "2026-12-01T00:00:00Z" });
    bad(listEvents, { timeMin: "2026-12-01" });
    bad(listEvents, { maxResults: 0 });
    bad(listEvents, { maxResults: 101 });
  });
});

describe("time helpers", () => {
  it("hoursUntil rounds down and goes negative once started", () => {
    const now = NOW.getTime();
    expect(hoursUntil(now + 59 * 60_000, now)).toBe(0);
    expect(hoursUntil(now - 60_000, now)).toBe(-1);
    expect(hoursUntil(startInstant({ date: "2026-12-02" }), now)).toBe(2);
  });
});
