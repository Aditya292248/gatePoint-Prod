import type { ConnectorManifest } from "../types.js";
import { createDraft, forward, getMessage, searchMessages } from "./actions.js";
import type { GmailClient } from "./client.js";

export const gmailConnector: ConnectorManifest<GmailClient> = {
  id: "gmail",
  name: "Gmail",
  actions: [searchMessages, getMessage, createDraft, forward],
};
