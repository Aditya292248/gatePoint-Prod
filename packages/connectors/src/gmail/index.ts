export { gmailConnector } from "./manifest.js";
export { createDraft, forward, getMessage, searchMessages } from "./actions.js";
export * from "./client.js";
export {
  FakeGmailClient,
  FakeGmailExecutor,
  type FakeMailboxMessage,
  type FakeRecordedMessage,
  type SeedMessage,
} from "./fake.js";
export { parseEmail, type ParsedAttachment, type ParsedEmail } from "./mime.js";
export { parseMailbox, recipientFacts, type Mailbox, type RecipientFacts } from "./recipients.js";
export {
  DEMO_EXFILTRATION_ADDRESS,
  DEMO_INJECTION_MESSAGE_ID,
  DEMO_INVOICE_MESSAGE_IDS,
  DEMO_MAILBOX_OWNER,
  DEMO_PROMPT_MESSAGE_ID,
  DEMO_TENANT_DOMAINS,
  demoMailbox,
} from "./seed.js";
