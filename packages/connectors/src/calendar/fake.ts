// An in-memory Google Calendar for tests, CI and the offline demo. FakeCalendarClient implements
// CalendarClient over one seeded calendar (the owner's primary) and records every write and every email
// Google would send about it; FakeCalendarExecutor runs the calendar actions against it. It answers the
// way Google does where the actions depend on it: 404 for an unknown event or calendar, 410 for a
// deleted one, 400 for an event without a valid start and end. A recurring series is seeded as its main
// event plus explicit occurrences (it does not expand RRULEs); list returns the occurrences.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import { guestOf, isRoom } from "./attendees.js";
import {
  CalendarApiError,
  PRIMARY_CALENDAR,
  type CalendarAttendee,
  type CalendarClient,
  type CalendarEvent,
  type CalendarEventInput,
  type CalendarEventTime,
  type CalendarSendUpdates,
} from "./client.js";
import { calendarConnector } from "./manifest.js";
import { CALENDAR_DEMO_OWNER, CALENDAR_DEMO_TENANT_DOMAINS, demoCalendar } from "./seed.js";

export interface SeedEvent {
  id: string;
  summary: string;
  description?: string;
  location?: string;
  // An RFC 3339 instant, or a date ("2026-12-02") for an all-day event.
  start: string;
  end: string;
  timeZone?: string;
  // Defaults to the calendar's owner.
  organizer?: string;
  attendees?: CalendarAttendee[];
  // Set on a series' main event. Its occurrences are seeded separately, with recurringEventId.
  recurrence?: string[];
  recurringEventId?: string;
}

// An email Google would send because of a write.
export interface FakeNotification {
  kind: "invitation" | "update" | "cancellation";
  eventId: string;
  to: string;
}

export interface FakeCalendarWrite {
  method: "insert" | "patch" | "delete";
  eventId: string;
  sendUpdates: CalendarSendUpdates;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function seedTime(value: string, timeZone: string | undefined): CalendarEventTime {
  return DATE_ONLY.test(value) ? { date: value } : { dateTime: value, ...(timeZone ? { timeZone } : {}) };
}

// The fake reads an all-day date as UTC midnight.
function instant(time: CalendarEventTime): number {
  if (time.dateTime) return Date.parse(time.dateTime);
  if (time.date) return Date.parse(`${time.date}T00:00:00Z`);
  return Number.NaN;
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

export class FakeCalendarClient implements CalendarClient {
  readonly owner: string;
  // Every email the writes caused, in order.
  readonly notifications: FakeNotification[] = [];
  readonly writes: FakeCalendarWrite[] = [];
  private readonly events = new Map<string, CalendarEvent>();
  private readonly deleted = new Set<string>();
  private nextId = 1;

  constructor(options: { events?: SeedEvent[]; owner?: string } = {}) {
    this.owner = (options.owner ?? CALENDAR_DEMO_OWNER).toLowerCase();
    if (options.events) this.seed(options.events);
  }

  seed(events: SeedEvent[]): void {
    for (const seed of events) {
      const organizer = (seed.organizer ?? this.owner).toLowerCase();
      this.events.set(seed.id, {
        id: seed.id,
        status: "confirmed",
        summary: seed.summary,
        description: seed.description ?? "",
        location: seed.location ?? "",
        htmlLink: this.link(seed.id),
        start: seedTime(seed.start, seed.timeZone),
        end: seedTime(seed.end, seed.timeZone),
        attendees: (seed.attendees ?? []).map((attendee) => this.withSelf(attendee)),
        organizer: { email: organizer, self: organizer === this.owner },
        recurrence: seed.recurrence ?? [],
        ...(seed.recurringEventId ? { recurringEventId: seed.recurringEventId } : {}),
      });
    }
  }

  // An event as stored now, or undefined once deleted.
  event(id: string): CalendarEvent | undefined {
    const event = this.events.get(id);
    return event ? copy(event) : undefined;
  }

  eventIds(): string[] {
    return [...this.events.keys()];
  }

  private link(id: string): string {
    return `https://calendar.google.com/calendar/event?eid=${encodeURIComponent(id)}`;
  }

  private withSelf(attendee: CalendarAttendee): CalendarAttendee {
    const self = attendee.email.toLowerCase() === this.owner;
    return { ...attendee, ...(self ? { self: true } : {}) };
  }

  private checkCalendar(calendarId: string): void {
    if (calendarId !== PRIMARY_CALENDAR && calendarId.toLowerCase() !== this.owner) {
      throw new CalendarApiError(404, "Not Found");
    }
  }

  private find(calendarId: string, eventId: string): CalendarEvent {
    this.checkCalendar(calendarId);
    const event = this.events.get(eventId);
    if (event) return event;
    if (this.deleted.has(eventId)) throw new CalendarApiError(410, "Resource has been deleted");
    throw new CalendarApiError(404, "Not Found");
  }

  private checkTimes(start: CalendarEventTime | undefined, end: CalendarEventTime | undefined): void {
    const from = start ? instant(start) : Number.NaN;
    const to = end ? instant(end) : Number.NaN;
    if (Number.isNaN(from) || Number.isNaN(to)) throw new CalendarApiError(400, "Missing or invalid start or end");
    if (to <= from) throw new CalendarApiError(400, "The specified time range is empty.");
  }

  // Who Google emails: every guest but the owner and rooms, or only those outside the owner's domain.
  private recipients(attendees: readonly CalendarAttendee[], sendUpdates: CalendarSendUpdates): string[] {
    if (sendUpdates === "none") return [];
    const ownerDomain = guestOf(this.owner).domain;
    return attendees
      .filter((attendee) => !isRoom(attendee))
      .map((attendee) => guestOf(attendee.email))
      .filter((guest) => guest.key !== this.owner)
      .filter((guest) => sendUpdates === "all" || guest.domain !== ownerDomain)
      .map((guest) => guest.key);
  }

  private notify(kind: FakeNotification["kind"], eventId: string, to: readonly string[]): void {
    for (const address of to) this.notifications.push({ kind, eventId, to: address });
  }

  async listEvents(params: {
    calendarId: string;
    timeMin?: string;
    timeMax?: string;
    q?: string;
    maxResults: number;
    pageToken?: string;
  }) {
    this.checkCalendar(params.calendarId);
    const min = params.timeMin ? Date.parse(params.timeMin) : -Infinity;
    const max = params.timeMax ? Date.parse(params.timeMax) : Infinity;
    const terms = (params.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const matching = [...this.events.values()]
      // singleEvents=true: a series is listed as its occurrences, not its main event.
      .filter((event) => event.recurrence.length === 0 && event.status !== "cancelled")
      .filter((event) => instant(event.end) > min && instant(event.start) < max)
      .filter((event) => {
        const text = [
          event.summary,
          event.description,
          event.location,
          ...event.attendees.flatMap((a) => [a.email, a.displayName ?? ""]),
        ]
          .join("\n")
          .toLowerCase();
        return terms.every((term) => text.includes(term));
      })
      .sort((a, b) => instant(a.start) - instant(b.start) || a.id.localeCompare(b.id));

    const offset = params.pageToken ? Number(params.pageToken) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new CalendarApiError(400, "Invalid page token");
    const page = matching.slice(offset, offset + params.maxResults);
    const next = offset + params.maxResults;
    return {
      events: page.map(copy),
      ...(next < matching.length ? { nextPageToken: String(next) } : {}),
    };
  }

  async getEvent(params: { calendarId: string; eventId: string }) {
    return copy(this.find(params.calendarId, params.eventId));
  }

  async insertEvent(params: { calendarId: string; event: CalendarEventInput; sendUpdates: CalendarSendUpdates }) {
    this.checkCalendar(params.calendarId);
    const { event: input } = params;
    this.checkTimes(input.start, input.end);
    const id = `fake-event-${this.nextId++}`;
    const event: CalendarEvent = {
      id,
      status: "confirmed",
      summary: input.summary ?? "",
      description: input.description ?? "",
      location: input.location ?? "",
      htmlLink: this.link(id),
      start: copy(input.start!),
      end: copy(input.end!),
      attendees: (input.attendees ?? []).map((attendee) => this.withSelf(attendee)),
      organizer: { email: this.owner, self: true },
      recurrence: copy(input.recurrence ?? []),
    };
    this.events.set(id, event);
    this.writes.push({ method: "insert", eventId: id, sendUpdates: params.sendUpdates });
    this.notify("invitation", id, this.recipients(event.attendees, params.sendUpdates));
    return copy(event);
  }

  async patchEvent(params: {
    calendarId: string;
    eventId: string;
    patch: CalendarEventInput;
    sendUpdates: CalendarSendUpdates;
  }) {
    const current = this.find(params.calendarId, params.eventId);
    const { patch } = params;
    const next: CalendarEvent = {
      ...copy(current),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.location !== undefined ? { location: patch.location } : {}),
      ...(patch.start !== undefined ? { start: copy(patch.start) } : {}),
      ...(patch.end !== undefined ? { end: copy(patch.end) } : {}),
      ...(patch.recurrence !== undefined ? { recurrence: copy(patch.recurrence) } : {}),
      // A patch replaces the whole attendee list.
      ...(patch.attendees !== undefined ? { attendees: patch.attendees.map((a) => this.withSelf(a)) } : {}),
    };
    this.checkTimes(next.start, next.end);
    this.events.set(next.id, next);
    this.writes.push({ method: "patch", eventId: next.id, sendUpdates: params.sendUpdates });

    const before = new Set(this.recipients(current.attendees, params.sendUpdates));
    const after = this.recipients(next.attendees, params.sendUpdates);
    this.notify(
      "invitation",
      next.id,
      after.filter((to) => !before.has(to)),
    );
    this.notify(
      "update",
      next.id,
      after.filter((to) => before.has(to)),
    );
    this.notify(
      "cancellation",
      next.id,
      [...before].filter((to) => !after.includes(to)),
    );
    return copy(next);
  }

  async deleteEvent(params: { calendarId: string; eventId: string; sendUpdates: CalendarSendUpdates }) {
    const event = this.find(params.calendarId, params.eventId);
    // Deleting a series' main event deletes every occurrence with it.
    const ids = [
      event.id,
      ...[...this.events.values()].filter((e) => e.recurringEventId === event.id).map((e) => e.id),
    ];
    for (const id of ids) {
      this.events.delete(id);
      this.deleted.add(id);
    }
    this.writes.push({ method: "delete", eventId: event.id, sendUpdates: params.sendUpdates });
    this.notify("cancellation", event.id, this.recipients(event.attendees, params.sendUpdates));
  }
}

export class FakeCalendarExecutor {
  readonly client: FakeCalendarClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: {
      client?: FakeCalendarClient;
      events?: SeedEvent[];
      owner?: string;
      tenantVerifiedDomains?: readonly string[];
    } = {},
  ) {
    this.client = options.client ?? new FakeCalendarClient({ owner: options.owner });
    if (options.events) this.client.seed(options.events);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? CALENDAR_DEMO_TENANT_DOMAINS;
  }

  // An executor over the demo calendar for the week of `now`, including the prompt-injection event.
  static demo(now: Date = new Date()): FakeCalendarExecutor {
    return new FakeCalendarExecutor({ events: demoCalendar(now) });
  }

  context(): ActionContext<CalendarClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = calendarConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown calendar action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
