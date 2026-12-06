// An in-memory Outlook mailbox for tests, CI and the offline demo. FakeOutlookMailClient implements
// OutlookMailClient over seeded messages and records everything sent; FakeOutlookMailExecutor runs the
// Outlook Mail actions against it. Ids behave like Graph's immutable ids: a message keeps its id when
// it moves folder.
import { htmlToText } from "../gmail/mime.js";
import { parseMailbox } from "../gmail/recipients.js";
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  OutlookMailApiError,
  type OutlookAttachmentInfo,
  type OutlookEmailAddress,
  type OutlookFolder,
  type OutlookMailClient,
  type OutlookMessage,
  type OutlookMessageSummary,
  type OutlookNewMessage,
} from "./client.js";
import { outlookMailConnector } from "./manifest.js";
import { demoOutlookMailbox, OUTLOOK_MAIL_DEMO_OWNER, OUTLOOK_MAIL_DEMO_TENANT_DOMAINS } from "./seed.js";

export type OutlookMailboxFolder = Exclude<OutlookFolder, "all">;

export interface OutlookSeedMessage {
  id?: string;
  conversationId?: string;
  // Defaults to "inbox".
  folder?: OutlookMailboxFolder;
  // "Name <address>" or a bare address.
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  receivedDateTime: string | Date;
  // The plain-text body, also used for the preview.
  text: string;
  // When set, the stored body is HTML (Graph returns it as text when asked).
  html?: string;
  attachments?: { name: string; contentType: string; content: string | Uint8Array; isInline?: boolean }[];
  isRead?: boolean;
}

export interface FakeOutlookAttachment extends OutlookAttachmentInfo {
  content: Buffer;
}

export interface FakeOutlookMessage {
  id: string;
  conversationId: string;
  folder: OutlookMailboxFolder;
  subject: string;
  from: OutlookEmailAddress | null;
  toRecipients: OutlookEmailAddress[];
  ccRecipients: OutlookEmailAddress[];
  bccRecipients: OutlookEmailAddress[];
  receivedDateTime: string;
  body: { contentType: "text" | "html"; content: string };
  isRead: boolean;
  isDraft: boolean;
  attachments: FakeOutlookAttachment[];
}

// A message that left the mailbox, as the fake sent it.
export interface FakeOutlookSentMessage {
  id: string;
  // "sendMail" for outlook_mail.send; "draft" when a draft was sent (a forward, for example).
  via: "sendMail" | "draft";
  // The message a forward draft was created from.
  forwardedFrom?: string;
  subject: string;
  toRecipients: OutlookEmailAddress[];
  ccRecipients: OutlookEmailAddress[];
  bccRecipients: OutlookEmailAddress[];
  text: string;
  attachments: FakeOutlookAttachment[];
}

function addressOf(recipient: string): OutlookEmailAddress {
  const mailbox = parseMailbox(recipient);
  if (!mailbox) throw new Error(`Invalid seed address: ${recipient}`);
  return { ...(mailbox.name ? { name: mailbox.name } : {}), address: mailbox.address };
}

function formatAddress(address: OutlookEmailAddress | null): string {
  if (!address) return "";
  return address.name ? `${address.name} <${address.address}>` : address.address;
}

function textOf(message: FakeOutlookMessage): string {
  return message.body.contentType === "html" ? htmlToText(message.body.content) : message.body.content;
}

function notFound(id: string): OutlookMailApiError {
  return new OutlookMailApiError(404, `The specified object was not found in the store. (${id})`, {
    code: "ErrorItemNotFound",
  });
}

// Splits a KQL query into terms, keeping "quoted phrases" together, and drops AND.
function queryTerms(query: string): string[] {
  return [...query.matchAll(/(-?(?:[a-z]+:)?"[^"]*"|\S+)/gi)]
    .map((m) => m[1].replace(/"/g, ""))
    .filter((term) => term.toUpperCase() !== "AND");
}

// A small subset of Outlook's KQL: from:, to:, cc:, bcc:, participants:, subject:, body:, attachment:,
// hasAttachments:true|false, isRead:true|false, "-term" or NOT term to negate, and bare words matched
// against headers, body and attachment names. Case-insensitive; terms are ANDed.
function matches(message: FakeOutlookMessage, query: string): boolean {
  const list = (addresses: readonly OutlookEmailAddress[]) => addresses.map(formatAddress).join("\n").toLowerCase();
  const from = formatAddress(message.from).toLowerCase();
  const to = list(message.toRecipients);
  const cc = list(message.ccRecipients);
  const bcc = list(message.bccRecipients);
  const body = textOf(message).toLowerCase();
  const attachmentNames = message.attachments.map((a) => a.name.toLowerCase()).join("\n");
  const everything = [from, to, cc, message.subject.toLowerCase(), body, attachmentNames].join("\n");

  const terms = queryTerms(query);
  let negateNext = false;
  return terms.every((rawTerm) => {
    if (rawTerm.toUpperCase() === "NOT") {
      negateNext = true;
      return true;
    }
    const negate = negateNext || rawTerm.startsWith("-");
    negateNext = false;
    const term = (rawTerm.startsWith("-") ? rawTerm.slice(1) : rawTerm).toLowerCase();
    const colon = term.indexOf(":");
    const op = colon > 0 ? term.slice(0, colon) : "";
    const value = colon > 0 ? term.slice(colon + 1) : term;
    let hit: boolean;
    switch (op) {
      case "from":
        hit = from.includes(value);
        break;
      case "to":
        hit = to.includes(value);
        break;
      case "cc":
        hit = cc.includes(value);
        break;
      case "bcc":
        hit = bcc.includes(value);
        break;
      case "participants":
        hit = [from, to, cc, bcc].join("\n").includes(value);
        break;
      case "subject":
        hit = message.subject.toLowerCase().includes(value);
        break;
      case "body":
        hit = body.includes(value);
        break;
      case "attachment":
        hit = attachmentNames.includes(value);
        break;
      case "hasattachments":
        hit = (message.attachments.some((a) => !a.isInline) ? "true" : "false") === value;
        break;
      case "isread":
        hit = (message.isRead ? "true" : "false") === value;
        break;
      default:
        hit = everything.includes(term);
    }
    return negate ? !hit : hit;
  });
}

export class FakeOutlookMailClient implements OutlookMailClient {
  readonly owner: OutlookEmailAddress;
  private readonly messages = new Map<string, FakeOutlookMessage>();
  private readonly sentMessages: FakeOutlookSentMessage[] = [];
  private readonly forwardSources = new Map<string, string>();
  private nextId = 1;
  // Overridable clock, so drafts and sent mail get predictable dates in tests.
  now: () => Date = () => new Date();

  constructor(options: { owner?: string; messages?: OutlookSeedMessage[] } = {}) {
    this.owner = addressOf(options.owner ?? OUTLOOK_MAIL_DEMO_OWNER);
    if (options.messages) this.seed(options.messages);
  }

  private newId(prefix: string): string {
    return `${prefix}${(this.nextId++).toString(16).padStart(6, "0")}`;
  }

  // Adds messages to the mailbox. Returns their ids.
  seed(messages: readonly OutlookSeedMessage[]): string[] {
    return messages.map((seed) => {
      const id = seed.id ?? this.newId("AAMkSeed");
      if (this.messages.has(id)) throw new Error(`Duplicate seed message id: ${id}`);
      this.messages.set(id, {
        id,
        conversationId: seed.conversationId ?? `conv-${id}`,
        folder: seed.folder ?? "inbox",
        subject: seed.subject,
        from: addressOf(seed.from),
        toRecipients: seed.to.map(addressOf),
        ccRecipients: (seed.cc ?? []).map(addressOf),
        bccRecipients: (seed.bcc ?? []).map(addressOf),
        receivedDateTime: new Date(seed.receivedDateTime).toISOString(),
        body: seed.html ? { contentType: "html", content: seed.html } : { contentType: "text", content: seed.text },
        isRead: seed.isRead ?? false,
        isDraft: false,
        attachments: (seed.attachments ?? []).map((a) => {
          const content = typeof a.content === "string" ? Buffer.from(a.content, "utf8") : Buffer.from(a.content);
          return {
            id: this.newId("att"),
            name: a.name,
            contentType: a.contentType,
            size: content.length,
            isInline: a.isInline ?? false,
            content,
          };
        }),
      });
      return id;
    });
  }

  // Every message that left the mailbox, oldest first.
  get sent(): readonly FakeOutlookSentMessage[] {
    return [...this.sentMessages];
  }

  // Every message in a folder, newest first.
  folder(folder: OutlookMailboxFolder): readonly FakeOutlookMessage[] {
    return this.sorted().filter((m) => m.folder === folder);
  }

  message(id: string): FakeOutlookMessage | undefined {
    return this.messages.get(id);
  }

  private require(id: string): FakeOutlookMessage {
    const message = this.messages.get(id);
    if (!message) throw notFound(id);
    return message;
  }

  private sorted(): FakeOutlookMessage[] {
    return [...this.messages.values()].sort((a, b) => b.receivedDateTime.localeCompare(a.receivedDateTime));
  }

  private summary(message: FakeOutlookMessage): OutlookMessageSummary {
    return {
      id: message.id,
      conversationId: message.conversationId,
      subject: message.subject,
      from: message.from ? { ...message.from } : null,
      toRecipients: message.toRecipients.map((r) => ({ ...r })),
      receivedDateTime: message.receivedDateTime,
      bodyPreview: textOf(message).replace(/\s+/g, " ").trim().slice(0, 255),
      // Graph's hasAttachments ignores inline attachments.
      hasAttachments: message.attachments.some((a) => !a.isInline),
      isRead: message.isRead,
      isDraft: message.isDraft,
    };
  }

  private full(message: FakeOutlookMessage): OutlookMessage {
    return {
      ...this.summary(message),
      ccRecipients: message.ccRecipients.map((r) => ({ ...r })),
      bccRecipients: message.bccRecipients.map((r) => ({ ...r })),
      // As Graph answers with Prefer: outlook.body-content-type="text".
      body: { contentType: "text", content: textOf(message) },
    };
  }

  private recordSent(message: FakeOutlookMessage, via: FakeOutlookSentMessage["via"]): void {
    const forwardedFrom = this.forwardSources.get(message.id);
    this.sentMessages.push({
      id: message.id,
      via,
      ...(forwardedFrom ? { forwardedFrom } : {}),
      subject: message.subject,
      toRecipients: message.toRecipients.map((r) => ({ ...r })),
      ccRecipients: message.ccRecipients.map((r) => ({ ...r })),
      bccRecipients: message.bccRecipients.map((r) => ({ ...r })),
      text: textOf(message),
      attachments: message.attachments.map((a) => ({ ...a, content: Buffer.from(a.content) })),
    });
  }

  private requireRecipients(message: { toRecipients: unknown[]; ccRecipients: unknown[]; bccRecipients: unknown[] }) {
    if (message.toRecipients.length + message.ccRecipients.length + message.bccRecipients.length === 0) {
      throw new OutlookMailApiError(400, "At least one recipient is required.", { code: "ErrorInvalidRecipients" });
    }
  }

  private fromNew(message: OutlookNewMessage, folder: OutlookMailboxFolder, isDraft: boolean): FakeOutlookMessage {
    const id = this.newId("AAMkFake");
    const stored: FakeOutlookMessage = {
      id,
      conversationId: `conv-${id}`,
      folder,
      subject: message.subject,
      from: { ...this.owner },
      toRecipients: message.toRecipients.map((r) => ({ ...r })),
      ccRecipients: message.ccRecipients.map((r) => ({ ...r })),
      bccRecipients: message.bccRecipients.map((r) => ({ ...r })),
      receivedDateTime: this.now().toISOString(),
      body: { contentType: "text", content: message.body },
      isRead: true,
      isDraft,
      attachments: message.attachments.map((a) => {
        const content = Buffer.from(a.contentBase64, "base64");
        return {
          id: this.newId("att"),
          name: a.name,
          contentType: a.contentType,
          size: content.length,
          isInline: false,
          content,
        };
      }),
    };
    this.messages.set(id, stored);
    return stored;
  }

  async listMessages(params: { folder: OutlookFolder; search?: string; top: number; pageToken?: string }) {
    const all = this.sorted()
      .filter((m) => params.folder === "all" || m.folder === params.folder)
      .filter((m) => matches(m, params.search ?? ""));
    const start = params.pageToken ? Number(params.pageToken) : 0;
    if (!Number.isInteger(start) || start < 0) {
      throw new OutlookMailApiError(400, "Invalid pageToken", { code: "InvalidPageToken" });
    }
    const page = all.slice(start, start + params.top);
    const next = start + page.length;
    return {
      messages: page.map((m) => this.summary(m)),
      ...(next < all.length ? { nextPageToken: String(next) } : {}),
    };
  }

  async getMessage(id: string) {
    return this.full(this.require(id));
  }

  async listAttachments(messageId: string) {
    return this.require(messageId).attachments.map(({ id, name, contentType, size, isInline }) => ({
      id,
      name,
      contentType,
      size,
      isInline,
    }));
  }

  async createDraft(message: OutlookNewMessage) {
    return this.full(this.fromNew(message, "drafts", true));
  }

  async sendMail(message: OutlookNewMessage) {
    this.requireRecipients(message);
    this.recordSent(this.fromNew(message, "sentitems", false), "sendMail");
  }

  async createForward(
    messageId: string,
    params: {
      comment: string;
      toRecipients: OutlookEmailAddress[];
      ccRecipients: OutlookEmailAddress[];
      bccRecipients: OutlookEmailAddress[];
    },
  ) {
    const original = this.require(messageId);
    const quoted = [
      "________________________________",
      `From: ${formatAddress(original.from)}`,
      `Sent: ${original.receivedDateTime}`,
      `To: ${original.toRecipients.map(formatAddress).join("; ")}`,
      ...(original.ccRecipients.length > 0 ? [`Cc: ${original.ccRecipients.map(formatAddress).join("; ")}`] : []),
      `Subject: ${original.subject}`,
      "",
      textOf(original),
    ].join("\n");
    const draft = this.fromNew(
      {
        subject: /^\s*(fw|fwd)\s*:/i.test(original.subject) ? original.subject : `FW: ${original.subject}`,
        body: params.comment ? `${params.comment}\n\n${quoted}` : quoted,
        toRecipients: params.toRecipients,
        ccRecipients: params.ccRecipients,
        bccRecipients: params.bccRecipients,
        attachments: [],
      },
      "drafts",
      true,
    );
    draft.conversationId = original.conversationId;
    draft.attachments = original.attachments.map((a) => ({
      ...a,
      id: this.newId("att"),
      content: Buffer.from(a.content),
    }));
    this.forwardSources.set(draft.id, original.id);
    return this.full(draft);
  }

  async sendDraft(messageId: string) {
    const draft = this.require(messageId);
    if (!draft.isDraft)
      throw new OutlookMailApiError(400, "Only a draft can be sent.", { code: "ErrorInvalidOperation" });
    this.requireRecipients(draft);
    draft.isDraft = false;
    draft.folder = "sentitems";
    draft.receivedDateTime = this.now().toISOString();
    this.recordSent(draft, "draft");
  }

  async moveMessage(messageId: string, destinationId: "deleteditems") {
    const message = this.require(messageId);
    message.folder = destinationId;
    return { id: message.id };
  }

  async deleteMessage(messageId: string) {
    this.require(messageId).folder = "deleteditems";
  }
}

// Runs Outlook Mail actions against a FakeOutlookMailClient: validate arguments, look up and derive
// facts, execute. There is no policy step; the gateway's pipeline adds that between derive and execute.
export class FakeOutlookMailExecutor {
  readonly client: FakeOutlookMailClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: {
      client?: FakeOutlookMailClient;
      seed?: OutlookSeedMessage[];
      tenantVerifiedDomains?: readonly string[];
    } = {},
  ) {
    this.client = options.client ?? new FakeOutlookMailClient();
    if (options.seed) this.client.seed(options.seed);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? OUTLOOK_MAIL_DEMO_TENANT_DOMAINS;
  }

  // An executor over the demo mailbox, including the prompt-injection invoice.
  static demo(): FakeOutlookMailExecutor {
    return new FakeOutlookMailExecutor({ seed: demoOutlookMailbox() });
  }

  context(): ActionContext<OutlookMailClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = outlookMailConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Outlook Mail action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
