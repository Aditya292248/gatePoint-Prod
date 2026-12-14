/**
 * The registration of a connector that brings its own clients in its manifest (manifest.fake and
 * manifest.client, see @gatepoint/connectors): nothing connector-specific is written in the gateway.
 *
 * - real: manifest.client.create, with tokens from its provider's entry (connections/providers.ts).
 *   A 401 refreshes the token and retries the request once: the upstream refused the token before
 *   doing anything, so even a write is safe to repeat. A second 401 means reconnect.
 * - fake: manifest.fake(), one per connection for the life of the process, so the agent's writes
 *   stay visible to its next call.
 * - errors: the provider's token errors first, then the client's own (manifest.client.errorKind).
 */
import type { ConnectorManifest, UpstreamErrorKind } from "@gatepoint/connectors";

import { getConfig } from "../../config";
import { providerEntry } from "../../connections/providers";
import type { Logger } from "../../lib/logger";
import { prisma } from "../../prisma";
import {
  defineConnector,
  type ConnectionRef,
  type RegisteredConnector,
  type UpstreamFailure,
  type UpstreamFailureCode,
} from "../connectorRegistry";

const FAILURE_CODES: Record<UpstreamErrorKind, UpstreamFailureCode> = {
  unauthorized: "connection_required",
  timeout: "upstream_timeout",
  rate_limited: "upstream_error",
  network: "upstream_error",
  http: "upstream_error",
};

/** `client` with every method retried once after an unauthorized error, with a fresh token. */
export function retryOnceOnUnauthorized<TClient extends object>(
  client: TClient,
  isUnauthorized: (error: unknown) => boolean,
  onUnauthorized: () => void,
): TClient {
  return new Proxy(client, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      const method = value as (...args: unknown[]) => Promise<unknown>;
      return async (...args: unknown[]) => {
        try {
          return await method.apply(target, args);
        } catch (error) {
          if (!isUnauthorized(error)) throw error;
          onUnauthorized();
          return method.apply(target, args);
        }
      };
    },
  });
}

// One fake per connector and connection, for the life of the process.
const fakes = new Map<string, unknown>();

const fakeKey = (connectorId: string, ref: ConnectionRef) => `${connectorId}|${ref.tenantId}|${ref.connectionId}`;

/** Forgets every kit connector's fakes (tests). */
export function resetKitFakes(): void {
  fakes.clear();
}

/** The fake behind a connection, if it was created. */
export function existingKitFake(connectorId: string, ref: ConnectionRef): unknown {
  return fakes.get(fakeKey(connectorId, ref));
}

/** The registration for a manifest with a connect flow, a fake and a client kit. Throws otherwise. */
export function kitRegistration(manifest: ConnectorManifest): RegisteredConnector {
  const { connect, fake, client } = manifest;
  if (!connect) throw new Error(`Connector ${manifest.id} has no connect flow, so no connection can serve it.`);
  if (!fake || !client) {
    throw new Error(`Connector ${manifest.id} needs manifest.fake and manifest.client, or a gateway adapter.`);
  }
  const provider = connect.provider;
  // The provider's settings from this gateway's configuration (an API address, limits), if it has any.
  const settings = () => providerEntry(provider)?.clientSettings?.(getConfig());

  return defineConnector({
    manifest,
    provider,
    realClient: (ref: ConnectionRef, log: Logger) => {
      const accessToken = providerEntry(provider)?.accessToken;
      if (!accessToken) throw new Error(`Provider ${provider} cannot hand out access tokens for ${manifest.id}.`);
      let forceRefresh = false;
      const clientSettings = settings();
      const upstream = client.create({
        ...(clientSettings ? { settings: clientSettings } : {}),
        async getAccessToken(options) {
          const token = await accessToken(ref, { log, forceRefresh: forceRefresh || options?.forceRefresh });
          forceRefresh = false;
          return token;
        },
        async accountId() {
          const connection = await prisma.connection.findFirstOrThrow({
            where: { id: ref.connectionId, tenantId: ref.tenantId },
            select: { externalAccountId: true },
          });
          return connection.externalAccountId;
        },
      });
      return retryOnceOnUnauthorized(
        upstream as object,
        (error) => client.errorKind(error) === "unauthorized",
        () => {
          forceRefresh = true;
        },
      );
    },
    fakeClient: (ref: ConnectionRef) => {
      const key = fakeKey(manifest.id, ref);
      if (!fakes.has(key)) fakes.set(key, fake(settings()));
      return fakes.get(key);
    },
    upstreamFailure: (error: unknown): UpstreamFailure | undefined => {
      const fromProvider = providerEntry(provider)?.connectionFailure?.(error);
      if (fromProvider) return fromProvider;
      const kind = client.errorKind(error);
      if (!kind) return undefined;
      if (kind === "unauthorized") {
        return {
          code: "connection_required",
          message: `${manifest.name} rejected the connection's token; reconnect ${manifest.name}.`,
        };
      }
      return {
        code: FAILURE_CODES[kind],
        message: error instanceof Error ? error.message : `${manifest.name} answered with an error.`,
      };
    },
  });
}
