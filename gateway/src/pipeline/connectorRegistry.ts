/**
 * The connector registry: every connector the gateway can run actions for, and how to build its
 * upstream client. executeAction, tools/list, the rule grid and the approval executor all read
 * connectors from here, so adding a connector is one registration (pipeline/connectors/), with
 * no change to the pipeline or the MCP layer.
 *
 * A registration pairs a manifest from @gatepoint/connectors with the gateway-side pieces the
 * manifest cannot carry: which provider's connection it runs through, how to build a client for
 * one connection (real upstream or an in-process fake, per CONNECTOR_MODE), and how to read that
 * client's errors.
 */
import {
  mcpToolName,
  type AnyActionDefinition,
  type ConnectorManifest,
  type ConnectProvider,
} from "@gatepoint/connectors";

import { getConfig } from "../config";
import type { Logger } from "../lib/logger";

/** The connection a client is built for. */
export interface ConnectionRef {
  tenantId: string;
  connectionId: string;
}

/** Builds a connector's client for one call on behalf of one connection. */
export type ClientFactory<TClient = unknown> = (ref: ConnectionRef, log: Logger) => TClient;

/** Client factories that replace the CONNECTOR_MODE ones, by connector id (tests). */
export type ClientFactoryOverrides = Readonly<Partial<Record<string, ClientFactory>>>;

/**
 * What an upstream error means for the call, as ToolCall.errorCode records it:
 * - connection_required: the connection is broken (revoked grant, missing credential); the user
 *   must reconnect.
 * - upstream_unavailable: no token right now (provider unreachable, OAuth not configured).
 * - upstream_timeout: the upstream API did not answer in time; a write may or may not have happened.
 * - upstream_error: the upstream API answered with an error.
 */
export type UpstreamFailureCode =
  "connection_required" | "upstream_unavailable" | "upstream_timeout" | "upstream_error";

export interface UpstreamFailure {
  code: UpstreamFailureCode;
  /** Shown to the agent and stored on the ToolCall: never a token or upstream response body. */
  message: string;
}

export interface ConnectorRegistration<TClient = unknown> {
  manifest: ConnectorManifest<TClient>;
  /**
   * The provider whose connection the client runs through: Connection.connectorId is the provider
   * id, and one connection serves every connector of its provider (whichever scopes it granted).
   * Always manifest.connect.provider when the manifest has a connect flow.
   */
  provider: ConnectProvider | (string & NonNullable<unknown>);
  /** CONNECTOR_MODE=real: the upstream API, with a credential from the connection's vault entry. */
  realClient: ClientFactory<TClient>;
  /** CONNECTOR_MODE=fake: an in-process stand-in. Must not read a credential or leave the process. */
  fakeClient: ClientFactory<TClient>;
  /**
   * Maps an error thrown by the client (or while it fetched a token) to the call's failure code.
   * undefined means not an upstream error: the call fails as internal_error.
   */
  upstreamFailure(error: unknown): UpstreamFailure | undefined;
}

/** A registration with its client type erased, as the registry holds it. */
export type RegisteredConnector = ConnectorRegistration<unknown>;

/** Checks a registration's client type against its manifest's actions, then erases it. */
export function defineConnector<TClient>(registration: ConnectorRegistration<TClient>): RegisteredConnector {
  return registration;
}

export interface ConnectorRegistry {
  readonly connectors: readonly RegisteredConnector[];
  /** Every manifest, in registration order. */
  readonly manifests: readonly ConnectorManifest[];
  /** Every action of every connector, in registration then manifest order. */
  readonly actions: readonly AnyActionDefinition[];
  /** The action with this id ("gmail.forward"), if a registered connector has it. */
  findAction(actionId: string): AnyActionDefinition | undefined;
  /** The registration for this connector id ("gmail"), if there is one. */
  connector(connectorId: string): RegisteredConnector | undefined;
  /** The provider whose connections serve this connector (Connection.connectorId), if registered. */
  providerOf(connectorId: string): string | undefined;
  /** Every registered connector of a provider, in registration order. */
  connectorsOf(provider: string): readonly RegisteredConnector[];
}

/**
 * Builds the registry, refusing registrations that would make an id ambiguous: two connectors with
 * one id, two actions with one id or one MCP tool name, an action filed under another connector,
 * or a manifest whose connect flow names a different provider than the registration.
 */
export function createConnectorRegistry(registrations: readonly RegisteredConnector[]): ConnectorRegistry {
  const byConnectorId = new Map<string, RegisteredConnector>();
  const byActionId = new Map<string, AnyActionDefinition>();
  const toolNames = new Set<string>();

  for (const registration of registrations) {
    const { manifest } = registration;
    if (byConnectorId.has(manifest.id)) {
      throw new Error(`Connector ${manifest.id} is registered twice.`);
    }
    if (manifest.connect && manifest.connect.provider !== registration.provider) {
      throw new Error(
        `Connector ${manifest.id} connects through ${manifest.connect.provider} but is registered with ${registration.provider}.`,
      );
    }
    byConnectorId.set(manifest.id, registration);
    for (const action of manifest.actions) {
      if (action.connectorId !== manifest.id) {
        throw new Error(`Action ${action.id} belongs to ${action.connectorId}, not ${manifest.id}.`);
      }
      const toolName = mcpToolName(action);
      if (byActionId.has(action.id) || toolNames.has(toolName)) {
        throw new Error(`Action ${action.id} (MCP tool ${toolName}) is registered twice.`);
      }
      byActionId.set(action.id, action);
      toolNames.add(toolName);
    }
  }

  const connectors = Object.freeze([...registrations]);
  current = Object.freeze({
    connectors,
    manifests: Object.freeze(connectors.map((registration) => registration.manifest)),
    actions: Object.freeze([...byActionId.values()]),
    findAction: (actionId: string) => byActionId.get(actionId),
    connector: (connectorId: string) => byConnectorId.get(connectorId),
    providerOf: (connectorId: string) => byConnectorId.get(connectorId)?.provider,
    connectorsOf: (provider: string) => connectors.filter((registration) => registration.provider === provider),
  });
  return current;
}

let current: ConnectorRegistry | undefined;

/**
 * The registry built last. The gateway builds one, at startup (pipeline/connectors), so this is the
 * one it runs on; a test that builds its own registry in place of it gets that one. For modules the
 * registry's adapters themselves import (the OAuth helper), which cannot import pipeline/connectors
 * without a cycle. Throws before any registry is built.
 */
export function currentConnectorRegistry(): ConnectorRegistry {
  if (!current) throw new Error("No connector registry has been built yet.");
  return current;
}

/** The client factory for a connector: a test override, else the one for CONNECTOR_MODE. */
export function clientFactoryFor(connector: RegisteredConnector, overrides?: ClientFactoryOverrides): ClientFactory {
  const override = overrides?.[connector.manifest.id];
  if (override) return override;
  return getConfig().connectors.mode === "fake" ? connector.fakeClient : connector.realClient;
}
