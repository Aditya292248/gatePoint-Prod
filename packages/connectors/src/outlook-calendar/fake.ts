// An in-memory Outlook calendar for tests, CI and the offline demo. FakeOutlookCalendarClient implements
// OutlookCalendarClient over one seeded calendar (the owner's) and records every write and every email
// Graph would send about it; FakeOutlookCalendarExecutor runs the actions against it. It answers the way
// Graph does where the actions depend on it: 404 ErrorItemNotFound for an unknown or deleted event, 400
// for an event without a valid start and end. A recurring series is seeded as its master plus explicit
// occurrences (it does not expand recurrence patterns); calendarView lists the occurrences, never the
// master. Changing one occurrence makes it an exception; changing the master's attendees changes every
// occurrence that is not an exception; deleting the master deletes every occurrence.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import { externalTest, guestOf, isRoom, type IsExternal } from "./attendees.js";
import {
  OutlookCalendarApiError,
  type OutlookDateTimeTimeZone,
  type OutlookAttendee,
  type OutlookCalendarClient,
  type OutlookEvent,
  type OutlookEventInput,
  type OutlookEventType,
  type OutlookRecurrence,
} from "./client.js";
import { outlookCalendarConnector } from "./manifest.js";
import { OUTLOOK_CALENDAR_DEMO_OWNER, OUTLOOK_CALENDAR_DEMO_TENANT_DOMAINS, demoOutlookCalendar } from "./seed.js";
import { instantOfGraphTime, isAllDayDate, utcString, type EventTime } from "./time.js";

export interface SeedEvent {
  id: string;
  subject: string;
  body?: string;
  location?: string;
  // An RFC 3339 instant, or a date ("2026-12-02") for an all-day event.
  start: string;
  end: string;
  timeZone?: string;
  // Defaults to the calendar's owner.
  organizer?: { address: string; name?: string };
  // Not including the organizer, as Graph lists them.
  attendees?: OutlookAttendee[];
  // Defaults to "singleInstance", or "occurrence" when seriesMasterId is set.
  type?: OutlookEventType;
  seriesMasterId?: string;
  // Set on a series master. Its occurrences are seeded separately, with seriesMasterId.
  recurrence?: OutlookRecurrence;
}

// An email Graph would send because of a write.
export interface FakeNotification {
  kind: "invitation" | "update" | "cancellation";
  eventId: string;
  to: string;
}

export interface FakeOutlookCalendarWrite {
  method: "create" | "update" | "delete";
  eventId: string;
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

function seedTime(value: string): EventTime {
  return isAllDayDate(value) ? { date: value } : { dateTime: utcString(Date.parse(value)) };
}

// The fake reads an all-day date as UTC midnight.
function instant(time: EventTime): number {
  if (time.dateTime) return Date.parse(time.dateTime);
  if (time.date) return Date.parse(`${time.date}T00:00:00Z`);
  return Number.NaN;
}

function notFound(): OutlookCalendarApiError {
  return new OutlookCalendarApiError(
    404,
    "The specified object was not found in the store.",
    "http",
    "ErrorItemNotFound",
  );
}

function invalid(message: string): OutlookCalendarApiError {
  return new OutlookCalendarApiError(400, message, "http", "ErrorInvalidRequest");
}

// A Graph dateTimeTimeZone as the fake stores it, or a 400 the way Graph refuses one.
function inputTime(time: OutlookDateTimeTimeZone | undefined, isAllDay: boolean): EventTime {
  if (!time) throw invalid("Start and end are required");
  let at: number;
  try {
    at = instantOfGraphTime(time.dateTime, time.timeZone);
  } catch {
    throw invalid("Invalid dateTime or timeZone");
  }
  if (!isAllDay) return { dateTime: utcString(at) };
  if (!/T00:00(?::00(?:\.0+)?)?$/.test(time.dateTime)) {
    throw invalid("An all-day event's start and end must be at midnight");
  }
  return { date: time.dateTime.slice(0, 10) };
}

function toAttendees(input: NonNullable<OutlookEventInput["attendees"]>): OutlookAttendee[] {
  return input.map((attendee) => ({
    address: attendee.emailAddress.address,
    ...(attendee.emailAddress.name ? { name: attendee.emailAddress.name } : {}),
    type: attendee.type,
    response: "none",
  }));
}

const PAGE_KEYS = new Set(["startDateTime", "endDateTime", "$skip"]);

export class FakeOutlookCalendarClient implements OutlookCalendarClient {
  readonly owner: string;
  // Every email the writes caused, in order.
  readonly notifications: FakeNotification[] = [];
  readonly writes: FakeOutlookCalendarWrite[] = [];
  private readonly events = new Map<string, OutlookEvent>();
  // The owner's own domain is the organization, for telling rooms from guests.
  private readonly isExternal: IsExternal;
  private nextId = 1;

  constructor(options: { events?: SeedEvent[]; owner?: string } = {}) {
    this.owner = (options.owner ?? OUTLOOK_CALENDAR_DEMO_OWNER).toLowerCase();
    const ownerDomain = guestOf(this.owner).domain;
    this.isExternal = externalTest(ownerDomain ? [ownerDomain] : []);
    if (options.events) this.seed(options.events);
  }

  seed(events: SeedEvent[]): void {
    for (const seed of events) {
      const organizer = seed.organizer ?? { address: this.owner };
      const allDay = isAllDayDate(seed.start);
      this.events.set(seed.id, {
        id: seed.id,
        type: seed.type ?? (seed.seriesMasterId ? "occurrence" : seed.recurrence ? "seriesMaster" : "singleInstance"),
        ...(seed.seriesMasterId ? { seriesMasterId: seed.seriesMasterId } : {}),
        subject: seed.subject,
        body: seed.body ?? "",
        location: seed.location ?? "",
        webLink: this.link(seed.id),
        start: seedTime(seed.start),
        end: seedTime(seed.end),
        isAllDay: allDay,
        originalStartTimeZone: seed.timeZone ?? "UTC",
        isCancelled: false,
        isOrganizer: organizer.address.toLowerCase() === this.owner,
        organizer: copy(organizer),
        attendees: copy(seed.attendees ?? []),
        recurrence: seed.recurrence ? copy(seed.recurrence) : null,
      });
    }
  }

  // An event as stored now, or undefined once deleted.
  event(id: string): OutlookEvent | undefined {
    const event = this.events.get(id);
    return event ? copy(event) : undefined;
  }

  eventIds(): string[] {
    return [...this.events.keys()];
  }

  private link(id: string): string {
    return `https://outlook.office365.com/owa/?itemid=${encodeURIComponent(id)}&exvsurl=1&path=/calendar/item`;
  }

  private find(eventId: string): OutlookEvent {
    const event = this.events.get(eventId);
    if (!event) throw notFound();
    return event;
  }

  private checkTimes(start: EventTime, end: EventTime): void {
    const from = instant(start);
    const to = instant(end);
    if (Number.isNaN(from) || Number.isNaN(to)) throw invalid("Missing or invalid start or end");
    if (to <= from) throw invalid("The end time must be after the start time.");
  }

  // Who Graph emails about an event the owner organizes: every attendee but the owner and rooms.
  private recipients(event: Pick<OutlookEvent, "attendees">): string[] {
    return event.attendees
      .filter((attendee) => !isRoom(attendee, this.isExternal))
      .map((attendee) => guestOf(attendee.address).key)
      .filter((key) => key !== this.owner);
  }

  private notify(kind: FakeNotification["kind"], eventId: string, to: readonly string[]): void {
    for (const address of to) this.notifications.push({ kind, eventId, to: address });
  }

  async listCalendarView(params: { startDateTime: string; endDateTime: string; top: number; pageToken?: string }) {
    let { startDateTime, endDateTime } = params;
    let offset = 0;
    if (params.pageToken !== undefined) {
      const token = new URLSearchParams(params.pageToken);
      const keys = [...token.keys()];
      const skip = Number(token.get("$skip"));
      if (keys.some((key) => !PAGE_KEYS.has(key)) || !Number.isInteger(skip) || skip < 0) {
        throw invalid("Invalid page token");
      }
      startDateTime = token.get("startDateTime") ?? startDateTime;
      endDateTime = token.get("endDateTime") ?? endDateTime;
      offset = skip;
    }
    const min = Date.parse(startDateTime);
    const max = Date.parse(endDateTime);
    if (Number.isNaN(min) || Number.isNaN(max)) throw invalid("startDateTime and endDateTime are required");
    const matching = [...this.events.values()]
      .filter((event) => event.type !== "seriesMaster" && !event.isCancelled)
      .filter((event) => instant(event.end) > min && instant(event.start) < max)
      .sort((a, b) => instant(a.start) - instant(b.start) || a.id.localeCompare(b.id));
    const page = matching.slice(offset, offset + params.top);
    const next = offset + params.top;
    const nextPageToken =
      next < matching.length
        ? new URLSearchParams({ startDateTime, endDateTime, $skip: String(next) }).toString()
        : undefined;
    return { events: page.map(copy), ...(nextPageToken ? { nextPageToken } : {}) };
  }

  async getEvent(params: { eventId: string }) {
    return copy(this.find(params.eventId));
  }

  async createEvent(params: { event: OutlookEventInput }) {
    const { event: input } = params;
    const isAllDay = input.isAllDay ?? false;
    const start = inputTime(input.start, isAllDay);
    const end = inputTime(input.end, isAllDay);
    this.checkTimes(start, end);
    const id = `fake-event-${this.nextId++}`;
    const event: OutlookEvent = {
      id,
      type: input.recurrence ? "seriesMaster" : "singleInstance",
      subject: input.subject ?? "",
      body: input.body?.content ?? "",
      location: input.location?.displayName ?? "",
      webLink: this.link(id),
      start,
      end,
      isAllDay,
      originalStartTimeZone: input.start!.timeZone,
      isCancelled: false,
      isOrganizer: true,
      organizer: { address: this.owner },
      attendees: toAttendees(input.attendees ?? []),
      recurrence: input.recurrence ? copy(input.recurrence) : null,
    };
    this.events.set(id, event);
    this.writes.push({ method: "create", eventId: id });
    this.notify("invitation", id, this.recipients(event));
    return copy(event);
  }

  async updateEvent(params: { eventId: string; patch: OutlookEventInput }) {
    const current = this.find(params.eventId);
    const { patch } = params;
    const isAllDay = patch.isAllDay ?? current.isAllDay;
    const next: OutlookEvent = {
      ...copy(current),
      // Changing one occurrence on its own makes it an exception to its series.
      ...(current.type === "occurrence" ? { type: "exception" as const } : {}),
      ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
      ...(patch.body !== undefined ? { body: patch.body.content } : {}),
      ...(patch.location !== undefined ? { location: patch.location.displayName } : {}),
      ...(patch.start !== undefined ? { start: inputTime(patch.start, isAllDay) } : {}),
      ...(patch.end !== undefined ? { end: inputTime(patch.end, isAllDay) } : {}),
      isAllDay,
      ...(patch.recurrence !== undefined ? { recurrence: copy(patch.recurrence) } : {}),
      // A patch replaces the whole attendee list.
      ...(patch.attendees !== undefined ? { attendees: toAttendees(patch.attendees) } : {}),
    };
    this.checkTimes(next.start, next.end);
    this.events.set(next.id, next);
    this.writes.push({ method: "update", eventId: next.id });

    // A series master's attendees are every unchanged occurrence's attendees.
    if (current.type === "seriesMaster" && patch.attendees !== undefined) {
      for (const occurrence of this.events.values()) {
        if (occurrence.seriesMasterId === current.id && occurrence.type === "occurrence") {
          occurrence.attendees = copy(next.attendees);
        }
      }
    }

    if (current.isOrganizer) {
      const before = new Set(this.recipients(current));
      const after = this.recipients(next);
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
    }
    return copy(next);
  }

  async deleteEvent(params: { eventId: string }) {
    const event = this.find(params.eventId);
    // Deleting a series master deletes every occurrence with it.
    const ids = [event.id, ...[...this.events.values()].filter((e) => e.seriesMasterId === event.id).map((e) => e.id)];
    for (const id of ids) this.events.delete(id);
    this.writes.push({ method: "delete", eventId: event.id });
    // An attendee deleting an invitation just removes it from their calendar; only the organizer's
    // delete cancels the meeting for everyone.
    if (event.isOrganizer) this.notify("cancellation", event.id, this.recipients(event));
  }
}

export class FakeOutlookCalendarExecutor {
  readonly client: FakeOutlookCalendarClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: {
      client?: FakeOutlookCalendarClient;
      events?: SeedEvent[];
      owner?: string;
      tenantVerifiedDomains?: readonly string[];
    } = {},
  ) {
    this.client = options.client ?? new FakeOutlookCalendarClient({ owner: options.owner });
    if (options.events) this.client.seed(options.events);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? OUTLOOK_CALENDAR_DEMO_TENANT_DOMAINS;
  }

  // An executor over the demo calendar for the week of `now`, including the prompt-injection event.
  static demo(now: Date = new Date()): FakeOutlookCalendarExecutor {
    return new FakeOutlookCalendarExecutor({ events: demoOutlookCalendar(now) });
  }

  context(): ActionContext<OutlookCalendarClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = outlookCalendarConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Outlook Calendar action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
