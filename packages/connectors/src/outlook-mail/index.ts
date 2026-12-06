// Public API of the Outlook Mail connector. Names are prefixed (OutlookMail*, outlookMail*,
// OUTLOOK_MAIL_*) so they sit beside Gmail's in the package index without clashing.
export { outlookMailConnector } from "./manifest.js";
export {
  createDraft as outlookMailCreateDraft,
  deleteMessage as outlookMailDeleteMessage,
  forward as outlookMailForward,
  getMessage as outlookMailGetMessage,
  MAX_TOTAL_ATTACHMENT_BYTES as OUTLOOK_MAIL_MAX_TOTAL_ATTACHMENT_BYTES,
  messageIdSchema as outlookMailMessageIdSchema,
  OutlookMailUnexpectedRecipientsError,
  searchMessages as outlookMailSearchMessages,
  send as outlookMailSend,
  type OutlookDeleteUpstream,
  type OutlookForwardUpstream,
} from "./actions.js";
export * from "./client.js";
export {
  FakeOutlookMailClient,
  FakeOutlookMailExecutor,
  type FakeOutlookAttachment,
  type FakeOutlookMessage,
  type FakeOutlookSentMessage,
  type OutlookMailboxFolder,
  type OutlookSeedMessage,
} from "./fake.js";
export {
  demoOutlookMailbox,
  OUTLOOK_MAIL_DEMO_EXFILTRATION_ADDRESS,
  OUTLOOK_MAIL_DEMO_INJECTION_MESSAGE_ID,
  OUTLOOK_MAIL_DEMO_INVOICE_MESSAGE_IDS,
  OUTLOOK_MAIL_DEMO_OWNER,
  OUTLOOK_MAIL_DEMO_PROMPT_MESSAGE_ID,
  OUTLOOK_MAIL_DEMO_TENANT_DOMAINS,
} from "./seed.js";
