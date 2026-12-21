// OutlookCalendarRestClient against a local stand-in for Microsoft Graph: headers, paths, bodies,
// response mapping, paging, error mapping and the timeout. Nothing here reaches the real Graph.
import type { Server, ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { apiErrorKind, runAction } from "../types.js";
import { json, startUpstream, stopUpstream, type RecordedRequest, type UpstreamHandler } from "../testServer.js";
import { createEvent, deleteEvent, getEvent, listEvents, updateEvent } from "./actions.js";
import { OutlookCalendarApiError, OutlookCalendarRestClient, createOutlookCalendarClient } from "./client.js";

let server: Server;
let baseUrl: string;
let requests: RecordedRequest[];
let handler: UpstreamHandler;

function graphError(res: ServerResponse, status: number, code: string, message: string, headers = {}) {
  json(
    res,
    status,
    { error: { code, message, innerError: { "request-id": "r1", date: "2026-12-01T08:00:00" } } },
    headers,
  );
}

// A Graph event as v1.0 returns it with Prefer: outlook.timezone="UTC".
const EVENT = {
  "@odata.etag": 'W/"abc"',
  id: "AAMkAGI2board=",
  type: "singleInstance",
  seriesMasterId: null,
  subject: "Board meeting",
  body: { contentType: "text", content: "Q4 results" },
  location: { displayName: "Boardroom", locationType: "default" },
  webLink: "https://outlook.office365.com/owa/?itemid=AAMkAGI2board%3D",
  start: { dateTime: "2026-12-03T14:00:00.0000000", timeZone: "UTC" },
  end: { dateTime: "2026-12-03T16:00:00.0000000", timeZone: "UTC" },
  isAllDay: false,
  originalStartTimeZone: "Eastern Standard Time",
  isCancelled: false,
  isOrganizer: true,
  organizer: { emailAddress: { name: "Priya Raman", address: "priya@acme.com" } },
  attendees: [
    {
      type: "required",
      status: { response: "tentativelyAccepted", time: "2026-11-30T10:00:00Z" },
      emailAddress: { name: "Sam", address: "sam@acme.com" },
    },
    { type: "resource", status: { response: "accepted" }, emailAddress: { name: "Room", address: "room@acme.com" } },
  ],
  recurrence: null,
};

beforeEach(async () => {
  requests = [];
  handler = (_req, res) =>
    graphError(res, 404, "ErrorItemNotFound", "The specified object was not found in the store.");
  ({ server, origin: baseUrl } = await startUpstream((req, res) => {
    requests.push(req);
    handler(req, res);
  }));
});

afterEach(() => stopUpstream(server));

function client(options: { timeoutMs?: number; token?: () => string } = {}) {
  return new OutlookCalendarRestClient({
    baseUrl: `${baseUrl}/v1.0/`,
    getAccessToken: options.token ?? (() => "eyJ0eXAi.test_token"),
    timeoutMs: options.timeoutMs ?? 2_000,
  });
}

describe("requests", () => {
  it("sends the bearer token, fetched per request, asks for UTC and text, and maps the event", async () => {
    handler = (_req, res) => json(res, 200, EVENT);
    let n = 0;
    const graph = client({ token: () => `token_${++n}` });

    await expect(graph.getEvent({ eventId: EVENT.id })).resolves.toEqual({
      id: EVENT.id,
      type: "singleInstance",
      subject: "Board meeting",
      body: "Q4 results",
      location: "Boardroom",
      webLink: EVENT.webLink,
      start: { dateTime: "2026-12-03T14:00:00Z" },
      end: { dateTime: "2026-12-03T16:00:00Z" },
      isAllDay: false,
      originalStartTimeZone: "Eastern Standard Time",
      isCancelled: false,
      isOrganizer: true,
      organizer: { address: "priya@acme.com", name: "Priya Raman" },
      attendees: [
        { address: "sam@acme.com", name: "Sam", type: "required", response: "tentativelyAccepted" },
        { address: "room@acme.com", name: "Room", type: "resource", response: "accepted" },
      ],
      recurrence: null,
    });
    await graph.getEvent({ eventId: EVENT.id });

    const url = new URL(requests[0].url, baseUrl);
    expect(requests[0].method).toBe("GET");
    expect(url.pathname).toBe("/v1.0/me/events/AAMkAGI2board%3D");
    expect(url.searchParams.get("$select")).toContain("attendees");
    expect(requests[0].headers).toMatchObject({
      authorization: "Bearer token_1",
      accept: "application/json",
      prefer: 'IdType="ImmutableId", outlook.timezone="UTC", outlook.body-content-type="text"',
    });
    expect(requests[1].headers.authorization).toBe("Bearer token_2");
  });

  it("maps occurrences, series masters, all-day events and missing fields", async () => {
    const master = {
      id: "series1",
      type: "seriesMaster",
      start: { dateTime: "2026-12-02T10:00:00.0000000", timeZone: "UTC" },
      end: { dateTime: "2026-12-02T10:30:00.0000000", timeZone: "UTC" },
      recurrence: {
        pattern: {
          type: "weekly",
          interval: 1,
          month: 0,
          dayOfMonth: 0,
          daysOfWeek: ["wednesday"],
          firstDayOfWeek: "sunday",
          index: "first",
        },
        range: {
          type: "noEnd",
          startDate: "2026-12-02",
          endDate: "0001-01-01",
          recurrenceTimeZone: "UTC",
          numberOfOccurrences: 0,
        },
      },
      attendees: [{ emailAddress: { address: null } }],
    };
    // All-day in Berlin: local midnight is 23:00 UTC the day before.
    const allDayBerlin = {
      id: "allday1",
      type: "singleInstance",
      isAllDay: true,
      originalStartTimeZone: "Europe/Berlin",
      start: { dateTime: "2026-12-06T23:00:00.0000000", timeZone: "UTC" },
      end: { dateTime: "2026-12-07T23:00:00.0000000", timeZone: "UTC" },
    };
    // The same with a Windows zone name the runtime cannot place: the date still comes out right.
    const allDayWindows = { ...allDayBerlin, id: "allday2", originalStartTimeZone: "W. Europe Standard Time" };
    const occurrence = { ...master, id: "occ1", type: "occurrence", seriesMasterId: "series1", recurrence: null };
    handler = (_req, res) => json(res, 200, { value: [master, occurrence, allDayBerlin, allDayWindows] });

    const { events, nextPageToken } = await client().listCalendarView({
      startDateTime: "2026-12-01T00:00:00Z",
      endDateTime: "2026-12-08T00:00:00Z",
      top: 10,
    });
    expect(nextPageToken).toBeUndefined();
    expect(events[0]).toMatchObject({
      type: "seriesMaster",
      subject: "",
      organizer: null,
      attendees: [{ address: "", type: "required" }],
      recurrence: {
        pattern: { type: "weekly", interval: 1, daysOfWeek: ["wednesday"], firstDayOfWeek: "sunday", index: "first" },
        range: { type: "noEnd", startDate: "2026-12-02", recurrenceTimeZone: "UTC" },
      },
    });
    expect(events[0].recurrence?.range).not.toHaveProperty("endDate");
    expect(events[0].recurrence?.pattern).not.toHaveProperty("dayOfMonth");
    expect(events[1]).toMatchObject({ type: "occurrence", seriesMasterId: "series1", recurrence: null });
    expect(events[2]).toMatchObject({ isAllDay: true, start: { date: "2026-12-07" }, end: { date: "2026-12-08" } });
    expect(events[3]).toMatchObject({ start: { date: "2026-12-07" }, end: { date: "2026-12-08" } });
  });

  it("converts a non-UTC zone it knows, and refuses one it does not rather than guess", async () => {
    handler = (_req, res) =>
      json(res, 200, { ...EVENT, start: { dateTime: "2026-12-03T09:00:00", timeZone: "America/New_York" } });
    expect((await client().getEvent({ eventId: "e" })).start).toEqual({ dateTime: "2026-12-03T14:00:00Z" });

    handler = (_req, res) =>
      json(res, 200, { ...EVENT, start: { dateTime: "2026-12-03T09:00:00", timeZone: "Pacific Standard Time" } });
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  // Review finding: a missing type must not read as a one-off event (is_recurring false,
  // affects_all_occurrences false) when it could be a series master. It is refused instead.
  it("refuses an event without a type rather than read it as a one-off", async () => {
    const { type: _type, ...untyped } = EVENT;
    handler = (_req, res) => json(res, 200, untyped);
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({ status: 502, kind: "network" });
    handler = (_req, res) => json(res, 200, { ...EVENT, type: null });
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it("strips markup when Graph sends an HTML body anyway", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        ...EVENT,
        body: { contentType: "html", content: "<html><style>p{}</style><p>Hello&nbsp;<b>there</b></p></html>" },
      });
    expect((await client().getEvent({ eventId: "e" })).body).toBe("Hello there");
  });

  it("lists the calendar view with the window, page size, order and fields in the query", async () => {
    handler = (_req, res) => json(res, 200, { value: [EVENT] });
    await client().listCalendarView({
      startDateTime: "2026-12-01T00:00:00.000Z",
      endDateTime: "2026-12-08T00:00:00.000Z",
      top: 25,
    });
    const url = new URL(requests[0].url, baseUrl);
    expect(url.pathname).toBe("/v1.0/me/calendarView");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      startDateTime: "2026-12-01T00:00:00.000Z",
      endDateTime: "2026-12-08T00:00:00.000Z",
      $top: "25",
      $orderby: "start/dateTime",
    });
  });

  it("turns nextLink into a token of paging parameters only, and builds the next request itself", async () => {
    handler = (req, res) => {
      if (req.url.includes("skip")) return json(res, 200, { value: [] });
      json(res, 200, {
        value: [EVENT],
        "@odata.nextLink": `${baseUrl}/v1.0/me/calendarView?startDateTime=2026-12-01T00%3A00%3A00Z&endDateTime=2026-12-08T00%3A00%3A00Z&%24top=1&%24skip=1&%24select=id&extra=1`,
      });
    };
    const graph = client();
    const first = await graph.listCalendarView({ startDateTime: "a", endDateTime: "b", top: 1 });
    expect(first.nextPageToken).toBe(
      "startDateTime=2026-12-01T00%3A00%3A00Z&endDateTime=2026-12-08T00%3A00%3A00Z&%24top=1&%24skip=1",
    );

    await graph.listCalendarView({ startDateTime: "x", endDateTime: "y", top: 5, pageToken: first.nextPageToken });
    const url = new URL(requests[1].url, baseUrl);
    expect(url.origin).toBe(baseUrl);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      startDateTime: "2026-12-01T00:00:00Z",
      endDateTime: "2026-12-08T00:00:00Z",
      $top: "1",
      $skip: "1",
    });
    expect(url.searchParams.has("extra")).toBe(false);
  });

  it("never follows a nextLink to another host, and refuses a forged page token before any request", async () => {
    handler = (_req, res) =>
      json(res, 200, { value: [], "@odata.nextLink": "https://evil.example/v1.0/me/calendarView?$skip=10" });
    expect(
      (await client().listCalendarView({ startDateTime: "a", endDateTime: "b", top: 1 })).nextPageToken,
    ).toBeUndefined();

    const graph = client();
    for (const pageToken of ["$filter=x&$skip=1", "startDateTime=a", "$skip=1&$skip=2", ""]) {
      await expect(
        graph.listCalendarView({ startDateTime: "a", endDateTime: "b", top: 1, pageToken }),
      ).rejects.toMatchObject({ status: 400, code: "InvalidPageToken" });
    }
    expect(requests).toHaveLength(1);
  });

  it("creates, updates and deletes with Graph's JSON", async () => {
    handler = (req, res) => {
      if (req.method === "DELETE") {
        res.writeHead(204);
        return res.end();
      }
      json(res, req.method === "POST" ? 201 : 200, EVENT);
    };
    const graph = createOutlookCalendarClient({ baseUrl: `${baseUrl}/v1.0`, getAccessToken: async () => "t" });
    const input = {
      subject: "Board meeting",
      start: { dateTime: "2026-12-03T14:00:00", timeZone: "UTC" },
      end: { dateTime: "2026-12-03T16:00:00", timeZone: "UTC" },
      attendees: [{ emailAddress: { address: "sam@acme.com" }, type: "required" as const }],
    };
    await graph.createEvent({ event: input });
    await graph.updateEvent({ eventId: "e/1", patch: { subject: "x" } });
    await expect(graph.deleteEvent({ eventId: "e1" })).resolves.toBeUndefined();

    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["POST", "/v1.0/me/events"],
      ["PATCH", "/v1.0/me/events/e%2F1"],
      ["DELETE", "/v1.0/me/events/e1"],
    ]);
    expect(JSON.parse(requests[0].body)).toEqual(input);
    expect(requests[0].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(requests[1].body)).toEqual({ subject: "x" });
    expect(requests[2].body).toBe("");
  });

  it("runs update_event end to end: lookup, re-read, then a PATCH with the merged attendee list", async () => {
    handler = (req, res) => (req.method === "GET" ? json(res, 200, EVENT) : json(res, 200, EVENT));
    const { facts } = await runAction(
      updateEvent,
      { client: client(), tenantVerifiedDomains: ["acme.com"] },
      {
        eventId: EVENT.id,
        attendees: ["Priya <priya@acme.com>", "sam@acme.com", "mallory@evil.example"],
      },
    );
    expect(facts).toMatchObject({ adds_external_attendees: true, attendee_count: 3 });
    expect(requests.map((r) => r.method)).toEqual(["GET", "GET", "PATCH"]);
    // The organizer is not sent as an attendee, Sam keeps his entry, and the room stays booked.
    expect(JSON.parse(requests[2].body)).toEqual({
      attendees: [
        { emailAddress: { address: "sam@acme.com", name: "Sam" }, type: "required" },
        { emailAddress: { address: "mallory@evil.example" }, type: "required" },
        { emailAddress: { address: "room@acme.com", name: "Room" }, type: "resource" },
      ],
    });
  });
});

describe("actions over REST", () => {
  const ctx = () => ({ client: client(), tenantVerifiedDomains: ["acme.com"] });

  it("encodes + and = in an event id, in the lookup and in the delete", async () => {
    handler = (req, res) => (req.method === "DELETE" ? res.writeHead(204).end() : json(res, 200, EVENT));
    await runAction(deleteEvent, ctx(), { eventId: "AAMk+b==" });
    expect(requests.map((r) => `${r.method} ${new URL(r.url, baseUrl).pathname}`)).toEqual([
      "GET /v1.0/me/events/AAMk%2Bb%3D%3D",
      "DELETE /v1.0/me/events/AAMk%2Bb%3D%3D",
    ]);
  });

  it("cuts descriptions at 2,000 characters in a list and 20,000 in a read, and says so", async () => {
    handler = (req, res) => {
      const event = { ...EVENT, body: { contentType: "text", content: "é".repeat(25_000) } };
      json(res, 200, req.url.includes("calendarView") ? { value: [event] } : event);
    };
    const listed = (await runAction(listEvents, ctx(), {})).result as {
      events: { description: string; descriptionTruncated: boolean }[];
    };
    expect(listed.events[0].description).toHaveLength(2_000);
    expect(listed.events[0].descriptionTruncated).toBe(true);
    const read = (await runAction(getEvent, ctx(), { eventId: EVENT.id })).result as { description: string };
    expect(read.description).toHaveLength(20_000);
  });

  it("create_event sends the wall clock in the event's zone, and repeats on the local weekday", async () => {
    handler = (_req, res) => json(res, 201, { ...EVENT, type: "seriesMaster" });
    await runAction(createEvent, ctx(), {
      title: "Late sync",
      // Monday 23:30 in New York, already Tuesday in UTC.
      start: "2026-12-07T23:30:00-05:00",
      end: "2026-12-08T00:15:00-05:00",
      timeZone: "America/New_York",
      recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"],
    });
    expect(JSON.parse(requests[0].body)).toMatchObject({
      start: { dateTime: "2026-12-07T23:30:00", timeZone: "America/New_York" },
      end: { dateTime: "2026-12-08T00:15:00", timeZone: "America/New_York" },
      isAllDay: false,
      attendees: [],
      recurrence: {
        pattern: { type: "weekly", daysOfWeek: ["monday"] },
        range: { type: "numbered", startDate: "2026-12-07", numberOfOccurrences: 4 },
      },
    });
  });

  it("an empty page, or a nextLink with no page position, ends the listing", async () => {
    handler = (_req, res) => json(res, 200, {});
    expect(await client().listCalendarView({ startDateTime: "a", endDateTime: "b", top: 1 })).toEqual({ events: [] });
    handler = (_req, res) =>
      json(res, 200, { value: [], "@odata.nextLink": `${baseUrl}/v1.0/me/calendarView?startDateTime=a&$top=1` });
    expect(
      (await client().listCalendarView({ startDateTime: "a", endDateTime: "b", top: 1 })).nextPageToken,
    ).toBeUndefined();
  });
});

describe("errors", () => {
  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error("expected a failure");
      },
      (e: unknown) => e as OutlookCalendarApiError,
    );

  it("keeps 401 as 401 for the gateway's token refresh, and a 403 as a plain refusal", async () => {
    const kind = apiErrorKind(OutlookCalendarApiError);
    handler = (_req, res) => graphError(res, 401, "InvalidAuthenticationToken", "Access token has expired.");
    const expired = await failure(client().deleteEvent({ eventId: "e" }));
    expect(expired).toMatchObject({ status: 401, code: "InvalidAuthenticationToken" });
    expect(kind(expired)).toBe("unauthorized");
    handler = (_req, res) => graphError(res, 403, "ErrorAccessDenied", "Access is denied.");
    const denied = await failure(client().deleteEvent({ eventId: "e" }));
    expect(denied).toMatchObject({ status: 403, kind: "http", code: "ErrorAccessDenied" });
    expect(kind(denied)).toBe("http");
  });

  it("409 and a 504 from Graph are http errors that keep their status", async () => {
    handler = (_req, res) => graphError(res, 409, "ErrorIrresolvableConflict", "Conflict.");
    await expect(client().updateEvent({ eventId: "e", patch: {} })).rejects.toMatchObject({
      status: 409,
      kind: "http",
      code: "ErrorIrresolvableConflict",
    });
    handler = (_req, res) => graphError(res, 504, "GatewayTimeout", "Backend timed out.");
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({ status: 504, kind: "http" });
  });

  it("an envelope without error.message uses the status text; long messages and codes are capped", async () => {
    handler = (_req, res) => json(res, 403, { error: { code: "ErrorAccessDenied" } });
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({
      status: 403,
      code: "ErrorAccessDenied",
      message: "Forbidden",
    });
    handler = (_req, res) => graphError(res, 400, "C".repeat(500), "x".repeat(5_000));
    const long = await failure(client().getEvent({ eventId: "e" }));
    expect(long.message).toHaveLength(300);
    expect(long.code).toHaveLength(100);
  });

  it("reads Retry-After as an HTTP date too, and ignores one it cannot read", async () => {
    const at = new Date(Date.now() + 30_000).toUTCString();
    handler = (_req, res) => graphError(res, 429, "TooManyRequests", "slow", { "Retry-After": at });
    const dated = await failure(client().getEvent({ eventId: "e" }));
    expect(dated.retryAfterSeconds).toBeGreaterThanOrEqual(28);
    expect(dated.retryAfterSeconds).toBeLessThanOrEqual(31);
    handler = (_req, res) => graphError(res, 429, "TooManyRequests", "slow", { "Retry-After": "soon" });
    expect((await failure(client().getEvent({ eventId: "e" }))).retryAfterSeconds).toBeUndefined();
  });

  it("maps Graph's error envelope, keeping its code", async () => {
    const error = await client()
      .getEvent({ eventId: "missing" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OutlookCalendarApiError);
    expect(error).toMatchObject({
      status: 404,
      kind: "http",
      code: "ErrorItemNotFound",
      message: "The specified object was not found in the store.",
    });
  });

  it("a 429 is a rate limit, with Graph's Retry-After", async () => {
    handler = (_req, res) => graphError(res, 429, "ApplicationThrottled", "Too many requests", { "Retry-After": "7" });
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({
      status: 429,
      kind: "rate_limited",
      code: "ApplicationThrottled",
      retryAfterSeconds: 7,
      message: "Microsoft Graph rate limit: Too many requests",
    });
  });

  it("keeps Retry-After on a 503 too, without calling it a rate limit", async () => {
    handler = (_req, res) => graphError(res, 503, "serviceNotAvailable", "Try later", { "Retry-After": "3" });
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({
      status: 503,
      kind: "http",
      retryAfterSeconds: 3,
    });
  });

  it("an error body that is not JSON falls back to the status text, and never carries the token", async () => {
    handler = (_req, res) => {
      res.writeHead(401, "Unauthorized", { "Content-Type": "text/html" });
      res.end("<html>nope</html>");
    };
    const error = (await client({ token: () => "secret-token" })
      .getEvent({ eventId: "e" })
      .catch((e: unknown) => e)) as OutlookCalendarApiError;
    expect(error).toMatchObject({ status: 401, message: "Unauthorized" });
    expect(error.message).not.toContain("secret-token");
  });

  it("a success that is not JSON, or not an event, is a 502", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>captive portal</html>");
    };
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({ status: 502, kind: "network" });
    handler = (_req, res) => json(res, 200, { id: "e" });
    await expect(client().getEvent({ eventId: "e" })).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it("times out", async () => {
    handler = () => {
      // Never answers.
    };
    await expect(client({ timeoutMs: 100 }).getEvent({ eventId: "e" })).rejects.toMatchObject({
      status: 504,
      kind: "timeout",
    });
  });

  it("an unreachable Graph is a 502", async () => {
    const graph = new OutlookCalendarRestClient({
      baseUrl: "http://127.0.0.1:1",
      getAccessToken: () => "t",
      timeoutMs: 2_000,
    });
    await expect(graph.getEvent({ eventId: "e" })).rejects.toMatchObject({ status: 502, kind: "network" });
  });
});
