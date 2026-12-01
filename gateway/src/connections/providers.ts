// Whether this gateway can run a provider's "Connect account" flow, for the dashboard to show or
// hide the button per connector (GET /v1/dashboard/rules → connectors[].connect.available).
import type { ConnectProvider } from "@gatepoint/connectors";

import { getConfig, type Config } from "../config";

export interface ConnectProviderEntry {
  /** The provider's client (OAuth client, app credentials) is configured on this gateway. */
  configured(config: Config): boolean;
  /**
   * Whether connecting stores a credential in the vault, so it needs a vault key. Default true.
   * GitHub in CONNECTOR_MODE=fake stores a demo connection with no credential.
   */
  needsVault?(config: Config): boolean;
}

/**
 * One entry per provider a connector can connect through. Partial on purpose: a provider added to
 * ConnectProvider before its entry here is listed as unavailable rather than breaking the build.
 */
export const CONNECT_PROVIDER_REGISTRY: Readonly<Partial<Record<ConnectProvider, ConnectProviderEntry>>> = {
  google: { configured: (config) => Boolean(config.google) },
  github: {
    configured: (config) => Boolean(config.github),
    needsVault: (config) => config.github?.mode !== "fake",
  },
};

/** The provider's client is configured, and (when it stores one) the vault has a key for the sign-in. */
export function connectAvailable(provider: ConnectProvider): boolean {
  const config = getConfig();
  const entry = CONNECT_PROVIDER_REGISTRY[provider];
  if (!entry?.configured(config)) return false;
  return entry.needsVault?.(config) === false || config.vault.configured;
}
