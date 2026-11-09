// The slice of the Gmail API the actions use. It mirrors the REST API closely (raw messages are
// base64url RFC 822, as in `format=raw` and `messages.send`), so the real client in the gateway is a
// thin wrapper over Google's API and FakeGmailClient can stand in for it in tests and the demo.

export const GMAIL_SCOPES = {
  readonly: "https://www.googleapis.com/auth/gmail.readonly",
  compose: "https://www.googleapis.com/auth/gmail.compose",
  send: "https://www.googleapis.com/auth/gmail.send",
} as const;

export interface GmailMessageRef {
  id: string;
  threadId: string;
}

export interface GmailHeader {
  name: string;
  value: string;
}

// messages.get with format=metadata.
export interface GmailMessageMetadata extends GmailMessageRef {
  labelIds: string[];
  snippet: string;
  // Milliseconds since the epoch, as a decimal string (the API's format).
  internalDate: string;
  headers: GmailHeader[];
}

// messages.get with format=raw.
export interface GmailRawMessage extends GmailMessageRef {
  labelIds: string[];
  snippet: string;
  internalDate: string;
  // The whole RFC 822 message, base64url encoded.
  raw: string;
}

export interface GmailClient {
  // messages.list. `q` uses Gmail search syntax.
  listMessages(params: {
    q?: string;
    maxResults: number;
    pageToken?: string;
  }): Promise<{ messages: GmailMessageRef[]; nextPageToken?: string }>;
  getMessageMetadata(id: string, headers: readonly string[]): Promise<GmailMessageMetadata>;
  getRawMessage(id: string): Promise<GmailRawMessage>;
  // drafts.create
  createDraft(params: { raw: string; threadId?: string }): Promise<{ id: string; message: GmailMessageRef }>;
  // messages.send
  sendMessage(params: { raw: string; threadId?: string }): Promise<GmailMessageRef & { labelIds?: string[] }>;
}

// An upstream failure with its HTTP status (404 for an unknown message id, for example).
export class GmailApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GmailApiError";
  }
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function decodeBase64Url(text: string): Buffer {
  return Buffer.from(text, "base64url");
}
