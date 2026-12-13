// The slice of Microsoft Graph v1.0 the Outlook Calendar actions use, as the OutlookCalendarClient
// interface, and a fetch-based implementation of it. The gateway builds an OutlookCalendarRestClient
// from the user's Microsoft access token; FakeOutlookCalendarClient (fake.ts) stands in for it in tests
// and the demo.
//
// Every event comes back normalized: times as RFC 3339 instants in UTC (or a date for an all-day
// event), attendees flattened, the body as plain text. Writes take Graph's own JSON (OutlookEventInput).
import { z } from "zod";

import { allDayDate, instantOfGraphTime, utcString, type EventTime } from "./time.js";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH } from "../http.js";

// Delegated Microsoft Graph permissions, listed per action. Calendars.Read and Calendars.ReadWrite cover
// the signed-in user's own calendars only (not shared or delegated ones, which are the .Shared
// variants), and neither can touch mail, contacts or mailbox settings.
export const OUTLOOK_CALENDAR_SCOPES = {
  // Read the user's calendars.
  read: "Calendars.Read",
  // Read and write the user's calendars. Includes everything Calendars.Read allows.
  readWrite: "Calendars.ReadWrite",
} as const;

// What the Microsoft sign-in asks for besides the action scopes: a refresh token (offline_access) and
// the user's profile, to know which Microsoft account the connection is (User.Read). No action needs them.
export const OUTLOOK_CALENDAR_CONNECT_SCOPES: readonly string[] = ["offline_access", "User.Read"];

export const OUTLOOK_CALENDAR_GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";

// singleInstance: a one-off event. seriesMaster: a recurring series (changing or deleting it changes
// every occurrence). occurrence: one instance of a series, unchanged. exception: one instance that was
// changed on its own.
export const OUTLOOK_EVENT_TYPES = ["singleInstance", "occurrence", "exception", "seriesMaster"] as const;
export type OutlookEventType = (typeof OUTLOOK_EVENT_TYPES)[number];

export type OutlookAttendeeType = "required" | "optional" | "resource";

export type OutlookResponseStatus =
  "none" | "organizer" | "tentativelyAccepted" | "accepted" | "declined" | "notResponded";

export interface OutlookAttendee {
  // As Graph has it; may be "" when Graph returned none.
  address: string;
  name?: string;
  // "resource" is a room or equipment mailbox, as whoever added it marked it.
  type: OutlookAttendeeType;
  response?: OutlookResponseStatus;
}

// Graph's patternedRecurrence, as stored on a series master.
export interface OutlookRecurrence {
  pattern: {
    type: "daily" | "weekly" | "absoluteMonthly" | "relativeMonthly" | "absoluteYearly" | "relativeYearly";
    interval: number;
    daysOfWeek?: string[];
    dayOfMonth?: number;
    month?: number;
    index?: string;
    firstDayOfWeek?: string;
  };
  range: {
    type: "endDate" | "noEnd" | "numbered";
    startDate: string;
    endDate?: string;
    numberOfOccurrences?: number;
    recurrenceTimeZone?: string;
  };
}

export interface OutlookEvent {
  id: string;
  type: OutlookEventType;
  // Set on an occurrence or exception: the series master's id.
  seriesMasterId?: string;
  subject: string;
  // Plain text.
  body: string;
  location: string;
  webLink: string;
  // An instant in UTC ("2026-12-03T14:00:00Z"), or a date for an all-day event (whose end is exclusive).
  start: EventTime;
  end: EventTime;
  isAllDay: boolean;
  // The zone the event was created in, as Graph names it (IANA or Windows).
  originalStartTimeZone?: string;
  isCancelled: boolean;
  // The signed-in user organizes this event, so changes and deletes email its attendees.
  isOrganizer: boolean;
  organizer: { address: string; name?: string } | null;
  // Not including the organizer, as Graph lists them.
  attendees: OutlookAttendee[];
  // Set on a series master only.
  recurrence: OutlookRecurrence | null;
}

// Graph's dateTimeTimeZone: a wall clock without an offset, and the zone it is in.
export interface OutlookDateTimeTimeZone {
  dateTime: string;
  timeZone: string;
}

export interface OutlookAttendeeInput {
  emailAddress: { address: string; name?: string };
  type: OutlookAttendeeType;
}

// What create and update send, in Graph's own JSON. On update an omitted field is left unchanged and
// `attendees` replaces the whole list.
export interface OutlookEventInput {
  subject?: string;
  body?: { contentType: "text"; content: string };
  location?: { displayName: string };
  start?: OutlookDateTimeTimeZone;
  end?: OutlookDateTimeTimeZone;
  isAllDay?: boolean;
  attendees?: OutlookAttendeeInput[];
  recurrence?: OutlookRecurrence;
}

export interface OutlookCalendarClient {
  // GET /me/calendarView: every occurrence, exception and one-off event overlapping the window (never a
  // series master), earliest first. pageToken is a nextPageToken from an earlier call; it carries its
  // own window, which then wins over startDateTime/endDateTime.
  listCalendarView(params: {
    startDateTime: string;
    endDateTime: string;
    top: number;
    pageToken?: string;
  }): Promise<{ events: OutlookEvent[]; nextPageToken?: string }>;
  // GET /me/events/{id}. 404 for an unknown or deleted event.
  getEvent(params: { eventId: string }): Promise<OutlookEvent>;
  // POST /me/events. Graph emails every attendee an invitation.
  createEvent(params: { event: OutlookEventInput }): Promise<OutlookEvent>;
  // PATCH /me/events/{id}. On an event the user organizes, Graph emails the attendees about the change.
  updateEvent(params: { eventId: string; patch: OutlookEventInput }): Promise<OutlookEvent>;
  // DELETE /me/events/{id}. On an event the user organizes, Graph emails the attendees a cancellation;
  // on a series master, every occurrence goes with it.
  deleteEvent(params: { eventId: string }): Promise<void>;
}

export type OutlookCalendarApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is Graph's HTTP status (404 for an unknown event, 400 for an invalid
// one, 403 for a permission the token lacks), 429 for a rate limit, 504 for a timeout and 502 when Graph
// could not be reached or answered with something that is not the API. `code` is Graph's error code
// ("ErrorItemNotFound"); `retryAfterSeconds` is Graph's Retry-After, when it sent one.
export class OutlookCalendarApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: OutlookCalendarApiErrorKind = "http",
    readonly code?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "OutlookCalendarApiError";
  }
}

// ---- REST implementation ----------------------------------------------------------------------

// Times in UTC and bodies as text, so every response has one shape whatever the mailbox's settings.
// Immutable ids, so an id the agent holds survives the event moving; and the same id kind as Outlook Mail.
const PREFER = 'IdType="ImmutableId", outlook.timezone="UTC", outlook.body-content-type="text"';
const SELECT = [
  "id",
  "type",
  "seriesMasterId",
  "subject",
  "body",
  "location",
  "webLink",
  "start",
  "end",
  "isAllDay",
  "originalStartTimeZone",
  "isCancelled",
  "isOrganizer",
  "organizer",
  "attendees",
  "recurrence",
].join(",");
// The query parameters a calendarView page token may carry.
const PAGE_TOKEN_KEYS = new Set(["startDateTime", "endDateTime", "$top", "$skip", "$skiptoken"]);

export interface OutlookCalendarRestClientOptions {
  // Returns the user's Microsoft access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://graph.microsoft.com/v1.0. A local test server in tests.
  baseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const dateTimeJson = z.object({ dateTime: z.string(), timeZone: z.string() });

const emailAddressJson = z.object({ name: z.string().nullish(), address: z.string().nullish() });

const attendeeJson = z.object({
  type: z.enum(["required", "optional", "resource"]).nullish(),
  status: z
    .object({
      response: z.enum(["none", "organizer", "tentativelyAccepted", "accepted", "declined", "notResponded"]).nullish(),
    })
    .nullish(),
  emailAddress: emailAddressJson.nullish(),
});

const recurrenceJson = z.object({
  pattern: z.object({
    type: z.enum(["daily", "weekly", "absoluteMonthly", "relativeMonthly", "absoluteYearly", "relativeYearly"]),
    interval: z.number(),
    daysOfWeek: z.array(z.string()).nullish(),
    dayOfMonth: z.number().nullish(),
    month: z.number().nullish(),
    index: z.string().nullish(),
    firstDayOfWeek: z.string().nullish(),
  }),
  range: z.object({
    type: z.enum(["endDate", "noEnd", "numbered"]),
    startDate: z.string(),
    endDate: z.string().nullish(),
    numberOfOccurrences: z.number().nullish(),
    recurrenceTimeZone: z.string().nullish(),
  }),
});

const eventJson = z.object({
  id: z.string(),
  // Required: without it a series master would read as a one-off event, so a missing type is refused.
  type: z.enum(OUTLOOK_EVENT_TYPES),
  seriesMasterId: z.string().nullish(),
  subject: z.string().nullish(),
  body: z.object({ contentType: z.string().nullish(), content: z.string().nullish() }).nullish(),
  location: z.object({ displayName: z.string().nullish() }).nullish(),
  webLink: z.string().nullish(),
  start: dateTimeJson,
  end: dateTimeJson,
  isAllDay: z.boolean().nullish(),
  originalStartTimeZone: z.string().nullish(),
  isCancelled: z.boolean().nullish(),
  isOrganizer: z.boolean().nullish(),
  organizer: z.object({ emailAddress: emailAddressJson.nullish() }).nullish(),
  attendees: z.array(attendeeJson).nullish(),
  recurrence: recurrenceJson.nullish(),
});

// Graph's null fields dropped, so the result matches OutlookRecurrence exactly.
function toRecurrence(json: z.infer<typeof recurrenceJson>): OutlookRecurrence {
  const { pattern, range } = json;
  return {
    pattern: {
      type: pattern.type,
      interval: pattern.interval,
      ...(pattern.daysOfWeek ? { daysOfWeek: pattern.daysOfWeek } : {}),
      ...(pattern.dayOfMonth ? { dayOfMonth: pattern.dayOfMonth } : {}),
      ...(pattern.month ? { month: pattern.month } : {}),
      ...(pattern.index ? { index: pattern.index } : {}),
      ...(pattern.firstDayOfWeek ? { firstDayOfWeek: pattern.firstDayOfWeek } : {}),
    },
    range: {
      type: range.type,
      startDate: range.startDate,
      ...(range.endDate && range.endDate !== "0001-01-01" ? { endDate: range.endDate } : {}),
      ...(range.numberOfOccurrences ? { numberOfOccurrences: range.numberOfOccurrences } : {}),
      ...(range.recurrenceTimeZone ? { recurrenceTimeZone: range.recurrenceTimeZone } : {}),
    },
  };
}

function plainText(body: { contentType?: string | null; content?: string | null } | null | undefined): string {
  const content = body?.content ?? "";
  // Asked for as text; if Graph still sends HTML, keep the words, not the markup.
  if (body?.contentType?.toLowerCase() !== "html") return content;
  return content
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

// Throws (as a 502) for a time this runtime cannot place, rather than guessing its offset.
function toEventTime(time: OutlookDateTimeTimeZone, isAllDay: boolean, originalTimeZone?: string): EventTime {
  const instant = instantOfGraphTime(time.dateTime, time.timeZone);
  return isAllDay ? { date: allDayDate(instant, originalTimeZone) } : { dateTime: utcString(instant) };
}

export function toOutlookEvent(json: z.infer<typeof eventJson>): OutlookEvent {
  const isAllDay = json.isAllDay ?? false;
  const originalStartTimeZone = json.originalStartTimeZone ?? undefined;
  const organizer = json.organizer?.emailAddress;
  return {
    id: json.id,
    type: json.type,
    ...(json.seriesMasterId ? { seriesMasterId: json.seriesMasterId } : {}),
    subject: json.subject ?? "",
    body: plainText(json.body),
    location: json.location?.displayName ?? "",
    webLink: json.webLink ?? "",
    start: toEventTime(json.start, isAllDay, originalStartTimeZone),
    end: toEventTime(json.end, isAllDay, originalStartTimeZone),
    isAllDay,
    ...(originalStartTimeZone ? { originalStartTimeZone } : {}),
    isCancelled: json.isCancelled ?? false,
    isOrganizer: json.isOrganizer ?? false,
    organizer: organizer
      ? { address: organizer.address ?? "", ...(organizer.name ? { name: organizer.name } : {}) }
      : null,
    // An attendee without an address stays in the list (as ""), so facts treat it as unrecognized
    // rather than leaving it out. One without a type is a required attendee, Graph's default.
    attendees: (json.attendees ?? []).map((attendee) => ({
      address: attendee.emailAddress?.address ?? "",
      ...(attendee.emailAddress?.name ? { name: attendee.emailAddress.name } : {}),
      type: attendee.type ?? "required",
      ...(attendee.status?.response ? { response: attendee.status.response } : {}),
    })),
    recurrence: json.recurrence ? toRecurrence(json.recurrence) : null,
  };
}

function eventPath(eventId?: string): string {
  return eventId === undefined ? "/me/events" : `/me/events/${encodeURIComponent(eventId)}`;
}

export class OutlookCalendarRestClient implements OutlookCalendarClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OutlookCalendarRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? OUTLOOK_CALENDAR_GRAPH_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // One API call: JSON in, parsed JSON out (null for 204). Every failure becomes an
  // OutlookCalendarApiError.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      Prefer: PREFER,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      text = await response.text();
    } catch (error) {
      if (signal.aborted) {
        throw new OutlookCalendarApiError(504, `Microsoft Graph did not answer within ${this.timeoutMs} ms`, "timeout");
      }
      throw new OutlookCalendarApiError(502, `Could not reach Microsoft Graph: ${(error as Error).message}`, "network");
    }

    if (!response.ok) throw errorFromResponse(response, text);

    let json: unknown = null;
    if (response.status !== 204 && text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new OutlookCalendarApiError(
          502,
          `Microsoft Graph answered ${method} with a body that is not JSON`,
          "network",
        );
      }
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new OutlookCalendarApiError(502, `Microsoft Graph answered ${method} in an unexpected shape`, "network");
    }
    return parsed.data;
  }

  private toEvent(json: z.infer<typeof eventJson>): OutlookEvent {
    try {
      return toOutlookEvent(json);
    } catch (error) {
      throw new OutlookCalendarApiError(
        502,
        `Microsoft Graph returned an event time that cannot be read: ${(error as Error).message}`,
        "network",
      );
    }
  }

  async listCalendarView(params: { startDateTime: string; endDateTime: string; top: number; pageToken?: string }) {
    const query = new URLSearchParams({
      startDateTime: params.startDateTime,
      endDateTime: params.endDateTime,
      $top: String(params.top),
      $orderby: "start/dateTime",
      $select: SELECT,
    });
    if (params.pageToken !== undefined) {
      for (const [key, value] of parsePageToken(params.pageToken)) query.set(key, value);
    }
    const json = await this.request(
      "GET",
      `/me/calendarView?${query}`,
      z.object({ value: z.array(eventJson).optional(), "@odata.nextLink": z.string().optional() }),
    );
    const nextLink = json["@odata.nextLink"];
    const nextPageToken = nextLink ? this.pageTokenOf(nextLink) : undefined;
    return {
      events: (json.value ?? []).map((event) => this.toEvent(event)),
      ...(nextPageToken ? { nextPageToken } : {}),
    };
  }

  // Graph's nextLink is a full URL. Handing it to the agent and fetching whatever comes back would send
  // the user's token wherever the agent pointed, so the token keeps only the paging parameters and the
  // next request is built from baseUrl as always. A nextLink to anywhere else ends the listing.
  private pageTokenOf(nextLink: string): string | undefined {
    let url: URL;
    try {
      url = new URL(nextLink);
    } catch {
      return undefined;
    }
    const base = new URL(this.baseUrl);
    if (url.origin !== base.origin) return undefined;
    const kept = new URLSearchParams();
    for (const [key, value] of url.searchParams) if (PAGE_TOKEN_KEYS.has(key)) kept.set(key, value);
    if (!kept.has("$skip") && !kept.has("$skiptoken")) return undefined;
    return kept.toString();
  }

  async getEvent(params: { eventId: string }) {
    return this.toEvent(
      await this.request("GET", `${eventPath(params.eventId)}?${new URLSearchParams({ $select: SELECT })}`, eventJson),
    );
  }

  async createEvent(params: { event: OutlookEventInput }) {
    return this.toEvent(await this.request("POST", eventPath(), eventJson, params.event));
  }

  async updateEvent(params: { eventId: string; patch: OutlookEventInput }) {
    return this.toEvent(await this.request("PATCH", eventPath(params.eventId), eventJson, params.patch));
  }

  async deleteEvent(params: { eventId: string }) {
    await this.request("DELETE", eventPath(params.eventId), z.null());
  }
}

// A page token from listCalendarView: only paging parameters, each at most once, with a skip.
function parsePageToken(token: string): [string, string][] {
  const entries = [...new URLSearchParams(token)];
  const keys = entries.map(([key]) => key);
  const valid =
    token.length <= 4096 &&
    entries.length > 0 &&
    keys.every((key) => PAGE_TOKEN_KEYS.has(key)) &&
    new Set(keys).size === keys.length &&
    (keys.includes("$skip") || keys.includes("$skiptoken"));
  if (!valid) throw new OutlookCalendarApiError(400, "Invalid page token", "http", "InvalidPageToken");
  return entries;
}

function retryAfterOf(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (header === null) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

// Graph's error body is { error: { code, message, innerError } }. The message is kept short and the
// token never appears in it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): OutlookCalendarApiError {
  let message = "";
  let code: string | undefined;
  try {
    const json = JSON.parse(text) as { error?: { code?: unknown; message?: unknown } };
    if (typeof json.error?.message === "string") message = json.error.message;
    if (typeof json.error?.code === "string") code = json.error.code.slice(0, 100);
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "Microsoft Graph request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
  const retryAfter = retryAfterOf(response);
  if (response.status === 429) {
    return new OutlookCalendarApiError(429, `Microsoft Graph rate limit: ${message}`, "rate_limited", code, retryAfter);
  }
  return new OutlookCalendarApiError(response.status, message, "http", code, retryAfter);
}

// The REST client the gateway registers for the Outlook Calendar connector.
export function createOutlookCalendarClient(options: OutlookCalendarRestClientOptions): OutlookCalendarClient {
  return new OutlookCalendarRestClient(options);
}
