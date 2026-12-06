// What the consent screen says about each connector and its tools, from the connector registry and
// the user's connections. Nothing here names a connector: a connector added to the registry gets
// its own entry, its own Connect button and its own tool states with no change to this file.
//
// A tool is available when one of the user's ACTIVE connections of its connector's provider grants
// every scope it needs (the same test tools/list and executeAction use). The connector's account is the
// ACTIVE connection that covers the most of its actions (newest first on a tie), else its newest
// connection in any state, so the screen can say why it is not usable.
import {
  grantsAction,
  type AnyActionDefinition,
  type ConnectorManifest,
  type ConnectProvider,
} from "@gatepoint/connectors";
import { ConnectionStatus } from "@prisma/client";

import { providerOfConnectionKey } from "../connections/keys";

/**
 * - connected: an ACTIVE connection covers every action.
 * - partial: an ACTIVE connection covers some actions; the rest need more scopes (reconnect).
 * - needs_scopes: an ACTIVE connection covers none of the actions (reconnect to grant access).
 * - reconnect: every connection is in ERROR or was disconnected (REVOKED).
 * - not_connected: the user has never connected this connector.
 */
export type ConsentConnectorState = "connected" | "partial" | "needs_scopes" | "reconnect" | "not_connected";

/**
 * - available: the client can use it now (policy may still ask or limit).
 * - needs_connection: no usable connection for its connector.
 * - needs_scopes: the connector is connected, but without the scopes this tool needs.
 * - blocked: the rules deny every call, whatever the connection.
 */
export type ConsentToolAvailability = "available" | "needs_connection" | "needs_scopes" | "blocked";

export interface ConsentConnectionRow {
  connectorId: string;
  status: ConnectionStatus;
  externalEmail: string | null;
  grantedScopes: string[];
  createdAt: Date;
}

export interface ConsentConnector {
  connector_id: string;
  name: string;
  /** The dashboard icon the manifest names ("mail"). */
  icon: string;
  state: ConsentConnectorState;
  /** The client can use at least one of this connector's tools through the user's connection. */
  usable: boolean;
  /** The shown connection's status (ACTIVE, ERROR, REVOKED), null when there is none. */
  status: ConnectionStatus | null;
  /** The shown connection's account (email address or login). */
  account: string | null;
  /** How to connect an account; available is false when this gateway cannot run the flow. */
  connect: { provider: ConnectProvider; path: string; available: boolean } | null;
  /** How many of its tools are in each state. */
  tools: Record<ConsentToolAvailability, number>;
}

export interface ConnectorAccounts {
  connectors: ConsentConnector[];
  /** An action's availability; `blocked` is whether the rules hard-block it. */
  availabilityOf(action: AnyActionDefinition, blocked: boolean): ConsentToolAvailability;
}

const covers = (row: ConsentConnectionRow, action: AnyActionDefinition) => grantsAction(row.grantedScopes, action);

/**
 * Connection.connectorId of the connections that serve a connector: its provider (one Google account
 * serves Gmail and Calendar), or for a connector without a connect flow, its own id.
 */
const connectionKey = (manifest: ConnectorManifest) => manifest.connect?.provider ?? manifest.id;

/**
 * Builds the consent screen's connectors, in registry order. `blockedActionIds` are the actions the
 * rules hard-block; `connectAvailable` says whether this gateway can run a provider's connect flow.
 */
export function describeConnectorAccounts(
  manifests: readonly ConnectorManifest[],
  rows: readonly ConsentConnectionRow[],
  blockedActionIds: ReadonlySet<string>,
  connectAvailable: (provider: ConnectProvider) => boolean,
): ConnectorAccounts {
  const coveredActionIds = new Set<string>();
  const hasActive = new Set<string>();

  const connectors = manifests.map((manifest): ConsentConnector => {
    const own = rows
      .filter((row) => providerOfConnectionKey(row.connectorId) === connectionKey(manifest))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const active = own.filter((row) => row.status === ConnectionStatus.ACTIVE);
    if (active.length) hasActive.add(manifest.id);
    for (const action of manifest.actions) {
      if (active.some((row) => covers(row, action))) coveredActionIds.add(action.id);
    }

    const coverage = (row: ConsentConnectionRow) => manifest.actions.filter((action) => covers(row, action)).length;
    // Stable sort keeps newest first among connections that cover as many actions.
    const shown = [...active].sort((a, b) => coverage(b) - coverage(a))[0] ?? own[0];
    const covered = manifest.actions.filter((action) => coveredActionIds.has(action.id)).length;

    let state: ConsentConnectorState;
    if (!shown) state = "not_connected";
    else if (!active.length) state = "reconnect";
    else if (covered === manifest.actions.length) state = "connected";
    else if (covered > 0) state = "partial";
    else state = "needs_scopes";

    const tools: Record<ConsentToolAvailability, number> = {
      available: 0,
      needs_connection: 0,
      needs_scopes: 0,
      blocked: 0,
    };
    for (const action of manifest.actions) {
      tools[availability(action, blockedActionIds.has(action.id))]++;
    }

    return {
      connector_id: manifest.id,
      name: manifest.name,
      icon: manifest.icon ?? "plug",
      state,
      usable: state === "connected" || state === "partial",
      status: shown?.status ?? null,
      account: shown?.externalEmail ?? null,
      connect: manifest.connect
        ? {
            provider: manifest.connect.provider,
            path: manifest.connect.path,
            available: connectAvailable(manifest.connect.provider),
          }
        : null,
      tools,
    };
  });

  function availability(action: AnyActionDefinition, blocked: boolean): ConsentToolAvailability {
    if (blocked) return "blocked";
    if (coveredActionIds.has(action.id)) return "available";
    return hasActive.has(action.connectorId) ? "needs_scopes" : "needs_connection";
  }

  return { connectors, availabilityOf: availability };
}
