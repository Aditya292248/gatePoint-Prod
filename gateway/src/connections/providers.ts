// Whether this gateway can run a provider's "Connect account" flow, for the dashboard to show or
// hide the button per connector (GET /v1/dashboard/rules → connectors[].connect.available).
import type { ConnectProvider } from "@gatepoint/connectors";

import { getConfig } from "../config";

/** The provider's OAuth client is configured, and the vault has a key to store the sign-in with. */
export function connectAvailable(provider: ConnectProvider): boolean {
  const config = getConfig();
  switch (provider) {
    case "google":
      return Boolean(config.google) && config.vault.configured;
    case "github":
      // Fake mode stores a demo connection with no credential, so it needs no vault key.
      return Boolean(config.github) && (config.github?.mode === "fake" || config.vault.configured);
    default:
      return false;
  }
}
