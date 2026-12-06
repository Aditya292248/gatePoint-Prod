import type { ConnectorManifest } from "../types.js";
import { createDraft, deleteMessage, forward, getMessage, searchMessages, send } from "./actions.js";
import type { OutlookMailClient } from "./client.js";

export const outlookMailConnector: ConnectorManifest<OutlookMailClient> = {
  id: "outlook_mail",
  name: "Outlook Mail",
  actions: [searchMessages, getMessage, createDraft, forward, send, deleteMessage],
  description:
    "Agents can search and read Outlook email, write drafts, send and forward messages and delete email, with every request going through your rules.",
  verbLabels: { read: "Read email", create: "Create draft", send: "Send and forward", delete: "Delete email" },
  connect: { provider: "microsoft", path: "/v1/connections/microsoft/start" },
};
