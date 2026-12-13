// The slice of Microsoft Graph's mail API the actions use, as the OutlookMailClient interface, and a
// fetch-based implementation of it. The gateway builds an OutlookMailRestClient from the user's vaulted
// Microsoft token; FakeOutlookMailClient (fake.ts) stands in for it in tests and the demo.
//
// Every request asks for immutable ids (Prefer: IdType="ImmutableId"), so a message keeps its id when
// it moves between folders: an id from a search still works after the message is deleted (moved to
// Deleted Items) or after a forward draft is sent (moved to Sent Items).
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH } from "../http.js";

// Delegated Microsoft Graph permissions, as Microsoft returns them in a token's `scope`. None of them
// needs tenant admin consent on its own (see the package hand-over note for tenant consent policies).
export const OUTLOOK_MAIL_SCOPES = {
  read: "Mail.Read",
  readWrite: "Mail.ReadWrite",
  send: "Mail.Send",
} as const;

// Requested once per connection, not per action: a refresh token, and the signed-in user's id and
// address (the connection's account).
export const OUTLOOK_MAIL_CONNECTION_SCOPES: readonly string[] = ["offline_access", "User.Read"];

// The well-known folders search can be narrowed to. "all" searches every folder (/me/messages).
export const OUTLOOK_FOLDERS = ["all", "inbox", "sentitems", "drafts", "deleteditems", "archive", "junkemail"] as const;
export type OutlookFolder = (typeof OUTLOOK_FOLDERS)[number];

export interface OutlookEmailAddress {
  name?: string;
  address: string;
}

export interface OutlookMessageSummary {
  id: string;
  conversationId: string;
  subject: string;
  from: OutlookEmailAddress | null;
  toRecipients: OutlookEmailAddress[];
  receivedDateTime: string;
  bodyPreview: string;
  hasAttachments: boolean;
  isRead: boolean;
  isDraft: boolean;
}

export interface OutlookMessage extends OutlookMessageSummary {
  ccRecipients: OutlookEmailAddress[];
  bccRecipients: OutlookEmailAddress[];
  // Asked for as text (Prefer: outlook.body-content-type="text"); "html" if Graph ignored that.
  body: { contentType: "text" | "html"; content: string };
}

// An attachment without its bytes. Inline attachments (images in the body) are included.
export interface OutlookAttachmentInfo {
  id: string;
  name: string;
  contentType: string;
  size: number;
  isInline: boolean;
}

export interface OutlookNewAttachment {
  name: string;
  contentType: string;
  contentBase64: string;
}

// A message to create or send. Recipients are already validated and normalized by the action.
export interface OutlookNewMessage {
  subject: string;
  // Plain text.
  body: string;
  toRecipients: OutlookEmailAddress[];
  ccRecipients: OutlookEmailAddress[];
  bccRecipients: OutlookEmailAddress[];
  attachments: OutlookNewAttachment[];
}

export interface OutlookMailClient {
  // GET /me/messages (or /me/mailFolders/{folder}/messages). `search` is KQL ($search); without it the
  // newest messages come first. `pageToken` is opaque: a nextPageToken from the previous page.
  listMessages(params: {
    folder: OutlookFolder;
    search?: string;
    top: number;
    pageToken?: string;
  }): Promise<{ messages: OutlookMessageSummary[]; nextPageToken?: string }>;
  getMessage(id: string): Promise<OutlookMessage>;
  // GET /me/messages/{id}/attachments, every page, without content.
  listAttachments(messageId: string): Promise<OutlookAttachmentInfo[]>;
  // POST /me/messages: a draft in Drafts.
  createDraft(message: OutlookNewMessage): Promise<OutlookMessage>;
  // POST /me/sendMail, saved to Sent Items. Graph returns no id.
  sendMail(message: OutlookNewMessage): Promise<void>;
  // POST /me/messages/{id}/createForward: a forward draft with the original's body and attachments.
  createForward(
    messageId: string,
    params: {
      comment: string;
      toRecipients: OutlookEmailAddress[];
      ccRecipients: OutlookEmailAddress[];
      bccRecipients: OutlookEmailAddress[];
    },
  ): Promise<OutlookMessage>;
  // POST /me/messages/{id}/send: sends a draft (it moves to Sent Items, keeping its immutable id).
  sendDraft(messageId: string): Promise<void>;
  // POST /me/messages/{id}/move. Returns the moved message's id.
  moveMessage(messageId: string, destinationId: "deleteditems"): Promise<{ id: string }>;
  // DELETE /me/messages/{id}. Only used to discard a forward draft the action itself created.
  deleteMessage(messageId: string): Promise<void>;
}

export type OutlookMailApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

export interface OutlookMailApiErrorDetails {
  // Graph's error.code, e.g. "ErrorItemNotFound", "ErrorAccessDenied", "InvalidAuthenticationToken".
  code?: string;
  kind?: OutlookMailApiErrorKind;
  // From Retry-After, on a 429 (or a 503 that sends one). The client never retries by itself: a send
  // retried after a timeout could send twice.
  retryAfterSeconds?: number;
  // Graph's request-id, for a support ticket with Microsoft.
  requestId?: string;
}

// An upstream failure. `status` is Graph's HTTP status (404 for an unknown message, 401 for an expired
// or revoked token, 403 for a missing permission), 429 for throttling, 504 for a timeout and 502 when
// Graph could not be reached or answered with something that is not the API.
export class OutlookMailApiError extends Error {
  readonly code: string | undefined;
  readonly kind: OutlookMailApiErrorKind;
  readonly retryAfterSeconds: number | undefined;
  readonly requestId: string | undefined;

  constructor(
    readonly status: number,
    message: string,
    details: OutlookMailApiErrorDetails = {},
  ) {
    super(message);
    this.name = "OutlookMailApiError";
    this.code = details.code;
    this.kind = details.kind ?? "http";
    this.retryAfterSeconds = details.retryAfterSeconds;
    this.requestId = details.requestId;
  }
}

// ---- REST implementation ----------------------------------------------------------------------

export const OUTLOOK_MAIL_GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";
// Attachment lists page at 10-ish entries; a message with more than this many pages is refused rather
// than counted short.
const MAX_ATTACHMENT_PAGES = 20;

export interface OutlookMailRestClientOptions {
  // Returns the user's Microsoft access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://graph.microsoft.com/v1.0. A national cloud's Graph root, or a local test server.
  baseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const emailAddressJson = z.object({
  emailAddress: z.object({ name: z.string().nullable().optional(), address: z.string().nullable().optional() }),
});

const summaryFields = {
  id: z.string(),
  conversationId: z.string().nullable().optional(),
  subject: z.string().nullable().optional(),
  from: emailAddressJson.nullable().optional(),
  toRecipients: z.array(emailAddressJson).nullable().optional(),
  receivedDateTime: z.string().nullable().optional(),
  bodyPreview: z.string().nullable().optional(),
  hasAttachments: z.boolean().nullable().optional(),
  isRead: z.boolean().nullable().optional(),
  isDraft: z.boolean().nullable().optional(),
};

const summaryJson = z.object(summaryFields);

const messageJson = z.object({
  ...summaryFields,
  ccRecipients: z.array(emailAddressJson).nullable().optional(),
  bccRecipients: z.array(emailAddressJson).nullable().optional(),
  body: z
    .object({ contentType: z.string().nullable().optional(), content: z.string().nullable().optional() })
    .nullable()
    .optional(),
});

const attachmentJson = z.object({
  id: z.string(),
  name: z.string().nullable().optional(),
  contentType: z.string().nullable().optional(),
  size: z.number().nullable().optional(),
  isInline: z.boolean().nullable().optional(),
});

const SUMMARY_SELECT =
  "id,conversationId,subject,from,toRecipients,receivedDateTime,bodyPreview,hasAttachments,isRead,isDraft";
const MESSAGE_SELECT = `${SUMMARY_SELECT},ccRecipients,bccRecipients,body`;
const ATTACHMENT_SELECT = "id,name,contentType,size,isInline";

function toAddress(json: z.infer<typeof emailAddressJson>): OutlookEmailAddress {
  const name = json.emailAddress.name ?? "";
  return { ...(name ? { name } : {}), address: json.emailAddress.address ?? "" };
}

function toAddresses(list: z.infer<typeof emailAddressJson>[] | null | undefined): OutlookEmailAddress[] {
  return (list ?? []).map(toAddress);
}

function toSummary(json: z.infer<typeof summaryJson>): OutlookMessageSummary {
  return {
    id: json.id,
    conversationId: json.conversationId ?? "",
    subject: json.subject ?? "",
    from: json.from ? toAddress(json.from) : null,
    toRecipients: toAddresses(json.toRecipients),
    receivedDateTime: json.receivedDateTime ?? "",
    bodyPreview: json.bodyPreview ?? "",
    hasAttachments: json.hasAttachments ?? false,
    isRead: json.isRead ?? false,
    isDraft: json.isDraft ?? false,
  };
}

function toMessage(json: z.infer<typeof messageJson>): OutlookMessage {
  return {
    ...toSummary(json),
    ccRecipients: toAddresses(json.ccRecipients),
    bccRecipients: toAddresses(json.bccRecipients),
    body: {
      contentType: json.body?.contentType?.toLowerCase() === "html" ? "html" : "text",
      content: json.body?.content ?? "",
    },
  };
}

function recipientsJson(list: readonly OutlookEmailAddress[]) {
  return list.map((r) => ({ emailAddress: { ...(r.name ? { name: r.name } : {}), address: r.address } }));
}

function newMessageJson(message: OutlookNewMessage) {
  return {
    subject: message.subject,
    body: { contentType: "Text", content: message.body },
    toRecipients: recipientsJson(message.toRecipients),
    ccRecipients: recipientsJson(message.ccRecipients),
    bccRecipients: recipientsJson(message.bccRecipients),
    ...(message.attachments.length > 0
      ? {
          attachments: message.attachments.map((a) => ({
            "@odata.type": "#microsoft.graph.fileAttachment",
            name: a.name,
            contentType: a.contentType,
            contentBytes: a.contentBase64,
          })),
        }
      : {}),
  };
}

// KQL for $search, inside Graph's required double quotes.
function searchParam(search: string): string {
  return `"${search.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// The page position Graph's @odata.nextLink carries ($skip without a search, $skiptoken with one), as
// an opaque token. The next request is rebuilt from the base URL and the current query, so a token
// can never point the client at another host or path.
interface PagePosition {
  skip?: string;
  skiptoken?: string;
}

function encodePageToken(nextLink: string): string | undefined {
  let url: URL;
  try {
    url = new URL(nextLink);
  } catch {
    return undefined;
  }
  const position: PagePosition = {};
  const skip = url.searchParams.get("$skip");
  const skiptoken = url.searchParams.get("$skiptoken");
  if (skip !== null) position.skip = skip;
  if (skiptoken !== null) position.skiptoken = skiptoken;
  if (position.skip === undefined && position.skiptoken === undefined) return undefined;
  return Buffer.from(JSON.stringify(position), "utf8").toString("base64url");
}

const pagePositionJson = z
  .object({
    skip: z
      .string()
      .regex(/^\d{1,9}$/)
      .optional(),
    skiptoken: z.string().max(2048).optional(),
  })
  .strict();

function decodePageToken(token: string): PagePosition {
  try {
    const parsed = pagePositionJson.safeParse(JSON.parse(Buffer.from(token, "base64url").toString("utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // Fall through.
  }
  throw new OutlookMailApiError(400, "Invalid pageToken", { code: "InvalidPageToken" });
}

function encodeId(id: string): string {
  return encodeURIComponent(id);
}

// Seconds from a Retry-After header: delta-seconds or an HTTP date.
export function parseOutlookMailRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

export class OutlookMailRestClient implements OutlookMailClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: OutlookMailRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? OUTLOOK_MAIL_GRAPH_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // One API call: JSON in, parsed JSON out (null for an empty 202/204). Every failure is a OutlookMailApiError.
  // `path` starts with "/" and is under the base URL; it may carry a query string.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      text = await response.text();
    } catch (error) {
      if (signal.aborted) {
        throw new OutlookMailApiError(504, `Microsoft Graph did not answer within ${this.timeoutMs} ms`, {
          kind: "timeout",
        });
      }
      throw new OutlookMailApiError(502, `Could not reach Microsoft Graph: ${(error as Error).message}`, {
        kind: "network",
      });
    }

    if (!response.ok) throw errorFromResponse(response, text);

    let json: unknown = null;
    if (text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new OutlookMailApiError(502, `Microsoft Graph answered ${method} with a body that is not JSON`, {
          kind: "network",
        });
      }
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new OutlookMailApiError(502, `Microsoft Graph answered ${method} in an unexpected shape`, {
        kind: "network",
      });
    }
    return parsed.data;
  }

  async listMessages(params: { folder: OutlookFolder; search?: string; top: number; pageToken?: string }) {
    const query = new URLSearchParams({ $top: String(params.top), $select: SUMMARY_SELECT });
    const search = params.search?.trim() ?? "";
    // Graph refuses $orderby with $search; search results come newest first anyway.
    if (search) query.set("$search", searchParam(search));
    else query.set("$orderby", "receivedDateTime desc");
    if (params.pageToken) {
      const position = decodePageToken(params.pageToken);
      if (position.skip !== undefined) query.set("$skip", position.skip);
      if (position.skiptoken !== undefined) query.set("$skiptoken", position.skiptoken);
    }
    const root = params.folder === "all" ? "/me/messages" : `/me/mailFolders/${params.folder}/messages`;
    const json = await this.request(
      "GET",
      `${root}?${query}`,
      z.object({ value: z.array(summaryJson), "@odata.nextLink": z.string().optional() }),
    );
    const next = json["@odata.nextLink"] ? encodePageToken(json["@odata.nextLink"]) : undefined;
    return { messages: json.value.map(toSummary), ...(next ? { nextPageToken: next } : {}) };
  }

  async getMessage(id: string) {
    const query = new URLSearchParams({ $select: MESSAGE_SELECT });
    return toMessage(await this.request("GET", `/me/messages/${encodeId(id)}?${query}`, messageJson));
  }

  async listAttachments(messageId: string) {
    const attachments: OutlookAttachmentInfo[] = [];
    const first = new URLSearchParams({ $select: ATTACHMENT_SELECT });
    let path: string | null = `/me/messages/${encodeId(messageId)}/attachments?${first}`;
    for (let page = 0; path !== null; page++) {
      if (page === MAX_ATTACHMENT_PAGES) {
        throw new OutlookMailApiError(502, "Microsoft Graph returned too many pages of attachments", {
          kind: "network",
        });
      }
      const json: { value: z.infer<typeof attachmentJson>[]; "@odata.nextLink"?: string } = await this.request(
        "GET",
        path,
        z.object({ value: z.array(attachmentJson), "@odata.nextLink": z.string().optional() }),
      );
      for (const a of json.value) {
        attachments.push({
          id: a.id,
          name: a.name ?? "",
          contentType: a.contentType ?? "application/octet-stream",
          size: a.size ?? 0,
          isInline: a.isInline ?? false,
        });
      }
      path = json["@odata.nextLink"] ? this.sameApiPath(json["@odata.nextLink"]) : null;
    }
    return attachments;
  }

  // A nextLink as a path under the base URL. A link anywhere else is refused: the token must only ever
  // go to Graph.
  private sameApiPath(link: string): string {
    if (!link.startsWith(`${this.baseUrl}/`)) {
      throw new OutlookMailApiError(502, "Microsoft Graph returned a next page outside the API", { kind: "network" });
    }
    return link.slice(this.baseUrl.length);
  }

  async createDraft(message: OutlookNewMessage) {
    return toMessage(await this.request("POST", "/me/messages", messageJson, newMessageJson(message)));
  }

  async sendMail(message: OutlookNewMessage) {
    await this.request("POST", "/me/sendMail", z.null(), { message: newMessageJson(message), saveToSentItems: true });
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
    // Recipients go only in `message` (Graph refuses toRecipients in both places).
    const json = await this.request("POST", `/me/messages/${encodeId(messageId)}/createForward`, messageJson, {
      comment: params.comment,
      message: {
        toRecipients: recipientsJson(params.toRecipients),
        ccRecipients: recipientsJson(params.ccRecipients),
        bccRecipients: recipientsJson(params.bccRecipients),
      },
    });
    return toMessage(json);
  }

  async sendDraft(messageId: string) {
    await this.request("POST", `/me/messages/${encodeId(messageId)}/send`, z.null());
  }

  async moveMessage(messageId: string, destinationId: "deleteditems") {
    const json = await this.request("POST", `/me/messages/${encodeId(messageId)}/move`, z.object({ id: z.string() }), {
      destinationId,
    });
    return { id: json.id };
  }

  async deleteMessage(messageId: string) {
    await this.request("DELETE", `/me/messages/${encodeId(messageId)}`, z.null());
  }
}

const graphErrorJson = z.object({
  error: z.object({
    code: z.string().optional(),
    message: z.string().optional(),
    innerError: z.object({ "request-id": z.string().optional() }).passthrough().optional(),
  }),
});

// Graph's error body is { error: { code, message, innerError: { request-id, date } } }. The message is
// kept short and the token never appears in it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): OutlookMailApiError {
  let code: string | undefined;
  let message = "";
  let requestId = response.headers.get("request-id") ?? undefined;
  try {
    const parsed = graphErrorJson.safeParse(JSON.parse(text));
    if (parsed.success) {
      code = parsed.data.error.code;
      message = parsed.data.error.message ?? "";
      requestId = parsed.data.error.innerError?.["request-id"] ?? requestId;
    }
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "Microsoft Graph request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
  const retryAfterSeconds = parseOutlookMailRetryAfter(response.headers.get("retry-after"));
  const details = {
    ...(code ? { code } : {}),
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    ...(requestId ? { requestId } : {}),
  };
  if (response.status === 429) {
    return new OutlookMailApiError(429, `Microsoft Graph throttled the request: ${message}`, {
      ...details,
      kind: "rate_limited",
    });
  }
  return new OutlookMailApiError(response.status, message, details);
}

// The REST client the gateway registers for the outlook_mail connector.
export function createOutlookMailClient(options: OutlookMailRestClientOptions): OutlookMailClient {
  return new OutlookMailRestClient(options);
}
