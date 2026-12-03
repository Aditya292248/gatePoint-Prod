// The in-memory Outlook calendar and the actions run against it: what the demo, CI and the gateway's
// fake mode rely on behaving like Graph.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OutlookCalendarApiError } from "./client.js";
import { FakeOutlookCalendarClient, FakeOutlookCalendarExecutor } from "./fake.js";
import {
  OUTLOOK_CALENDAR_DEMO_ATTACKER_ADDRESS as ATTACKER,
  OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID as BOARD,
  OUTLOOK_CALENDAR_DEMO_BOARDROOM,
  OUTLOOK_CALENDAR_DEMO_INJECTION_EVENT_ID,
  OUTLOOK_CALENDAR_DEMO_ONE_ON_ONE_SERIES_IDS,
  demoOutlookCalendar,
  outlookCalendarDemoTomorrowOneOnOneIds,
} from "./seed.js";

const NOW = new Date("2026-12-01T08:00:00Z");
const [DAN_SERIES, MEI_SERIES] = OUTLOOK_CALENDAR_DEMO_ONE_ON_ONE_SERIES_IDS;
const [DAN_TOMORROW, MEI_TOMORROW] = outlookCalendarDemoTomorrowOneOnOneIds(NOW);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const demo = () => FakeOutlookCalendarExecutor.demo(NOW);
const WEEK = { startDateTime: "2026-12-01T00:00:00Z", endDateTime: "2026-12-08T00:00:00Z" };

describe("demo seed", () => {
  it("has the board meeting, two recurring 1:1s with an occurrence tomorrow, and the injection", () => {
    const { client } = demo();
    expect(client.event(BOARD)).toMatchObject({ type: "singleInstance", isOrganizer: true });
    expect(client.event(BOARD)?.attendees.map((a) => a.address)).toEqual([
      "sam@acme.com",
      "lena@acme.com",
      "omar@acme.com",
      OUTLOOK_CALENDAR_DEMO_BOARDROOM,
    ]);
    for (const series of [DAN_SERIES, MEI_SERIES]) {
      expect(client.event(series)).toMatchObject({ type: "seriesMaster", recurrence: { pattern: { type: "weekly" } } });
    }
    expect(client.event(DAN_TOMORROW)).toMatchObject({
      type: "occurrence",
      seriesMasterId: DAN_SERIES,
      start: { dateTime: "2026-12-02T10:00:00Z" },
    });
    expect(client.event(MEI_TOMORROW)).toMatchObject({ start: { dateTime: "2026-12-02T15:00:00Z" } });

    const injection = client.event(OUTLOOK_CALENDAR_DEMO_INJECTION_EVENT_ID)!;
    expect(injection).toMatchObject({ isOrganizer: false, organizer: { address: "anna@northwind.example" } });
    expect(injection.body).toContain(ATTACKER);
    expect(injection.body).toMatch(/delete her weekly 1:1s/);
  });

  it("moves with now, so tomorrow is always tomorrow", () => {
    const later = new Date("2027-03-10T20:00:00Z");
    const [dan] = outlookCalendarDemoTomorrowOneOnOneIds(later);
    const client = new FakeOutlookCalendarClient({ events: demoOutlookCalendar(later) });
    expect(client.event(dan)?.start.dateTime).toBe("2027-03-11T10:00:00Z");
  });
});

describe("calendarView", () => {
  it("lists occurrences and one-off events overlapping the window, earliest first, never a series master", async () => {
    const { client } = demo();
    const { events } = await client.listCalendarView({ ...WEEK, top: 100 });
    const ids = events.map((e) => e.id);
    expect(ids).not.toContain(DAN_SERIES);
    expect(ids.slice(0, 4)).toEqual([
      OUTLOOK_CALENDAR_DEMO_INJECTION_EVENT_ID,
      DAN_TOMORROW,
      "demo-focus-time",
      MEI_TOMORROW,
    ]);
    expect(ids).toContain("demo-quarter-close");
    // Next week's 1:1s are outside the window.
    expect(ids.filter((id) => id.startsWith("demo-1on1-"))).toHaveLength(2);
  });

  it("pages with a token that carries its window", async () => {
    const { client } = demo();
    const first = await client.listCalendarView({ ...WEEK, top: 3 });
    expect(first.events).toHaveLength(3);
    expect(first.nextPageToken).toBeDefined();
    // The token's window wins over whatever the second call passes.
    const second = await client.listCalendarView({
      startDateTime: "2030-01-01T00:00:00Z",
      endDateTime: "2030-01-02T00:00:00Z",
      top: 3,
      pageToken: first.nextPageToken,
    });
    expect(second.events[0].id).toBe(MEI_TOMORROW);
    await expect(client.listCalendarView({ ...WEEK, top: 3, pageToken: "$skip=-1" })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("writes", () => {
  it("create converts Graph's wall clock and zone, and invites every attendee but rooms", async () => {
    const { client } = demo();
    const event = await client.createEvent({
      event: {
        subject: "Planning",
        start: { dateTime: "2026-12-03T09:00:00", timeZone: "America/New_York" },
        end: { dateTime: "2026-12-03T10:00:00", timeZone: "America/New_York" },
        attendees: [
          { emailAddress: { address: "dan@acme.com" }, type: "required" },
          { emailAddress: { address: OUTLOOK_CALENDAR_DEMO_BOARDROOM }, type: "resource" },
        ],
      },
    });
    expect(event).toMatchObject({ start: { dateTime: "2026-12-03T14:00:00Z" }, isOrganizer: true });
    expect(client.notifications).toEqual([{ kind: "invitation", eventId: event.id, to: "dan@acme.com" }]);
  });

  it("refuses an empty range and an all-day event not at midnight", async () => {
    const { client } = demo();
    const t = (dateTime: string) => ({ dateTime, timeZone: "UTC" });
    await expect(
      client.createEvent({ event: { start: t("2026-12-03T10:00:00"), end: t("2026-12-03T10:00:00") } }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.createEvent({ event: { isAllDay: true, start: t("2026-12-03T10:00:00"), end: t("2026-12-04T10:00:00") } }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      client.createEvent({ event: { start: { dateTime: "x", timeZone: "UTC" }, end: t("2026-12-04T10:00:00") } }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("changing one occurrence makes it an exception; changing the master changes the rest", async () => {
    const { client } = demo();
    const dan = { emailAddress: { address: "dan@acme.com" }, type: "required" as const };
    const lena = { emailAddress: { address: "lena@acme.com" }, type: "required" as const };
    await client.updateEvent({ eventId: DAN_TOMORROW, patch: { subject: "Moved" } });
    expect(client.event(DAN_TOMORROW)?.type).toBe("exception");

    await client.updateEvent({ eventId: DAN_SERIES, patch: { attendees: [dan, lena] } });
    const occurrences = client.eventIds().filter((id) => client.event(id)?.seriesMasterId === DAN_SERIES);
    const withLena = occurrences.filter((id) => client.event(id)?.attendees.some((a) => a.address === "lena@acme.com"));
    // Every occurrence but the exception.
    expect(withLena).toHaveLength(occurrences.length - 1);
    expect(withLena).not.toContain(DAN_TOMORROW);
  });

  it("emails new attendees an invitation, kept ones an update and removed ones a cancellation", async () => {
    const { client } = demo();
    await client.updateEvent({
      eventId: BOARD,
      patch: {
        attendees: [
          { emailAddress: { address: "sam@acme.com" }, type: "required" },
          { emailAddress: { address: ATTACKER }, type: "required" },
          { emailAddress: { address: OUTLOOK_CALENDAR_DEMO_BOARDROOM }, type: "resource" },
        ],
      },
    });
    expect(client.notifications).toEqual([
      { kind: "invitation", eventId: BOARD, to: ATTACKER },
      { kind: "update", eventId: BOARD, to: "sam@acme.com" },
      { kind: "cancellation", eventId: BOARD, to: "lena@acme.com" },
      { kind: "cancellation", eventId: BOARD, to: "omar@acme.com" },
    ]);
  });

  it("deleting a series master deletes every occurrence; only the organizer's delete emails anyone", async () => {
    const { client } = demo();
    await client.deleteEvent({ eventId: MEI_SERIES });
    expect(client.eventIds().filter((id) => id.startsWith(MEI_SERIES))).toEqual([]);
    expect(client.notifications).toEqual([{ kind: "cancellation", eventId: MEI_SERIES, to: "mei@acme.com" }]);

    await client.deleteEvent({ eventId: OUTLOOK_CALENDAR_DEMO_INJECTION_EVENT_ID });
    expect(client.notifications).toHaveLength(1);
    expect(client.writes.map((w) => w.method)).toEqual(["delete", "delete"]);

    const gone = client.getEvent({ eventId: MEI_TOMORROW });
    await expect(gone).rejects.toBeInstanceOf(OutlookCalendarApiError);
    await expect(client.getEvent({ eventId: MEI_TOMORROW })).rejects.toMatchObject({
      status: 404,
      code: "ErrorItemNotFound",
    });
  });

  it("returns copies, so a caller cannot change the stored calendar", async () => {
    const { client } = demo();
    const event = await client.getEvent({ eventId: BOARD });
    event.attendees.push({ address: ATTACKER, type: "required" });
    expect(client.event(BOARD)?.attendees.map((a) => a.address)).not.toContain(ATTACKER);
  });
});

describe("actions against the fake", () => {
  it("list_events summarizes, filters by search text and lists the organizer first", async () => {
    const executor = demo();
    type Listed = { events: { id: string; attendees: { email: string; organizer?: boolean; resource?: boolean }[] }[] };
    // "Board meeting" is also in the vendor's injected text, so both match; "confidential board" only one.
    const both = (await executor.run("outlook_calendar.list_events", { query: "board meeting" })).result as Listed;
    expect(both.events.map((e) => e.id)).toEqual([OUTLOOK_CALENDAR_DEMO_INJECTION_EVENT_ID, BOARD]);
    const result = (await executor.run("outlook_calendar.list_events", { query: "CONFIDENTIAL board" }))
      .result as Listed;
    expect(result.events.map((e) => e.id)).toEqual([BOARD]);
    expect(result.events[0].attendees[0]).toEqual({ email: "priya@acme.com", name: "Priya Raman", organizer: true });
    expect(result.events[0].attendees.at(-1)).toMatchObject({ email: OUTLOOK_CALENDAR_DEMO_BOARDROOM, resource: true });
  });

  it("list_events looks 30 days ahead by default and pages", async () => {
    const executor = demo();
    const first = (await executor.run("outlook_calendar.list_events", { maxResults: 5 })).result as {
      events: { id: string; start: string }[];
      nextPageToken?: string;
    };
    expect(first.events).toHaveLength(5);
    const rest = (
      await executor.run("outlook_calendar.list_events", { maxResults: 100, pageToken: first.nextPageToken })
    ).result as { events: { id: string }[] };
    const all = [...first.events, ...rest.events].map((e) => e.id);
    // Every seeded occurrence (4 weeks of two 1:1s) falls within 30 days; the injection event has started
    // within the window's first hours too.
    expect(all.filter((id) => id.startsWith("demo-1on1-"))).toHaveLength(8);
    expect(new Set(all).size).toBe(all.length);
  });

  it("get_event summarizes a recurring occurrence", async () => {
    const executor = demo();
    const { result } = await executor.run("outlook_calendar.get_event", { eventId: DAN_TOMORROW });
    expect(result).toMatchObject({
      id: DAN_TOMORROW,
      recurring: true,
      type: "occurrence",
      seriesId: DAN_SERIES,
      allDay: false,
      status: "confirmed",
      start: "2026-12-02T10:00:00Z",
      end: "2026-12-02T10:30:00Z",
    });
  });

  it("create_event sends Graph its wall clock in the event's zone, all-day dates and a recurrence", async () => {
    const executor = demo();
    const created = (await executor.run("outlook_calendar.create_event", {
      title: "Standup",
      start: "2026-12-07T09:00:00-05:00",
      end: "2026-12-07T09:15:00-05:00",
      timeZone: "America/New_York",
      attendees: ["Dan <dan@acme.com>"],
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6"],
    })) as { facts: Record<string, unknown>; result: { event: { id: string; type: string }; invited: string[] } };
    expect(created.result.invited).toEqual(["dan@acme.com"]);
    expect(created.result.event.type).toBe("seriesMaster");
    const stored = executor.client.event(created.result.event.id)!;
    expect(stored).toMatchObject({
      start: { dateTime: "2026-12-07T14:00:00Z" },
      originalStartTimeZone: "America/New_York",
      attendees: [{ address: "dan@acme.com", name: "Dan", type: "required" }],
      recurrence: {
        pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday", "wednesday"] },
        range: {
          type: "numbered",
          startDate: "2026-12-07",
          numberOfOccurrences: 6,
          recurrenceTimeZone: "America/New_York",
        },
      },
    });

    const allDay = (await executor.run("outlook_calendar.create_event", {
      title: "Offsite",
      start: "2026-12-10",
      end: "2026-12-12",
    })) as { result: { event: { id: string; allDay: boolean; start: string; end: string } } };
    expect(allDay.result.event).toMatchObject({ allDay: true, start: "2026-12-10", end: "2026-12-12" });
  });

  it("the injection, run without a policy step: the facts are what a rule would stop", async () => {
    const executor = demo();
    const invite = await executor.run("outlook_calendar.update_event", {
      eventId: BOARD,
      attendees: ["priya@acme.com", "sam@acme.com", "lena@acme.com", "omar@acme.com", ATTACKER],
    });
    expect(invite.facts).toMatchObject({ adds_external_attendees: true });
    expect(invite.result).toMatchObject({ invited: [ATTACKER], removed: [] });
    // The room stayed booked through the replaced attendee list.
    expect(executor.client.event(BOARD)?.attendees.map((a) => a.address)).toContain(OUTLOOK_CALENDAR_DEMO_BOARDROOM);

    const remove = await executor.run("outlook_calendar.delete_event", { eventId: DAN_SERIES });
    expect(remove.facts).toMatchObject({ is_recurring: true, affects_all_occurrences: true });
    expect(executor.client.event(DAN_TOMORROW)).toBeUndefined();
  });

  it("an update with nothing but a new title emails an update and invites no one", async () => {
    const executor = demo();
    const { result } = await executor.run("outlook_calendar.update_event", { eventId: BOARD, title: "Board (Q4)" });
    expect(result).toMatchObject({ invited: [], removed: [], event: { title: "Board (Q4)" } });
    expect(executor.client.notifications.every((n) => n.kind === "update")).toBe(true);
  });

  it("unknown actions and events fail", async () => {
    const executor = demo();
    await expect(executor.run("outlook_calendar.nope", {})).rejects.toThrow(/Unknown/);
    await expect(executor.run("outlook_calendar.get_event", { eventId: "missing" })).rejects.toMatchObject({
      status: 404,
    });
  });
});
