// CalendarRestClient against a local stand-in for the Google Calendar API: headers, paths, bodies,
// response mapping, error mapping and the timeout. Nothing here reaches the real Google.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAction } from "../types.js";
import { updateEvent } from "./actions.js";
import { CalendarApiError, CalendarRestClient, createCalendarClient } from "./client.js";

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

type Handler = (req: Recorded, res: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let requests: Recorded[];
let handler: Handler;

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function googleError(res: ServerResponse, status: number, message: string, reason = "backendError") {
  json(res, status, { error: { code: status, message, errors: [{ reason, message }], status: "X" } });
}

const EVENT = {
  kind: "calendar#event",
  id: "board1",
  status: "confirmed",
  htmlLink: "https://www.google.com/calendar/event?eid=Ym9hcmQx",
  summary: "Board meeting",
  start: { dateTime: "2026-12-03T14:00:00Z", timeZone: "UTC" },
  end: { dateTime: "2026-12-03T16:00:00Z", timeZone: "UTC" },
  organizer: { email: "priya@acme.com", self: true },
  attendees: [
    { email: "priya@acme.com", organizer: true, self: true, responseStatus: "accepted" },
    { email: "sam@acme.com", displayName: "Sam", responseStatus: "tentative" },
    { email: "room@resource.calendar.google.com", resource: true, responseStatus: "accepted" },
  ],
};

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => googleError(res, 404, "Not Found", "notFound");
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const recorded = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      requests.push(recorded);
      handler(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function client(options: { timeoutMs?: number; token?: () => string } = {}) {
  return new CalendarRestClient({
    baseUrl: `${baseUrl}/calendar/v3/`,
    getAccessToken: options.token ?? (() => "ya29.test_token"),
    timeoutMs: options.timeoutMs ?? 2_000,
  });
}

describe("requests", () => {
  it("sends the bearer token, fetched per request, and maps the event", async () => {
    handler = (_req, res) => json(res, 200, EVENT);
    let n = 0;
    const calendar = client({ token: () => `ya29.token_${++n}` });

    await expect(calendar.getEvent({ calendarId: "primary", eventId: "board1" })).resolves.toEqual({
      id: "board1",
      status: "confirmed",
      summary: "Board meeting",
      description: "",
      location: "",
      htmlLink: EVENT.htmlLink,
      start: EVENT.start,
      end: EVENT.end,
      attendees: EVENT.attendees,
      organizer: { email: "priya@acme.com", self: true },
      recurrence: [],
    });
    await calendar.getEvent({ calendarId: "primary", eventId: "board1" });

    expect(requests[0]).toMatchObject({ method: "GET", url: "/calendar/v3/calendars/primary/events/board1" });
    expect(requests[0].headers).toMatchObject({ authorization: "Bearer ya29.token_1", accept: "application/json" });
    expect(requests[1].headers.authorization).toBe("Bearer ya29.token_2");
  });

  it("lists single events in start order, with the range, search and page token in the query", async () => {
    handler = (_req, res) => json(res, 200, { items: [EVENT, { ...EVENT, id: "b2" }], nextPageToken: "p2" });
    const page = await client().listEvents({
      calendarId: "dan@acme.com",
      timeMin: "2026-12-01T00:00:00Z",
      timeMax: "2026-12-08T00:00:00Z",
      q: "board & budget",
      maxResults: 2,
      pageToken: "p1",
    });
    const url = new URL(requests[0].url, baseUrl);
    expect(url.pathname).toBe("/calendar/v3/calendars/dan%40acme.com/events");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "2",
      timeMin: "2026-12-01T00:00:00Z",
      timeMax: "2026-12-08T00:00:00Z",
      q: "board & budget",
      pageToken: "p1",
    });
    expect(page.events.map((e) => e.id)).toEqual(["board1", "b2"]);
    expect(page.nextPageToken).toBe("p2");

    handler = (_req, res) => json(res, 200, {});
    await expect(client().listEvents({ calendarId: "primary", maxResults: 5 })).resolves.toEqual({ events: [] });
  });

  it("inserts and patches with a JSON body and sendUpdates, and deletes with 204", async () => {
    handler = (req, res) => {
      if (req.method === "DELETE") return void res.writeHead(204).end();
      json(res, 200, { ...EVENT, id: "new1", recurrence: ["RRULE:FREQ=WEEKLY"] });
    };
    const calendar = client();
    const inserted = await calendar.insertEvent({
      calendarId: "primary",
      event: {
        summary: "S",
        start: { dateTime: "2026-12-03T14:00:00Z" },
        end: { dateTime: "2026-12-03T15:00:00Z" },
        attendees: [{ email: "a@acme.com" }],
      },
      sendUpdates: "all",
    });
    expect(inserted).toMatchObject({ id: "new1", recurrence: ["RRULE:FREQ=WEEKLY"] });
    await calendar.patchEvent({
      calendarId: "primary",
      eventId: "new1",
      patch: { summary: "T" },
      sendUpdates: "externalOnly",
    });
    await expect(
      calendar.deleteEvent({ calendarId: "primary", eventId: "new1_20261203T140000Z", sendUpdates: "none" }),
    ).resolves.toBeUndefined();

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "POST /calendar/v3/calendars/primary/events?sendUpdates=all",
      "PATCH /calendar/v3/calendars/primary/events/new1?sendUpdates=externalOnly",
      "DELETE /calendar/v3/calendars/primary/events/new1_20261203T140000Z?sendUpdates=none",
    ]);
    expect(requests[0].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(requests[0].body)).toMatchObject({ summary: "S", attendees: [{ email: "a@acme.com" }] });
    expect(JSON.parse(requests[1].body)).toEqual({ summary: "T" });
    expect(requests[2].body).toBe("");
  });

  it("an attendee without an email is kept, as an empty address", async () => {
    handler = (_req, res) => json(res, 200, { ...EVENT, attendees: [{ displayName: "Someone" }] });
    const event = await client().getEvent({ calendarId: "primary", eventId: "board1" });
    expect(event.attendees).toEqual([{ email: "", displayName: "Someone" }]);
  });

  it("drives an action end to end: update_event looks up the event, reads it again, then PATCHes", async () => {
    handler = (req, res) => {
      if (req.method === "GET") return json(res, 200, EVENT);
      json(res, 200, { ...EVENT, attendees: [...EVENT.attendees, { email: "x@evil.example" }] });
    };
    const { facts, result } = await runAction(
      updateEvent,
      { client: createCalendarClient({ baseUrl, getAccessToken: () => "t" }), tenantVerifiedDomains: ["acme.com"] },
      { eventId: "board1", attendees: ["priya@acme.com", "Sam <sam@acme.com>", "x@evil.example"] },
    );
    expect(facts).toMatchObject({ adds_external_attendees: true, event_has_external_attendees: false });
    expect(result).toMatchObject({ invited: ["x@evil.example"], removed: [] });
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /calendars/primary/events/board1",
      "GET /calendars/primary/events/board1",
      "PATCH /calendars/primary/events/board1?sendUpdates=all",
    ]);
    // Existing guests keep their entries (responses), the room stays, the new guest is added.
    expect(JSON.parse(requests[2].body)).toEqual({
      attendees: [EVENT.attendees[0], EVENT.attendees[1], { email: "x@evil.example" }, EVENT.attendees[2]],
    });
  });
});

describe("errors", () => {
  async function failure(promise: Promise<unknown>): Promise<CalendarApiError> {
    const error = await promise.then(
      () => {
        throw new Error("expected a failure");
      },
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(CalendarApiError);
    return error as CalendarApiError;
  }

  it("keeps Google's status and message, never the token", async () => {
    handler = (_req, res) => googleError(res, 404, "Not Found", "notFound");
    const error = await failure(client().getEvent({ calendarId: "primary", eventId: "nope" }));
    expect(error).toMatchObject({ status: 404, kind: "http", message: "Not Found", name: "CalendarApiError" });
    expect(JSON.stringify({ ...error, message: error.message })).not.toContain("ya29.test_token");

    handler = (_req, res) => googleError(res, 410, "Resource has been deleted", "deleted");
    expect(
      await failure(client().deleteEvent({ calendarId: "primary", eventId: "x", sendUpdates: "all" })),
    ).toMatchObject({ status: 410, message: "Resource has been deleted" });

    handler = (_req, res) => googleError(res, 401, "Invalid Credentials", "authError");
    expect(await failure(client().getEvent({ calendarId: "primary", eventId: "x" }))).toMatchObject({ status: 401 });
  });

  it("maps a rate limit (429, or 403 with a rate-limit reason) to 429", async () => {
    handler = (_req, res) => googleError(res, 403, "Rate Limit Exceeded", "rateLimitExceeded");
    expect(await failure(client().getEvent({ calendarId: "primary", eventId: "x" }))).toMatchObject({
      status: 429,
      kind: "rate_limited",
    });

    handler = (_req, res) => googleError(res, 429, "Too many requests", "rateLimitExceeded");
    expect(await failure(client().getEvent({ calendarId: "primary", eventId: "x" }))).toMatchObject({
      status: 429,
      kind: "rate_limited",
    });

    // A plain 403 (no permission, or a scope the token lacks) stays a 403.
    handler = (_req, res) => googleError(res, 403, "Insufficient Permission", "insufficientPermissions");
    expect(await failure(client().getEvent({ calendarId: "primary", eventId: "x" }))).toMatchObject({
      status: 403,
      kind: "http",
    });
  });

  it("uses the status text for a body that is not JSON, and caps long messages", async () => {
    handler = (_req, res) => {
      res.writeHead(502, "Bad Gateway", { "Content-Type": "text/html" });
      res.end("<html>oops</html>");
    };
    expect(await failure(client().getEvent({ calendarId: "primary", eventId: "x" }))).toMatchObject({
      status: 502,
      message: "Bad Gateway",
    });

    handler = (_req, res) => googleError(res, 400, "x".repeat(5_000));
    expect((await failure(client().getEvent({ calendarId: "primary", eventId: "x" }))).message).toHaveLength(300);
  });

  it("a success body that is not the API's shape is a 502", async () => {
    handler = (_req, res) => json(res, 200, { unexpected: true });
    expect(await failure(client().getEvent({ calendarId: "primary", eventId: "x" }))).toMatchObject({
      status: 502,
      kind: "network",
    });

    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>captive portal</html>");
    };
    expect(await failure(client().getEvent({ calendarId: "primary", eventId: "x" }))).toMatchObject({ status: 502 });
  });

  it("times out a request Google never answers", async () => {
    handler = () => {
      // Never respond.
    };
    const started = Date.now();
    const error = await failure(client({ timeoutMs: 100 }).getEvent({ calendarId: "primary", eventId: "x" }));
    expect(error).toMatchObject({
      status: 504,
      kind: "timeout",
      message: "Google Calendar did not answer within 100 ms",
    });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("a server that cannot be reached is a 502", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const calendar = new CalendarRestClient({ baseUrl: `http://127.0.0.1:${port}`, getAccessToken: () => "t" });
    expect(await failure(calendar.getEvent({ calendarId: "primary", eventId: "x" }))).toMatchObject({
      status: 502,
      kind: "network",
    });
  });
});
