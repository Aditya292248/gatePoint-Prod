// The consent screen's connectors and tool states, from the real registry's manifests. Cases:
// Gmail only, GitHub only, both, a revoked or broken connection, partial scopes, a connection with
// none of the scopes, a newer broken connection next to an older ACTIVE one, policy blocks, and a
// connector this gateway cannot connect. Negative cases: another connector's connection never
// makes a tool available, and a REVOKED or ERROR connection never counts as usable.
import { GITHUB_PERMISSIONS, GMAIL_SCOPES, type ConnectProvider } from "@gatepoint/connectors";
import { ConnectionStatus } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { connectorRegistry } from "../pipeline/connectors";
import { describeConnectorAccounts, type ConsentConnectionRow } from "./consentConnectors";

const ALL_GMAIL = [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send];
const ALL_GITHUB = Object.values(GITHUB_PERMISSIONS);
const day = (n: number) => new Date(Date.UTC(2026, 10, n));

// A connection belongs to its connector's provider: Gmail's is a "google" connection.
function row(connectorId: string, overrides: Partial<ConsentConnectionRow> = {}): ConsentConnectionRow {
  return {
    connectorId: connectorId === "gmail" ? "google" : connectorId,
    status: ConnectionStatus.ACTIVE,
    externalEmail: connectorId === "gmail" ? "priya@acme.com" : "priya-acme",
    grantedScopes: connectorId === "gmail" ? ALL_GMAIL : ALL_GITHUB,
    createdAt: day(1),
    ...overrides,
  };
}

const everywhere = (_provider: ConnectProvider) => true;

function describeFor(rows: ConsentConnectionRow[], blocked: string[] = [], available = everywhere) {
  const accounts = describeConnectorAccounts(connectorRegistry.manifests, rows, new Set(blocked), available);
  const byId = (id: string) => accounts.connectors.find((connector) => connector.connector_id === id)!;
  const tool = (actionId: string) => {
    const action = connectorRegistry.findAction(actionId)!;
    return accounts.availabilityOf(action, blocked.includes(actionId));
  };
  return { accounts, byId, tool };
}

const actionsOf = (connectorId: string) => connectorRegistry.connector(connectorId)!.manifest.actions.length;

describe("describeConnectorAccounts", () => {
  it("lists every registered connector, in registry order, with its connect flow", () => {
    const { accounts } = describeFor([]);
    expect(accounts.connectors.map((connector) => connector.connector_id)).toEqual(
      connectorRegistry.manifests.map((manifest) => manifest.id),
    );
    for (const connector of accounts.connectors) {
      const manifest = connectorRegistry.connector(connector.connector_id)!.manifest;
      expect(connector).toMatchObject({
        name: manifest.name,
        state: "not_connected",
        usable: false,
        status: null,
        account: null,
        connect: manifest.connect ? { ...manifest.connect, available: true } : null,
      });
      expect(connector.tools).toEqual({
        available: 0,
        needs_connection: manifest.actions.length,
        needs_scopes: 0,
        blocked: 0,
      });
    }
  });

  it("Gmail only: Gmail is usable, GitHub's tools need a connection", () => {
    const { byId, tool } = describeFor([row("gmail")]);
    expect(byId("gmail")).toMatchObject({ state: "connected", usable: true, account: "priya@acme.com" });
    expect(byId("gmail").tools.available).toBe(actionsOf("gmail"));
    expect(byId("github")).toMatchObject({ state: "not_connected", usable: false });
    expect(tool("gmail.search_messages")).toBe("available");
    expect(tool("github.commit_file")).toBe("needs_connection");
  });

  it("GitHub only: GitHub is usable and Gmail is optional", () => {
    const { byId, tool } = describeFor([row("github")]);
    expect(byId("github")).toMatchObject({ state: "connected", usable: true, status: "ACTIVE", account: "priya-acme" });
    expect(byId("github").tools.available).toBe(actionsOf("github"));
    expect(byId("gmail")).toMatchObject({ state: "not_connected", usable: false });
    expect(tool("github.get_file")).toBe("available");
    expect(tool("gmail.forward")).toBe("needs_connection");
  });

  it("both connected: every tool is available", () => {
    const { accounts, tool } = describeFor([row("gmail"), row("github")]);
    expect(accounts.connectors.filter((c) => ["gmail", "github"].includes(c.connector_id))).toEqual([
      expect.objectContaining({ state: "connected", usable: true }),
      expect.objectContaining({ state: "connected", usable: true }),
    ]);
    expect(tool("gmail.forward")).toBe("available");
    expect(tool("github.commit_file")).toBe("available");
  });

  it.each([ConnectionStatus.REVOKED, ConnectionStatus.ERROR])(
    "a %s connection asks for a reconnect and makes nothing available",
    (status) => {
      const { byId, tool } = describeFor([row("github", { status })]);
      expect(byId("github")).toMatchObject({ state: "reconnect", usable: false, status, account: "priya-acme" });
      expect(byId("github").tools.needs_connection).toBe(actionsOf("github"));
      expect(tool("github.get_file")).toBe("needs_connection");
    },
  );

  it("partial scopes: the covered tools are available, the rest need more access", () => {
    const { byId, tool } = describeFor([
      row("github", { grantedScopes: [GITHUB_PERMISSIONS.contentsRead, GITHUB_PERMISSIONS.metadataRead] }),
    ]);
    const github = byId("github");
    expect(github).toMatchObject({ state: "partial", usable: true });
    expect(github.tools.available).toBeGreaterThan(0);
    expect(github.tools.needs_scopes).toBeGreaterThan(0);
    expect(github.tools.available + github.tools.needs_scopes).toBe(actionsOf("github"));
    expect(tool("github.get_file")).toBe("available");
    expect(tool("github.commit_file")).toBe("needs_scopes");
  });

  it("a connection with none of the scopes is not usable: reconnect to grant them", () => {
    const { byId, tool } = describeFor([row("gmail", { grantedScopes: ["openid", "email"] })]);
    expect(byId("gmail")).toMatchObject({ state: "needs_scopes", usable: false, status: "ACTIVE" });
    expect(tool("gmail.search_messages")).toBe("needs_scopes");
  });

  it("shows the ACTIVE connection a call would use, not a newer broken one", () => {
    const { byId } = describeFor([
      row("gmail", { externalEmail: "works@acme.com", createdAt: day(1) }),
      row("gmail", { externalEmail: "broken@acme.com", status: ConnectionStatus.ERROR, createdAt: day(5) }),
    ]);
    expect(byId("gmail")).toMatchObject({ state: "connected", status: "ACTIVE", account: "works@acme.com" });
  });

  it("covers actions across two ACTIVE connections and shows the one that covers most", () => {
    const { byId, tool } = describeFor([
      row("gmail", { externalEmail: "read@acme.com", grantedScopes: [GMAIL_SCOPES.readonly], createdAt: day(5) }),
      row("gmail", { externalEmail: "full@acme.com", createdAt: day(1) }),
    ]);
    expect(byId("gmail")).toMatchObject({ state: "connected", account: "full@acme.com" });
    expect(tool("gmail.forward")).toBe("available");
  });

  it("reports policy blocks whatever the connection, and counts them apart", () => {
    const { byId, tool } = describeFor([row("github")], ["github.delete_branch"]);
    expect(tool("github.delete_branch")).toBe("blocked");
    expect(byId("github").tools).toMatchObject({ blocked: 1, available: actionsOf("github") - 1 });
    // Blocked wins over a missing connection too.
    expect(describeFor([], ["gmail.forward"]).tool("gmail.forward")).toBe("blocked");
  });

  it("never lets one connector's connection make another's tools available", () => {
    const { tool } = describeFor([row("gmail", { grantedScopes: [...ALL_GMAIL, ...ALL_GITHUB] })]);
    expect(tool("github.get_file")).toBe("needs_connection");
  });

  it("says when this gateway cannot run a connector's connect flow", () => {
    const { byId } = describeFor([], [], (provider) => provider !== "github");
    expect(byId("github").connect).toMatchObject({ provider: "github", available: false });
    expect(byId("gmail").connect).toMatchObject({ provider: "google", available: true });
  });
});
