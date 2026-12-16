// What each connector's manifest says in particular: its actions, scopes and schema details. The
// invariants every connector shares (ids, verbs, schemas, facts, fail-closed lookups, the fake) are
// in conformance.test.ts.
import { describe, expect, it } from "vitest";

import { CALENDAR_SCOPES } from "./calendar/client.js";
import { CONNECTORS } from "./connectors.js";
import { defaultEffectFor } from "./defaults.js";
import { calendarConnector } from "./calendar/manifest.js";
import { GITHUB_PERMISSIONS } from "./github/client.js";
import { githubConnector } from "./github/manifest.js";
import { GMAIL_SCOPES } from "./gmail/client.js";
import { gmailConnector } from "./gmail/manifest.js";
import { scopesCover } from "./scopes.js";
import {
  actionInputSchema,
  CONNECT_PROVIDERS,
  CONNECTOR_STATUSES,
  conditionFields,
  defineAction,
  findAction,
  mcpToolName,
} from "./types.js";

describe("gmail manifest", () => {
  it("lists the four release-1 actions with their verbs and tiers", () => {
    expect(gmailConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["gmail.search_messages", "read", "READ"],
      ["gmail.get_message", "read", "READ"],
      ["gmail.create_draft", "create", "WRITE"],
      ["gmail.forward", "send", "WRITE"],
    ]);
  });

  it("asks for the documented Google scopes", () => {
    const scopes = Object.fromEntries(gmailConnector.actions.map((a) => [a.id, [...a.scopes].sort()]));
    expect(scopes).toEqual({
      "gmail.search_messages": [GMAIL_SCOPES.readonly],
      "gmail.get_message": [GMAIL_SCOPES.readonly],
      "gmail.create_draft": [GMAIL_SCOPES.compose],
      "gmail.forward": [GMAIL_SCOPES.readonly, GMAIL_SCOPES.send].sort(),
    });
  });

  it("only the forward description mentions approval for external recipients", () => {
    expect(findAction(gmailConnector, "gmail.forward")?.description).toBe(
      "Forward an email, with its attachments, to new recipients. May need your approval for external recipients.",
    );
    expect(mcpToolName({ id: "gmail.forward" })).toBe("gmail_forward");
    expect(findAction(gmailConnector, "gmail.nope")).toBeUndefined();
  });
});

describe("JSON Schema export", () => {
  it("marks required fields and defaults the way an MCP client needs them", () => {
    const forward = actionInputSchema(findAction(gmailConnector, "gmail.forward")!);
    expect(forward.required).toEqual(["messageId", "to"]);
    expect(forward.properties).toMatchObject({
      to: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", maxLength: 320 } },
      cc: { type: "array", default: [] },
      note: { type: "string", maxLength: 10000 },
    });

    const search = actionInputSchema(findAction(gmailConnector, "gmail.search_messages")!);
    expect(search.required).toBeUndefined();
    expect(search.properties).toMatchObject({
      maxResults: { type: "integer", minimum: 1, maximum: 50, default: 10 },
    });
  });
});

describe("condition fields", () => {
  it("lists gmail.forward's fields: derived facts first, then the note", () => {
    expect(conditionFields(findAction(gmailConnector, "gmail.forward")!)).toEqual([
      {
        field: "derived.external_recipients",
        kind: "boolean",
        label: "Any recipient is outside my organization",
        falseLabel: "Every recipient is in my organization",
      },
      { field: "derived.recipient_domains", kind: "domains", label: "Recipient domains" },
      { field: "derived.recipient_count", kind: "number", label: "Number of recipients" },
      { field: "args.note", kind: "text", label: "Note" },
    ]);
  });

  it("refuses an argument the schema does not have or cannot compare", () => {
    const draft = findAction(gmailConnector, "gmail.create_draft")!;
    expect(() => conditionFields({ ...draft, conditionArgs: { amount: "Amount" } })).toThrow(/amount/);
    expect(() => conditionFields({ ...draft, conditionArgs: { attachments: "Files" } })).toThrow(/attachments/);
  });
});

describe("defineAction", () => {
  it("rejects an id outside its connector", () => {
    const gmailForward = findAction(gmailConnector, "gmail.forward")!;
    expect(() => defineAction({ ...gmailForward, connectorId: "slack" })).toThrow(/must start with "slack\."/);
  });
});

describe("github manifest", () => {
  it("lists the eighteen actions with their verbs, tiers and default effects", () => {
    expect(githubConnector.actions.map((a) => [a.id, a.verb, a.riskTier, defaultEffectFor(a)])).toEqual([
      ["github.list_repos", "read", "READ", "ALLOW"],
      ["github.get_file", "read", "READ", "ALLOW"],
      ["github.search_issues", "read", "READ", "ALLOW"],
      ["github.create_issue", "create", "WRITE", "ASK"],
      ["github.comment_issue", "create", "WRITE", "ASK"],
      ["github.create_pull_request", "create", "WRITE", "ASK"],
      ["github.commit_file", "send", "WRITE", "ASK"],
      ["github.delete_branch", "delete", "DESTRUCTIVE", "BLOCK"],
      ["github.get_issue", "read", "READ", "ALLOW"],
      ["github.list_pull_requests", "read", "READ", "ALLOW"],
      ["github.get_pull_request", "read", "READ", "ALLOW"],
      ["github.list_branches", "read", "READ", "ALLOW"],
      ["github.list_commits", "read", "READ", "ALLOW"],
      ["github.search_code", "read", "READ", "ALLOW"],
      ["github.update_issue", "update", "WRITE", "ASK"],
      ["github.review_pull_request", "create", "WRITE", "ASK"],
      ["github.create_branch", "create", "WRITE", "ASK"],
      ["github.merge_pull_request", "send", "WRITE", "ASK"],
    ]);
  });

  it("NEGATIVE: no write starts allowed; merging, closing an issue and approving a review ask first", () => {
    for (const action of githubConnector.actions.filter((a) => a.verb !== "read")) {
      expect(defaultEffectFor(action), action.id).not.toBe("ALLOW");
    }
    for (const id of ["github.merge_pull_request", "github.update_issue", "github.review_pull_request"]) {
      expect(defaultEffectFor(findAction(githubConnector, id)!), id).toBe("ASK");
    }
  });

  it("asks for the GitHub App permissions each action needs", () => {
    const { metadataRead, contentsRead, contentsWrite, issuesRead, issuesWrite, pullRequestsRead, pullRequestsWrite } =
      GITHUB_PERMISSIONS;
    const permissions = Object.fromEntries(githubConnector.actions.map((a) => [a.id, [...a.scopes].sort()]));
    expect(permissions).toEqual({
      "github.list_repos": [metadataRead],
      "github.get_file": [contentsRead, metadataRead],
      "github.search_issues": [issuesRead, metadataRead],
      "github.create_issue": [issuesWrite, metadataRead],
      "github.comment_issue": [issuesWrite, metadataRead],
      "github.create_pull_request": [metadataRead, pullRequestsWrite],
      "github.commit_file": [contentsWrite, metadataRead],
      "github.delete_branch": [contentsWrite, metadataRead],
      "github.get_issue": [issuesRead, metadataRead],
      "github.list_pull_requests": [metadataRead, pullRequestsRead],
      "github.get_pull_request": [metadataRead, pullRequestsRead],
      "github.list_branches": [contentsRead, metadataRead],
      "github.list_commits": [contentsRead, metadataRead],
      "github.search_code": [contentsRead, metadataRead],
      "github.update_issue": [issuesWrite, metadataRead],
      "github.review_pull_request": [metadataRead, pullRequestsWrite],
      "github.create_branch": [contentsWrite, metadataRead],
      "github.merge_pull_request": [contentsWrite, metadataRead, pullRequestsWrite],
    });
    // The GitHub App setup (docs/setup/GITHUB_APP.md) grants contents, issues and pull_requests at write,
    // which covers every action: no new permission is needed.
    const appGrants = ["contents:write", "issues:write", "pull_requests:write", "metadata:read"];
    for (const action of githubConnector.actions) expect(scopesCover(appGrants, action.scopes), action.id).toBe(true);
    // Read actions never need write access.
    for (const action of githubConnector.actions.filter((a) => a.verb === "read")) {
      expect(
        action.scopes.some((scope) => scope.endsWith(":write")),
        action.id,
      ).toBe(false);
    }
    for (const scope of Object.values(permissions).flat()) expect(scope).toMatch(/^[a-z_]+:(read|write)$/);
  });

  it("every action that names a repository and has facts reads the repository from GitHub first", () => {
    for (const action of githubConnector.actions) {
      if (Object.keys(action.facts).length > 0) expect(action.lookup, action.id).toBeTypeOf("function");
    }
  });

  it("connects through the github provider", () => {
    expect(CONNECT_PROVIDERS).toContain("github");
    expect(githubConnector.connect).toEqual({ provider: "github", path: "/v1/connections/github/start" });
  });

  it("commit_file's branch is optional and described as the default branch when omitted", () => {
    const input = actionInputSchema(findAction(githubConnector, "github.commit_file")!);
    expect(input.required).toEqual(["repo", "path", "content", "message"]);
    expect(input.properties).toMatchObject({
      branch: { type: "string", description: "Branch to commit to. Omit for the default branch." },
    });
  });
});

describe("github condition fields", () => {
  it("lists github.commit_file's fields: derived facts first, then path and message", () => {
    expect(conditionFields(findAction(githubConnector, "github.commit_file")!).map((f) => [f.field, f.kind])).toEqual([
      ["derived.repo", "text"],
      ["derived.repo_visibility", "text"],
      ["derived.target_branch", "text"],
      ["derived.is_default_branch", "boolean"],
      ["derived.touches_workflows", "boolean"],
      ["args.path", "text"],
      ["args.message", "text"],
    ]);
  });
});

describe("calendar manifest", () => {
  it("lists the five actions with their verbs and tiers", () => {
    expect(calendarConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["calendar.list_events", "read", "READ"],
      ["calendar.get_event", "read", "READ"],
      ["calendar.create_event", "create", "WRITE"],
      ["calendar.update_event", "update", "WRITE"],
      ["calendar.delete_event", "delete", "DESTRUCTIVE"],
    ]);
  });

  it("asks for the narrow event scopes, never the full calendar scope", () => {
    const scopes = Object.fromEntries(calendarConnector.actions.map((a) => [a.id, [...a.scopes]]));
    expect(scopes).toEqual({
      "calendar.list_events": [CALENDAR_SCOPES.eventsReadonly],
      "calendar.get_event": [CALENDAR_SCOPES.eventsReadonly],
      "calendar.create_event": [CALENDAR_SCOPES.events],
      "calendar.update_event": [CALENDAR_SCOPES.events],
      "calendar.delete_event": [CALENDAR_SCOPES.events],
    });
    for (const scope of Object.values(scopes).flat()) {
      expect(scope).toMatch(/^https:\/\/www\.googleapis\.com\/auth\/calendar\.events(\.readonly)?$/);
    }
    // Read actions never ask for write access.
    for (const action of calendarConnector.actions.filter((a) => a.verb === "read")) {
      expect(action.scopes).not.toContain(CALENDAR_SCOPES.events);
    }
  });

  it("every action that names an existing event and has facts reads the event from Google first", () => {
    for (const action of calendarConnector.actions) {
      const namesEvent = "eventId" in ((actionInputSchema(action).properties as object | undefined) ?? {});
      if (namesEvent && Object.keys(action.facts).length > 0) expect(action.lookup, action.id).toBeTypeOf("function");
    }
  });

  it("connects through the existing Google sign-in", () => {
    expect(calendarConnector.connect).toEqual(gmailConnector.connect);
    expect(calendarConnector.connect).toEqual({ provider: "google", path: "/v1/connections/google/start" });
  });

  it("Gmail and Calendar ask for disjoint scopes, so one consent screen can list both", () => {
    const gmail = new Set(gmailConnector.actions.flatMap((a) => a.scopes));
    for (const scope of calendarConnector.actions.flatMap((a) => a.scopes)) expect(gmail.has(scope)).toBe(false);
  });

  it("update_event describes attendees as the whole new guest list", () => {
    const input = actionInputSchema(findAction(calendarConnector, "calendar.update_event")!);
    expect(input.required).toEqual(["eventId"]);
    expect(input.properties).toMatchObject({
      attendees: { type: "array", maxItems: 100, items: { type: "string", maxLength: 320 } },
    });
    expect((input.properties as { attendees: { description: string } }).attendees.description).toMatch(
      /^The whole new guest list, including the guests already on the event/,
    );
  });

  it("has no separate invite action: adding guests goes through create and update only", () => {
    expect(calendarConnector.actions.some((a) => a.verb === "send")).toBe(false);
    const withGuests = calendarConnector.actions.filter((a) => "adds_external_attendees" in a.facts).map((a) => a.id);
    expect(withGuests).toEqual(["calendar.create_event", "calendar.update_event"]);
  });
});

describe("calendar condition fields", () => {
  it("lists calendar.update_event's fields: derived facts first, then the new title, description and location", () => {
    expect(
      conditionFields(findAction(calendarConnector, "calendar.update_event")!).map((f) => [f.field, f.kind]),
    ).toEqual([
      ["derived.attendee_domains", "domains"],
      ["derived.external_attendees", "boolean"],
      ["derived.attendee_count", "number"],
      ["derived.adds_external_attendees", "boolean"],
      ["derived.event_has_external_attendees", "boolean"],
      ["derived.is_recurring", "boolean"],
      ["derived.starts_within_hours", "number"],
      ["args.title", "text"],
      ["args.description", "text"],
      ["args.location", "text"],
    ]);
  });
});

describe("CONNECTORS", () => {
  it("lists every connector, Gmail and GitHub first, each with a connect flow, fake and client", () => {
    expect(CONNECTORS.map((manifest) => manifest.id)).toEqual([
      "gmail",
      "github",
      "calendar",
      "drive",
      "sheets",
      "outlook_mail",
      "outlook_calendar",
      "slack",
      "notion",
      "linear",
      "jira",
      "dropbox",
      "hubspot",
    ]);
    for (const manifest of CONNECTORS) {
      expect(manifest.connect, manifest.id).toBeDefined();
      expect(manifest.fake, manifest.id).toBeTypeOf("function");
      expect(manifest.description, manifest.id).toBeTruthy();
    }
  });

  it("marks every connector but Gmail and GitHub beta: not yet tested against the real service", () => {
    const status = Object.fromEntries(CONNECTORS.map((manifest) => [manifest.id, manifest.status ?? null]));
    expect(status.gmail).toBeNull();
    expect(status.github).toBeNull();
    for (const manifest of CONNECTORS.filter((m) => m.id !== "gmail" && m.id !== "github")) {
      expect(manifest.status, manifest.id).toBe("beta");
    }
    expect(CONNECTOR_STATUSES).toEqual(["beta"]);
  });
});
