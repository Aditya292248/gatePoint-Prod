// The connectors a gateway runs, in the order the dashboard lists them. Wiring a connector into the
// gateway is one entry here: its manifest carries everything the gateway, the MCP tool list, the
// permission grid, consent, approvals and the Activity page need (see the README's "Adding a
// connector"). A connector folder that is exported from index.ts but not listed here is a package
// only: it is built and runs the conformance suite, and no gateway exposes it.
import { dropboxConnector } from "./dropbox/manifest.js";
import { githubConnector } from "./github/manifest.js";
import { gmailConnector } from "./gmail/manifest.js";
import { jiraConnector } from "./jira/manifest.js";
import { slackConnector } from "./slack/manifest.js";
import { hubspotConnector } from "./hubspot/manifest.js";
import type { ConnectorManifest } from "./types.js";

export const CONNECTORS: readonly ConnectorManifest[] = Object.freeze([
  gmailConnector,
  githubConnector,
  slackConnector,
  jiraConnector,
  dropboxConnector,
  hubspotConnector,
]);
