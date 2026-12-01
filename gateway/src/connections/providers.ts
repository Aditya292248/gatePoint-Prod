// Whether this gateway can run a provider's "Connect account" flow, for the dashboard to show or
// hide the button per connector (GET /v1/dashboard/rules → connectors[].connect.available).
import type { ConnectProvider } from "@gatepoint/connectors";

import { getConfig, type Config } from "../config";

export interface ConnectProviderEntry {
  /** The provider's client (OAuth client, app credentials) is configured on this gateway. */
  configured(config: Config): boolean;
}

/**
 * One entry per provider a connector can connect through. Partial on purpose: a provider added to
 * ConnectProvider before its entry here is listed as unavailable rather than breaking the build.
 */
export const CONNECT_PROVIDER_REGISTRY: Readonly<Partial<Record<ConnectProvider, ConnectProviderEntry>>> = {
  google: { configured: (config) => Boolean(config.google) },
};

/** The provider's client is configured, and the vault has a key to store the sign-in with. */
export function connectAvailable(provider: ConnectProvider): boolean {
  const config = getConfig();
  const entry = CONNECT_PROVIDER_REGISTRY[provider];
  return Boolean(entry?.configured(config)) && config.vault.configured;
}
