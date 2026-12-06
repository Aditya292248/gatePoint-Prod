// The connectors this gateway runs: every manifest in @gatepoint/connectors' CONNECTORS list, in that
// order. A connector whose manifest brings its clients (manifest.fake and manifest.client) is
// registered from the manifest alone (kit.ts), so wiring one is a line in that list and nothing here.
// Gmail and GitHub predate the kit: their real clients are gateway adapters (gmail.ts, github.ts),
// used in place of the kit for their manifests.
import { CONNECTORS, type ConnectorManifest } from "@gatepoint/connectors";

import { createConnectorRegistry, type RegisteredConnector } from "../connectorRegistry";
import { githubRegistration } from "./github";
import { gmailRegistration } from "./gmail";
import { kitRegistration } from "./kit";

const ADAPTERS: readonly RegisteredConnector[] = [gmailRegistration, githubRegistration];

/** One registration per manifest: its adapter when the gateway has one, else the manifest's own kit. */
export function registrationsFor(
  manifests: readonly ConnectorManifest[],
  adapters: readonly RegisteredConnector[] = ADAPTERS,
): RegisteredConnector[] {
  return manifests.map(
    (manifest) => adapters.find((adapter) => adapter.manifest.id === manifest.id) ?? kitRegistration(manifest),
  );
}

export const connectorRegistry = createConnectorRegistry(registrationsFor(CONNECTORS));
