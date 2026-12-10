// The slice of the Google Calendar API v3 the actions use, as the CalendarClient interface, and a
// fetch-based implementation of it. The gateway builds a CalendarRestClient from the user's Google
// access token; FakeCalendarClient (fake.ts) stands in for it in tests and the demo.
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH } from "../http.js";

// OAuth scopes, listed per action the way Gmail lists its own. Both are narrower than the full
// `calendar` scope: neither can change calendar settings, sharing or the calendar list.
export const CALENDAR_SCOPES = {
  // View events on all calendars.
  eventsReadonly: "https://www.googleapis.com/auth/calendar.events.readonly",
  // View and edit events on all calendars.
  events: "https://www.googleapis.com/auth/calendar.events",
} as const;

// The calendar every action uses: the signed-in user's own.
export const PRIMARY_CALENDAR = "primary";

// Either a timed instant (RFC 3339 with an offset) or an all-day date ("2026-12-02"), as the API has it.
export interface CalendarEventTime {
  dateTime?: string;
  date?: string;
  // IANA name. Google needs one for a recurring timed event.
  timeZone?: string;
}

export type CalendarResponseStatus = "needsAction" | "declined" | "tentative" | "accepted";

export interface CalendarAttendee {
  email: string;
  displayName?: string;
  responseStatus?: CalendarResponseStatus;
  organizer?: boolean;
  // This attendee is the signed-in user.
  self?: boolean;
  // A room or other resource calendar, as Google marks it.
  resource?: boolean;
  optional?: boolean;
}

export interface CalendarEvent {
  id: string;
  // "confirmed", "tentative" or "cancelled".
  status: string;
  summary: string;
  description: string;
  location: string;
  htmlLink: string;
  start: CalendarEventTime;
  end: CalendarEventTime;
  attendees: CalendarAttendee[];
  organizer: { email: string; displayName?: string; self: boolean } | null;
  // RRULE/EXDATE/RDATE lines. Set on a recurring series' main event, empty on its occurrences.
  recurrence: string[];
  // Set on one occurrence of a recurring series: the series' event id.
  recurringEventId?: string;
}

// What insert and patch send. On patch, an omitted field is left unchanged and `attendees` replaces
// the whole list.
export interface CalendarEventInput {
  summary?: string;
  description?: string;
  location?: string;
  start?: CalendarEventTime;
  end?: CalendarEventTime;
  attendees?: CalendarAttendee[];
  recurrence?: string[];
}

// Who Google emails about a change: every guest, only guests outside the organizer's domain, or nobody.
export type CalendarSendUpdates = "all" | "externalOnly" | "none";

export interface CalendarClient {
  // events.list with singleEvents=true and orderBy=startTime: recurring series come back as their
  // occurrences, earliest first. `timeMin`/`timeMax` are RFC 3339 instants; `q` is free text.
  listEvents(params: {
    calendarId: string;
    timeMin?: string;
    timeMax?: string;
    q?: string;
    maxResults: number;
    pageToken?: string;
  }): Promise<{ events: CalendarEvent[]; nextPageToken?: string }>;
  // 404 for an unknown event id.
  getEvent(params: { calendarId: string; eventId: string }): Promise<CalendarEvent>;
  insertEvent(params: {
    calendarId: string;
    event: CalendarEventInput;
    sendUpdates: CalendarSendUpdates;
  }): Promise<CalendarEvent>;
  patchEvent(params: {
    calendarId: string;
    eventId: string;
    patch: CalendarEventInput;
    sendUpdates: CalendarSendUpdates;
  }): Promise<CalendarEvent>;
  // 404 for an unknown event, 410 for one already deleted.
  deleteEvent(params: { calendarId: string; eventId: string; sendUpdates: CalendarSendUpdates }): Promise<void>;
}

export type CalendarApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is Google's HTTP status (404 for an unknown event, 410 for a deleted
// one, 400 for an invalid event), 429 for a rate limit (Google sends 403 or 429), 504 for a timeout
// and 502 when Google could not be reached or answered with something that is not the API.
export class CalendarApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: CalendarApiErrorKind = "http",
  ) {
    super(message);
    this.name = "CalendarApiError";
  }
}

// ---- REST implementation ----------------------------------------------------------------------

export const CALENDAR_API_BASE_URL = "https://www.googleapis.com/calendar/v3";
// Google's reasons for a 403 that is really a rate limit.
const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]);

export interface CalendarRestClientOptions {
  // Returns the user's Google access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://www.googleapis.com/calendar/v3. A local test server in tests.
  baseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const timeJson = z.object({
  dateTime: z.string().optional(),
  date: z.string().optional(),
  timeZone: z.string().optional(),
});

const attendeeJson = z.object({
  email: z.string().optional(),
  displayName: z.string().optional(),
  responseStatus: z.enum(["needsAction", "declined", "tentative", "accepted"]).optional(),
  organizer: z.boolean().optional(),
  self: z.boolean().optional(),
  resource: z.boolean().optional(),
  optional: z.boolean().optional(),
});

const eventJson = z.object({
  id: z.string(),
  status: z.string().optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  htmlLink: z.string().optional(),
  start: timeJson.optional(),
  end: timeJson.optional(),
  attendees: z.array(attendeeJson).optional(),
  organizer: z
    .object({ email: z.string().optional(), displayName: z.string().optional(), self: z.boolean().optional() })
    .optional(),
  recurrence: z.array(z.string()).optional(),
  recurringEventId: z.string().optional(),
});

function toEvent(json: z.infer<typeof eventJson>): CalendarEvent {
  return {
    id: json.id,
    status: json.status ?? "confirmed",
    summary: json.summary ?? "",
    description: json.description ?? "",
    location: json.location ?? "",
    htmlLink: json.htmlLink ?? "",
    start: json.start ?? {},
    end: json.end ?? {},
    // An attendee without an email stays in the list (as ""), so facts treat it as unrecognized rather
    // than leaving it out.
    attendees: (json.attendees ?? []).map(({ email, ...rest }) => ({ email: email ?? "", ...rest })),
    organizer: json.organizer
      ? {
          email: json.organizer.email ?? "",
          ...(json.organizer.displayName ? { displayName: json.organizer.displayName } : {}),
          self: json.organizer.self ?? false,
        }
      : null,
    recurrence: json.recurrence ?? [],
    ...(json.recurringEventId ? { recurringEventId: json.recurringEventId } : {}),
  };
}

function eventsPath(calendarId: string, eventId?: string): string {
  const base = `/calendars/${encodeURIComponent(calendarId)}/events`;
  return eventId === undefined ? base : `${base}/${encodeURIComponent(eventId)}`;
}

export class CalendarRestClient implements CalendarClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: CalendarRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? CALENDAR_API_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // One API call: JSON in, parsed JSON out (null for 204). Every failure becomes a CalendarApiError.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}` };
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
        throw new CalendarApiError(504, `Google Calendar did not answer within ${this.timeoutMs} ms`, "timeout");
      }
      throw new CalendarApiError(502, `Could not reach Google Calendar: ${(error as Error).message}`, "network");
    }

    if (!response.ok) throw errorFromResponse(response, text);

    let json: unknown = null;
    if (response.status !== 204 && text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new CalendarApiError(502, `Google Calendar answered ${method} with a body that is not JSON`, "network");
      }
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new CalendarApiError(502, `Google Calendar answered ${method} in an unexpected shape`, "network");
    }
    return parsed.data;
  }

  async listEvents(params: {
    calendarId: string;
    timeMin?: string;
    timeMax?: string;
    q?: string;
    maxResults: number;
    pageToken?: string;
  }) {
    const query = new URLSearchParams({
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: String(params.maxResults),
    });
    if (params.timeMin) query.set("timeMin", params.timeMin);
    if (params.timeMax) query.set("timeMax", params.timeMax);
    if (params.q) query.set("q", params.q);
    if (params.pageToken) query.set("pageToken", params.pageToken);
    const json = await this.request(
      "GET",
      `${eventsPath(params.calendarId)}?${query}`,
      z.object({ items: z.array(eventJson).optional(), nextPageToken: z.string().optional() }),
    );
    return {
      events: (json.items ?? []).map(toEvent),
      ...(json.nextPageToken ? { nextPageToken: json.nextPageToken } : {}),
    };
  }

  async getEvent(params: { calendarId: string; eventId: string }) {
    return toEvent(await this.request("GET", eventsPath(params.calendarId, params.eventId), eventJson));
  }

  async insertEvent(params: { calendarId: string; event: CalendarEventInput; sendUpdates: CalendarSendUpdates }) {
    const query = new URLSearchParams({ sendUpdates: params.sendUpdates });
    return toEvent(await this.request("POST", `${eventsPath(params.calendarId)}?${query}`, eventJson, params.event));
  }

  async patchEvent(params: {
    calendarId: string;
    eventId: string;
    patch: CalendarEventInput;
    sendUpdates: CalendarSendUpdates;
  }) {
    const query = new URLSearchParams({ sendUpdates: params.sendUpdates });
    return toEvent(
      await this.request("PATCH", `${eventsPath(params.calendarId, params.eventId)}?${query}`, eventJson, params.patch),
    );
  }

  async deleteEvent(params: { calendarId: string; eventId: string; sendUpdates: CalendarSendUpdates }) {
    const query = new URLSearchParams({ sendUpdates: params.sendUpdates });
    await this.request("DELETE", `${eventsPath(params.calendarId, params.eventId)}?${query}`, z.null());
  }
}

// Google's error body is { error: { code, message, errors: [{ reason }], status } }. The message is
// kept short and the token never appears in it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): CalendarApiError {
  let message = "";
  let reasons: string[] = [];
  try {
    const json = JSON.parse(text) as { error?: { message?: unknown; errors?: { reason?: unknown }[] } };
    if (typeof json.error?.message === "string") message = json.error.message;
    if (Array.isArray(json.error?.errors)) {
      reasons = json.error.errors.map((e) => e?.reason).filter((r): r is string => typeof r === "string");
    }
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "Google Calendar request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
  const rateLimited =
    response.status === 429 || (response.status === 403 && reasons.some((r) => RATE_LIMIT_REASONS.has(r)));
  if (rateLimited) return new CalendarApiError(429, `Google Calendar rate limit: ${message}`, "rate_limited");
  return new CalendarApiError(response.status, message);
}

// The REST client the gateway registers for the calendar connector.
export function createCalendarClient(options: CalendarRestClientOptions): CalendarClient {
  return new CalendarRestClient(options);
}
