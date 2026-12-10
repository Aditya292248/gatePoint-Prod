import { apiErrorKind, type ConnectorManifest } from "../types.js";
import { createDraft, deleteMessage, forward, getMessage, searchMessages, send } from "./actions.js";
import { createOutlookMailClient, OutlookMailApiError, type OutlookMailClient } from "./client.js";
import { FakeOutlookMailClient } from "./fake.js";
import { demoOutlookMailbox } from "./seed.js";

export const outlookMailConnector: ConnectorManifest<OutlookMailClient> = {
  id: "outlook_mail",
  name: "Outlook Mail",
  actions: [searchMessages, getMessage, createDraft, forward, send, deleteMessage],
  description:
    "Agents can search and read Outlook email, write drafts, send and forward messages and delete email, with every request going through your rules.",
  verbLabels: { read: "Read email", create: "Create draft", send: "Send and forward", delete: "Delete email" },
  connect: { provider: "microsoft", path: "/v1/connections/microsoft/start" },
  icon: "mail",
  untrustedContent: "emails",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: () => new FakeOutlookMailClient({ messages: demoOutlookMailbox() }),
  client: {
    create: ({ getAccessToken }) => createOutlookMailClient({ getAccessToken: () => getAccessToken() }),
    errorKind: apiErrorKind(OutlookMailApiError),
  },
};
