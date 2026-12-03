// The Outlook Calendar manifest as the gateway and the rule grid will read it. Kept beside the package
// (not in the shared src/manifest.test.ts) while the connector packages are built in parallel.
import { describe, expect, it } from "vitest";

import { githubConnector } from "../github/manifest.js";
import { gmailConnector } from "../gmail/manifest.js";
import {
  actionInputSchema,
  actionOutputSchema,
  CONNECT_PROVIDERS,
  conditionFields,
  deriveFacts,
  findAction,
  mcpToolName,
  RISK_TIERS,
  VERBS,
} from "../types.js";
import { OUTLOOK_CALENDAR_CONNECT_SCOPES, OUTLOOK_CALENDAR_SCOPES } from "./client.js";
import { FakeOutlookCalendarClient } from "./fake.js";
import { outlookCalendarConnector } from "./manifest.js";
import { OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID, demoOutlookCalendar } from "./seed.js";

const actions = outlookCalendarConnector.actions.map((a) => [a.id, a] as const);

describe("outlook calendar manifest", () => {
  it("lists the five actions with the Google Calendar connector's names, verbs and tiers", () => {
    expect(outlookCalendarConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["outlook_calendar.list_events", "read", "READ"],
      ["outlook_calendar.get_event", "read", "READ"],
      ["outlook_calendar.create_event", "create", "WRITE"],
      ["outlook_calendar.update_event", "update", "WRITE"],
      ["outlook_calendar.delete_event", "delete", "DESTRUCTIVE"],
    ]);
    expect(outlookCalendarConnector.verbLabels).toEqual({
      read: "Read events",
      create: "Create events",
      update: "Change events",
      delete: "Delete events",
    });
  });

  it("asks for the narrowest Graph permission per action", () => {
    const scopes = Object.fromEntries(outlookCalendarConnector.actions.map((a) => [a.id, [...a.scopes]]));
    expect(scopes).toEqual({
      "outlook_calendar.list_events": ["Calendars.Read"],
      "outlook_calendar.get_event": ["Calendars.Read"],
      "outlook_calendar.create_event": ["Calendars.ReadWrite"],
      "outlook_calendar.update_event": ["Calendars.ReadWrite"],
      "outlook_calendar.delete_event": ["Calendars.ReadWrite"],
    });
    expect(OUTLOOK_CALENDAR_SCOPES).toEqual({ read: "Calendars.Read", readWrite: "Calendars.ReadWrite" });
    // Connection-level only: no action needs them.
    expect(OUTLOOK_CALENDAR_CONNECT_SCOPES).toEqual(["offline_access", "User.Read"]);
    for (const action of outlookCalendarConnector.actions) {
      expect(action.scopes.some((scope) => OUTLOOK_CALENDAR_CONNECT_SCOPES.includes(scope))).toBe(false);
      // Never the shared-calendar variants, which reach other people's calendars.
      expect(action.scopes.some((scope) => scope.endsWith(".Shared"))).toBe(false);
    }
  });

  it("connects through the microsoft provider", () => {
    expect(CONNECT_PROVIDERS).toContain("microsoft");
    expect(outlookCalendarConnector.connect).toEqual({
      provider: "microsoft",
      path: "/v1/connections/microsoft/start",
    });
  });

  it.each(actions)("%s is well formed", (_id, action) => {
    expect(action.connectorId).toBe("outlook_calendar");
    expect(action.id.startsWith("outlook_calendar.")).toBe(true);
    expect(VERBS).toContain(action.verb);
    expect(RISK_TIERS).toContain(action.riskTier);
    expect(action.title).not.toBe("");
    expect(action.description.length).toBeGreaterThan(20);
    expect(action.annotations.readOnlyHint).toBe(action.verb === "read");
    expect(action.annotations.destructiveHint).toBe(action.riskTier === "DESTRUCTIVE");
    expect(mcpToolName(action)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    // Every action about an existing event that has facts reads the event from Graph first.
    const namesEvent = "eventId" in ((actionInputSchema(action).properties as object | undefined) ?? {});
    if (namesEvent && Object.keys(action.facts).length > 0) expect(action.lookup).toBeTypeOf("function");
  });

  it("read descriptions warn that event text is untrusted", () => {
    for (const id of ["outlook_calendar.list_events", "outlook_calendar.get_event"]) {
      expect(findAction(outlookCalendarConnector, id)?.description).toMatch(/untrusted/);
    }
  });

  it("MCP tool names are unique across connectors", () => {
    const names = [...gmailConnector.actions, ...githubConnector.actions, ...outlookCalendarConnector.actions].map(
      mcpToolName,
    );
    expect(new Set(names).size).toBe(names.length);
    expect(mcpToolName({ id: "outlook_calendar.update_event" })).toBe("outlook_calendar_update_event");
  });
});

describe("JSON Schema export", () => {
  it.each(actions)("%s exports input and output schemas", (_id, action) => {
    const input = actionInputSchema(action);
    expect(input).toMatchObject({ type: "object", additionalProperties: false });
    expect(input).not.toHaveProperty("$schema");
    expect(JSON.stringify(input)).not.toContain("$ref");
    expect(Object.keys(input.properties as object).length).toBeGreaterThan(0);
    expect(actionOutputSchema(action)).toMatchObject({ type: "object" });
  });

  it("marks required fields and defaults the way an MCP client needs them", () => {
    const create = actionInputSchema(findAction(outlookCalendarConnector, "outlook_calendar.create_event")!);
    expect(create.required).toEqual(["title", "start", "end"]);
    expect(create.properties).toMatchObject({
      attendees: { type: "array", maxItems: 100, default: [], items: { type: "string", maxLength: 320 } },
      recurrence: { type: "array", maxItems: 1, default: [] },
    });
    const update = actionInputSchema(findAction(outlookCalendarConnector, "outlook_calendar.update_event")!);
    expect(update.required).toEqual(["eventId"]);
    const list = actionInputSchema(findAction(outlookCalendarConnector, "outlook_calendar.list_events")!);
    expect(list.required).toBeUndefined();
    expect(list.properties).toMatchObject({ maxResults: { type: "integer", minimum: 1, maximum: 100, default: 25 } });
  });
});

// Arguments that make every action's derive run (guests, recurrence, an existing event).
const SAMPLE_ARGS: Record<string, unknown> = {
  "outlook_calendar.list_events": {},
  "outlook_calendar.get_event": { eventId: OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID },
  "outlook_calendar.create_event": {
    title: "Hi",
    start: "2026-12-02T10:00:00Z",
    end: "2026-12-02T11:00:00Z",
    timeZone: "UTC",
    attendees: ["a@acme.com"],
    recurrence: ["RRULE:FREQ=DAILY;COUNT=2"],
  },
  "outlook_calendar.update_event": { eventId: OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID, attendees: ["a@acme.com"] },
  "outlook_calendar.delete_event": { eventId: OUTLOOK_CALENDAR_DEMO_BOARD_MEETING_ID },
};

describe("condition fields", () => {
  it.each(actions)("%s declares exactly the facts derive returns", async (id, action) => {
    const client = new FakeOutlookCalendarClient({ events: demoOutlookCalendar() });
    const facts = await deriveFacts(action, action.args.parse(SAMPLE_ARGS[id]), {
      client,
      tenantVerifiedDomains: ["acme.com"],
    });
    expect(Object.keys(facts).sort()).toEqual(Object.keys(action.facts).sort());
    for (const [name, fact] of Object.entries(action.facts)) {
      const expected = { boolean: "boolean", number: "number", text: "string", domains: "object" }[fact.kind];
      expect(typeof facts[name], `${id} derived.${name}`).toBe(expected);
      if (fact.kind === "boolean") expect(fact.falseLabel, `${id} derived.${name}`).toBeTruthy();
    }
    expect(() => conditionFields(action)).not.toThrow();
  });

  it("offers the Google Calendar connector's facts, plus affects_all_occurrences on update and delete", () => {
    const facts = (id: string) => Object.keys(findAction(outlookCalendarConnector, id)!.facts).sort();
    const shared = ["attendee_count", "attendee_domains", "is_recurring", "starts_within_hours"];
    expect(facts("outlook_calendar.create_event")).toEqual(
      [...shared, "adds_external_attendees", "external_attendees"].sort(),
    );
    expect(facts("outlook_calendar.update_event")).toEqual(
      [
        ...shared,
        "adds_external_attendees",
        "external_attendees",
        "event_has_external_attendees",
        "affects_all_occurrences",
      ].sort(),
    );
    expect(facts("outlook_calendar.delete_event")).toEqual(
      [...shared, "event_has_external_attendees", "affects_all_occurrences"].sort(),
    );
  });
});
