// The connector registry on its own: what it holds, the registrations it refuses, client overrides,
// and Gmail's error mapping (unchanged from before the registry). GitHub's is in connectors/github.test.ts. Picking the client per
// CONNECTOR_MODE is covered by the DB suites (fake) and executeAction.real.db.test.ts (real).
import {
  dropboxConnector,
  githubConnector,
  GmailApiError,
  gmailConnector,
  hubspotConnector,
  jiraConnector,
  slackConnector,
} from "@gatepoint/connectors";
import { describe, expect, it } from "vitest";

import { GoogleConnectionError } from "../connections/google";
import { notesManifest, notesRegistration } from "../test/fakeNotesConnector";
import {
  clientFactoryFor,
  createConnectorRegistry,
  defineConnector,
  type RegisteredConnector,
} from "./connectorRegistry";
import { connectorRegistry } from "./connectors";
import { githubRegistration } from "./connectors/github";
import { gmailRegistration, gmailUpstreamFailure } from "./connectors/gmail";
import { GmailTimeoutError } from "./gmailRestClient";

const registration = (overrides: Partial<RegisteredConnector>): RegisteredConnector =>
  defineConnector({ ...notesRegistration, ...overrides });

describe("connector registry", () => {
  it("registers every listed connector, in order, in this gateway", () => {
    expect(connectorRegistry.manifests.map((manifest) => manifest.id)).toEqual(["gmail", "github", "slack", "jira", "dropbox", "hubspot"]);
    expect(connectorRegistry.connector("gmail")).toBe(gmailRegistration);
    expect(connectorRegistry.connector("github")).toBe(githubRegistration);
    expect(connectorRegistry.actions.map((action) => action.id)).toEqual(
      [gmailConnector, githubConnector, slackConnector, jiraConnector, dropboxConnector, hubspotConnector].flatMap((c) =>
        c.actions.map((a) => a.id),
      ),
    );
    expect(connectorRegistry.findAction("github.commit_file")?.connectorId).toBe("github");
    expect(connectorRegistry.findAction("gmail.forward")?.connectorId).toBe("gmail");
    expect(connectorRegistry.findAction("jira.create_issue")?.connectorId).toBe("jira");
    expect(connectorRegistry.findAction("gmail.nope")).toBeUndefined();
    expect(connectorRegistry.connector("notes")).toBeUndefined();
  });

  it("finds actions across every registered connector", () => {
    const registry = createConnectorRegistry([gmailRegistration, notesRegistration]);
    expect(registry.findAction("notes.delete")?.connectorId).toBe("notes");
    expect(registry.findAction("gmail.forward")?.connectorId).toBe("gmail");
    expect(registry.actions.map((action) => action.id)).toEqual([
      ...gmailConnector.actions.map((action) => action.id),
      "notes.list",
      "notes.delete",
    ]);
  });

  it("refuses a connector registered twice", () => {
    expect(() => createConnectorRegistry([notesRegistration, notesRegistration])).toThrow(/registered twice/);
  });

  it("refuses two actions that share an MCP tool name", () => {
    const [list] = notesManifest.actions;
    // "notes_x.list" and "notes.x_list" are both listed as the MCP tool "notes_x_list".
    expect(() =>
      createConnectorRegistry([
        registration({
          manifest: { id: "notes", name: "Notes", actions: [{ ...list, id: "notes.x_list", connectorId: "notes" }] },
        }),
        registration({
          manifest: {
            id: "notes_x",
            name: "Notes X",
            actions: [{ ...list, id: "notes_x.list", connectorId: "notes_x" }],
          },
        }),
      ]),
    ).toThrow(/registered twice/);
  });

  it("refuses an action filed under another connector", () => {
    const [list] = notesManifest.actions;
    expect(() =>
      createConnectorRegistry([registration({ manifest: { id: "other", name: "Other", actions: [list] } })]),
    ).toThrow(/belongs to notes/);
  });

  it("refuses a manifest whose connect flow names another provider", () => {
    const mismatched = {
      ...notesManifest,
      connect: { provider: "github", path: "/v1/connections/github/start" },
    } as unknown as RegisteredConnector["manifest"];
    expect(() => createConnectorRegistry([registration({ manifest: mismatched })])).toThrow(/connects through github/);
  });
});

describe("clientFactoryFor", () => {
  it("prefers a test override for that connector", () => {
    const override = () => ({});
    expect(clientFactoryFor(gmailRegistration, { gmail: override, notes: () => null })).toBe(override);
  });
});

describe("Gmail's upstream error mapping", () => {
  it("maps Google token errors, Gmail timeouts and Gmail API errors as before", () => {
    expect(gmailUpstreamFailure(new GoogleConnectionError("invalid_grant", "Rejected."))).toEqual({
      code: "connection_required",
      message: "Rejected. (invalid_grant)",
    });
    for (const code of ["credential_missing", "connection_inactive", "connection_not_found"] as const) {
      expect(gmailUpstreamFailure(new GoogleConnectionError(code, "x"))?.code).toBe("connection_required");
    }
    for (const code of ["not_configured", "token_refresh_failed"] as const) {
      expect(gmailUpstreamFailure(new GoogleConnectionError(code, "x"))?.code).toBe("upstream_unavailable");
    }
    expect(gmailUpstreamFailure(new GmailTimeoutError("send"))?.code).toBe("upstream_timeout");
    expect(gmailUpstreamFailure(new GmailApiError(500, "Boom."))).toEqual({ code: "upstream_error", message: "Boom." });
    expect(gmailUpstreamFailure(new Error("other"))).toBeUndefined();
  });
});
