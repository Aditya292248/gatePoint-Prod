// The connectors a gateway runs, in the order the dashboard lists them. Wiring a connector into the
// gateway is one entry here: its manifest carries everything the gateway, the MCP tool list, the
// permission grid, consent, approvals and the Activity page need (see the README's "Adding a
// connector"). A connector folder that is exported from index.ts but not listed here is a package
// only: it is built and runs the conformance suite, and no gateway exposes it.
import { calendarConnector } from "./calendar/manifest.js";
import { driveConnector } from "./drive/manifest.js";
import { dropboxConnector } from "./dropbox/manifest.js";
import { githubConnector } from "./github/manifest.js";
import { gmailConnector } from "./gmail/manifest.js";
import { hubspotConnector } from "./hubspot/manifest.js";
import { jiraConnector } from "./jira/manifest.js";
import { linearConnector } from "./linear/manifest.js";
import { notionConnector } from "./notion/manifest.js";
import { outlookCalendarConnector } from "./outlook-calendar/manifest.js";
import { outlookMailConnector } from "./outlook-mail/manifest.js";
import { sheetsConnector } from "./sheets/manifest.js";
import { slackConnector } from "./slack/manifest.js";
import { supabaseConnector } from "./supabase/manifest.js";
import type { ConnectorManifest } from "./types.js";

export const CONNECTORS: readonly ConnectorManifest[] = Object.freeze([
  gmailConnector,
  githubConnector,
  calendarConnector,
  driveConnector,
  sheetsConnector,
  outlookMailConnector,
  outlookCalendarConnector,
  slackConnector,
  notionConnector,
  linearConnector,
  jiraConnector,
  dropboxConnector,
  hubspotConnector,
  supabaseConnector,
]);
