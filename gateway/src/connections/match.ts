/**
 * Which connections serve which connectors and actions. A connection belongs to a provider
 * (Connection.connectorId is the provider id: "google", "github"), and one connection serves every
 * registered connector of that provider whose scopes it was granted: one Google account can serve
 * Gmail and Calendar. tools/list, executeAction, the consent screen, onboarding and the Connections
 * page all decide "is this user connected for X" here, so they always agree.
 */
import { grantsAction, type AnyActionDefinition } from "@gatepoint/connectors";

import { connectorRegistry } from "../pipeline/connectors";
import { connectionKeysOf, providerOfConnectionKey } from "./keys";

export interface ConnectionScopes {
  connectorId: string;
  grantedScopes: readonly string[];
}

/** Connection.connectorId of the connections that serve a connector: its provider's id. */
export function connectionKeyOf(connectorId: string): string | undefined {
  return connectorRegistry.providerOf(connectorId);
}

/** The connection is of the connector's provider (whatever it was granted). */
export function connectionIsFor(connection: Pick<ConnectionScopes, "connectorId">, connectorId: string): boolean {
  const key = connectionKeyOf(connectorId);
  return key !== undefined && providerOfConnectionKey(connection.connectorId) === key;
}

/** The connection is of the action's provider and grants every scope the action needs. */
export function connectionServesAction(connection: ConnectionScopes, action: AnyActionDefinition): boolean {
  return connectionIsFor(connection, action.connectorId) && grantsAction(connection.grantedScopes, action);
}

/**
 * The registered connectors this connection serves, in registry order: those of its provider with at
 * least one action it grants. A Google connection granted only Calendar does not serve Gmail.
 */
export function connectorsServedBy(connection: ConnectionScopes): string[] {
  return connectorRegistry
    .connectorsOf(providerOfConnectionKey(connection.connectorId))
    .filter(({ manifest }) => manifest.actions.some((action) => grantsAction(connection.grantedScopes, action)))
    .map(({ manifest }) => manifest.id);
}

/** Every Connection.connectorId a registered connector is served by, for a database filter. */
export function connectionKeys(): string[] {
  return [...new Set(connectorRegistry.connectors.flatMap((connector) => connectionKeysOf(connector.provider)))];
}
