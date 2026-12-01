// The connectors this gateway runs. To add one, write its registration next to gmail.ts
// (defineConnector: manifest, provider, real and fake client, error mapping) and list it here.
import { createConnectorRegistry } from "../connectorRegistry";
import { githubRegistration } from "./github";
import { gmailRegistration } from "./gmail";

export const connectorRegistry = createConnectorRegistry([gmailRegistration, githubRegistration]);
