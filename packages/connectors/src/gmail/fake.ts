// An in-memory Gmail for tests, CI and the offline demo. FakeGmailClient implements GmailClient over
// a seeded mailbox and records every draft and sent message; FakeGmailExecutor runs the Gmail actions
// against it.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import { decodeBase64Url, encodeBase64Url, GmailApiError, type GmailClient, type GmailMessageRef } from "./client.js";
import { gmailConnector } from "./manifest.js";
import { buildEmail, decodeBody, encodeAttachment, parseEmail, type ParsedEmail } from "./mime.js";
import { parseMailbox, type Mailbox } from "./recipients.js";
import { DEMO_MAILBOX_OWNER, DEMO_TENANT_DOMAINS, demoMailbox } from "./seed.js";

export interface SeedMessage {
  id?: string;
  threadId?: string;
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  date: string | Date;
  text: string;
  html?: string;
  attachments?: { filename: string; mimeType: string; content: string | Uint8Array }[];
  // Defaults to ["INBOX"].
  labelIds?: string[];
}

export interface FakeMailboxMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: number;
  // base64url RFC 822, as Gmail returns it with format=raw.
  raw: string;
  email: ParsedEmail;
}

// A sent message or draft, as the fake received it, with attachments decoded for assertions.
export interface FakeRecordedMessage extends FakeMailboxMessage {
  attachments: { filename: string; mimeType: string; content: Buffer }[];
}

function mailboxOf(recipient: string): Mailbox {
  const mailbox = parseMailbox(recipient);
  if (!mailbox) throw new Error(`Invalid seed address: ${recipient}`);
  return mailbox;
}

function snippetOf(email: ParsedEmail): string {
  return (email.text ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
}

// Splits a Gmail query into terms, keeping "quoted phrases" together.
function queryTerms(query: string): string[] {
  return [...query.matchAll(/(-?(?:[a-z_]+:)?"[^"]*"|\S+)/gi)].map((m) => m[1].replace(/"/g, ""));
}

// A small subset of Gmail search: from:, to:, cc:, subject:, label:, in:, is:unread, has:attachment,
// a leading "-" to negate, and bare words matched against headers and body. Case-insensitive.
function matches(message: FakeMailboxMessage, query: string): boolean {
  const { email } = message;
  const labels = message.labelIds.map((l) => l.toLowerCase());
  const everything = [email.from, email.to, email.cc, email.subject, email.text ?? "", email.html ?? ""]
    .join("\n")
    .toLowerCase();

  return queryTerms(query).every((rawTerm) => {
    const negate = rawTerm.startsWith("-");
    const term = (negate ? rawTerm.slice(1) : rawTerm).toLowerCase();
    const colon = term.indexOf(":");
    const op = colon > 0 ? term.slice(0, colon) : "";
    const value = colon > 0 ? term.slice(colon + 1) : term;
    let hit: boolean;
    switch (op) {
      case "from":
        hit = email.from.toLowerCase().includes(value);
        break;
      case "to":
        hit = `${email.to}\n${email.cc}\n${email.bcc}`.toLowerCase().includes(value);
        break;
      case "cc":
        hit = email.cc.toLowerCase().includes(value);
        break;
      case "subject":
        hit = email.subject.toLowerCase().includes(value);
        break;
      case "label":
      case "in":
        hit = value === "anywhere" || labels.includes(value);
        break;
      case "is":
        hit = labels.includes(value);
        break;
      case "has":
        hit = value === "attachment" ? email.attachments.length > 0 : false;
        break;
      default:
        hit = everything.includes(term);
    }
    return negate ? !hit : hit;
  });
}

export class FakeGmailClient implements GmailClient {
  readonly owner: string;
  private readonly messages = new Map<string, FakeMailboxMessage>();
  private readonly sentMessages: FakeRecordedMessage[] = [];
  private readonly draftMessages: (FakeRecordedMessage & { draftId: string })[] = [];
  private nextId = 1;

  constructor(options: { owner?: string; messages?: SeedMessage[] } = {}) {
    this.owner = options.owner ?? DEMO_MAILBOX_OWNER;
    if (options.messages) this.seed(options.messages);
  }

  private newId(prefix: string): string {
    return `${prefix}${(this.nextId++).toString(16).padStart(6, "0")}`;
  }

  // Adds messages to the mailbox. Returns their ids.
  seed(messages: readonly SeedMessage[]): string[] {
    return messages.map((seed) => {
      const id = seed.id ?? this.newId("seed");
      if (this.messages.has(id)) throw new Error(`Duplicate seed message id: ${id}`);
      const date = new Date(seed.date);
      const raw = buildEmail({
        from: mailboxOf(seed.from),
        to: seed.to.map(mailboxOf),
        cc: (seed.cc ?? []).map(mailboxOf),
        subject: seed.subject,
        text: seed.text,
        ...(seed.html ? { html: seed.html } : {}),
        attachments: (seed.attachments ?? []).map((a) =>
          encodeAttachment(
            a.filename,
            a.mimeType,
            typeof a.content === "string" ? Buffer.from(a.content, "utf8") : Buffer.from(a.content),
          ),
        ),
        date,
        messageId: `${id}@fake.gatepoint`,
      });
      this.store({
        id,
        threadId: seed.threadId ?? id,
        labelIds: seed.labelIds ?? ["INBOX"],
        internalDate: date.getTime(),
        raw: encodeBase64Url(Buffer.from(raw, "latin1")),
      });
      return id;
    });
  }

  // Adds a hand-written RFC 822 message (a "binary" string, one char per byte), for parser tests.
  seedRaw(message: { id: string; raw: string; labelIds?: string[]; date?: string | Date }): void {
    if (this.messages.has(message.id)) throw new Error(`Duplicate seed message id: ${message.id}`);
    this.store({
      id: message.id,
      threadId: message.id,
      labelIds: message.labelIds ?? ["INBOX"],
      internalDate: new Date(message.date ?? 0).getTime(),
      raw: encodeBase64Url(Buffer.from(message.raw, "latin1")),
    });
  }

  private store(message: Omit<FakeMailboxMessage, "email">): FakeMailboxMessage {
    const stored = { ...message, email: parseEmail(decodeBase64Url(message.raw).toString("latin1")) };
    this.messages.set(stored.id, stored);
    return stored;
  }

  private record(message: FakeMailboxMessage): FakeRecordedMessage {
    return {
      ...message,
      attachments: message.email.attachments.map((a) => ({
        filename: a.filename,
        mimeType: a.mimeType,
        content: decodeBody(a.part),
      })),
    };
  }

  // Every message sent through sendMessage, oldest first.
  get sent(): readonly FakeRecordedMessage[] {
    return [...this.sentMessages];
  }

  get drafts(): readonly (FakeRecordedMessage & { draftId: string })[] {
    return [...this.draftMessages];
  }

  message(id: string): FakeMailboxMessage | undefined {
    return this.messages.get(id);
  }

  private require(id: string): FakeMailboxMessage {
    const message = this.messages.get(id);
    if (!message) throw new GmailApiError(404, `Message ${id} not found`);
    return message;
  }

  async listMessages(params: { q?: string; maxResults: number; pageToken?: string }) {
    const all = [...this.messages.values()]
      .filter((m) => !m.labelIds.includes("DRAFT"))
      .filter((m) => matches(m, params.q ?? ""))
      .sort((a, b) => b.internalDate - a.internalDate);
    const start = params.pageToken ? Number(params.pageToken) : 0;
    if (!Number.isInteger(start) || start < 0) throw new GmailApiError(400, "Invalid pageToken");
    const page = all.slice(start, start + params.maxResults);
    const next = start + page.length;
    return {
      messages: page.map(({ id, threadId }): GmailMessageRef => ({ id, threadId })),
      ...(next < all.length ? { nextPageToken: String(next) } : {}),
    };
  }

  async getMessageMetadata(id: string, headers: readonly string[]) {
    const message = this.require(id);
    const wanted = new Set(headers.map((h) => h.toLowerCase()));
    return {
      id: message.id,
      threadId: message.threadId,
      labelIds: [...message.labelIds],
      snippet: snippetOf(message.email),
      internalDate: String(message.internalDate),
      headers: message.email.headers.filter((h) => wanted.has(h.name.toLowerCase())),
    };
  }

  async getRawMessage(id: string) {
    const message = this.require(id);
    return {
      id: message.id,
      threadId: message.threadId,
      labelIds: [...message.labelIds],
      snippet: snippetOf(message.email),
      internalDate: String(message.internalDate),
      raw: message.raw,
    };
  }

  async createDraft(params: { raw: string; threadId?: string }) {
    const id = this.newId("draft-msg");
    const stored = this.store({
      id,
      threadId: params.threadId ?? id,
      labelIds: ["DRAFT"],
      internalDate: Date.now(),
      raw: params.raw,
    });
    const draftId = this.newId("draft");
    this.draftMessages.push({ ...this.record(stored), draftId });
    return { id: draftId, message: { id: stored.id, threadId: stored.threadId } };
  }

  async sendMessage(params: { raw: string; threadId?: string }) {
    const email = parseEmail(decodeBase64Url(params.raw).toString("latin1"));
    if (!email.to && !email.cc && !email.bcc) throw new GmailApiError(400, "Recipient address required");
    const id = this.newId("sent");
    const stored = this.store({
      id,
      threadId: params.threadId ?? id,
      labelIds: ["SENT"],
      internalDate: Date.now(),
      raw: params.raw,
    });
    this.sentMessages.push(this.record(stored));
    return { id: stored.id, threadId: stored.threadId, labelIds: [...stored.labelIds] };
  }
}

// Runs Gmail actions against a FakeGmailClient: validate arguments, derive facts, execute. There is no
// policy step; the gateway's pipeline adds that between derive and execute.
export class FakeGmailExecutor {
  readonly client: FakeGmailClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: { client?: FakeGmailClient; seed?: SeedMessage[]; tenantVerifiedDomains?: readonly string[] } = {},
  ) {
    this.client = options.client ?? new FakeGmailClient();
    if (options.seed) this.client.seed(options.seed);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? DEMO_TENANT_DOMAINS;
  }

  // An executor over the demo mailbox, including the prompt-injection invoice.
  static demo(): FakeGmailExecutor {
    return new FakeGmailExecutor({ seed: demoMailbox() });
  }

  context(): ActionContext<GmailClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = gmailConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Gmail action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
