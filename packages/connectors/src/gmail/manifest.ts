import type { ConnectorManifest } from "../types.js";
import { createDraft, forward, getMessage, searchMessages } from "./actions.js";
import type { GmailClient } from "./client.js";
import { FakeGmailClient } from "./fake.js";
import { demoMailbox } from "./seed.js";

export const gmailConnector: ConnectorManifest<GmailClient> = {
  id: "gmail",
  name: "Gmail",
  actions: [searchMessages, getMessage, createDraft, forward],
  description:
    "Agents can search and read email, write drafts and forward messages, with every request going through your rules.",
  verbLabels: { read: "Read email", create: "Create draft", send: "Forward email" },
  connect: { provider: "google", path: "/v1/connections/google/start" },
  icon: "mail",
  untrustedContent: "emails",
  fake: () => new FakeGmailClient({ messages: demoMailbox() }),
};
