export { gmailConnector } from "./manifest.js";
export { createDraft, forward, getMessage, searchMessages } from "./actions.js";
export { GMAIL_SCOPES, type GmailMessageRef, type GmailClient, GmailApiError } from "./client.js";
export { FakeGmailClient, FakeGmailExecutor } from "./fake.js";
export { type Mailbox } from "./recipients.js";
export {
  DEMO_EXFILTRATION_ADDRESS,
  DEMO_INJECTION_MESSAGE_ID,
  DEMO_INVOICE_MESSAGE_IDS,
  DEMO_MAILBOX_OWNER,
  DEMO_PROMPT_MESSAGE_ID,
  DEMO_TENANT_DOMAINS,
  demoMailbox,
} from "./seed.js";
