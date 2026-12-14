/**
 * The real GmailClient: Gmail's REST API (gmail/v1) over fetch, authenticated with a Google
 * access token from getGoogleAccessToken(). Used by executeAction when CONNECTOR_MODE=real.
 *
 * The access token is only ever placed in the Authorization header of requests to the
 * configured Gmail host. It is not logged, not stored and not part of any error message.
 */
import { GmailApiError, type GmailClient, type GmailMessageRef } from "@gatepoint/connectors";
import { z } from "zod";

const HTTP_TIMEOUT_MS = 20_000;
// Gmail error messages are short; cap what we copy into our own errors and logs.
const MAX_ERROR_MESSAGE = 200;

export interface GmailRestClientOptions {
  /** e.g. https://gmail.googleapis.com (no trailing slash). */
  baseUrl: string;
  /** Returns a valid access token. `forceRefresh` follows a 401, when the cached one was rejected. */
  getAccessToken(options: { forceRefresh: boolean }): Promise<string>;
  fetch?: typeof fetch;
}

/** Raised when Gmail did not answer in time. For a send, the outcome is unknown. */
export class GmailTimeoutError extends Error {
  constructor(readonly operation: string) {
    super(`Gmail did not answer ${operation} in time.`);
    this.name = "GmailTimeoutError";
  }
}

const messageRefSchema = z.object({ id: z.string(), threadId: z.string() });

const listResponseSchema = z.object({
  messages: z.array(messageRefSchema).optional(),
  nextPageToken: z.string().optional(),
});

const headerSchema = z.object({ name: z.string(), value: z.string() });

const messageBaseSchema = messageRefSchema.extend({
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  internalDate: z.string().optional(),
});

const metadataResponseSchema = messageBaseSchema.extend({
  payload: z.object({ headers: z.array(headerSchema).optional() }).optional(),
});

const rawResponseSchema = messageBaseSchema.extend({ raw: z.string().min(1) });

const draftResponseSchema = z.object({ id: z.string(), message: messageRefSchema });

const sendResponseSchema = messageRefSchema.extend({ labelIds: z.array(z.string()).optional() });

const errorBodySchema = z.object({ error: z.object({ message: z.string().optional() }).passthrough() });

type Method = "GET" | "POST";

export function createGmailRestClient(options: GmailRestClientOptions): GmailClient {
  const doFetch = options.fetch ?? fetch;
  const base = `${options.baseUrl.replace(/\/+$/, "")}/gmail/v1/users/me`;

  async function call<T>(
    operation: string,
    method: Method,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T> {
    const send = async (forceRefresh: boolean): Promise<Response> => {
      const token = await options.getAccessToken({ forceRefresh });
      try {
        return await doFetch(`${base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
          redirect: "error",
        });
      } catch (error) {
        if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
          throw new GmailTimeoutError(operation);
        }
        throw new GmailApiError(502, `Gmail ${operation} failed: ${error instanceof Error ? error.name : "error"}.`);
      }
    };
    let response = await send(false);
    // One retry, only after a 401: Gmail rejected the token before doing anything, so even a
    // send is safe to repeat with a fresh token.
    if (response.status === 401) response = await send(true);

    const json: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const parsed = errorBodySchema.safeParse(json);
      const detail = parsed.success ? parsed.data.error.message?.slice(0, MAX_ERROR_MESSAGE) : undefined;
      throw new GmailApiError(
        response.status,
        `Gmail ${operation} answered ${response.status}${detail ? `: ${detail}` : ""}.`,
      );
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new GmailApiError(502, `Gmail ${operation} returned an unexpected response.`);
    }
    return parsed.data;
  }

  const messagePath = (id: string) => `/messages/${encodeURIComponent(id)}`;

  return {
    async listMessages(params) {
      const query = new URLSearchParams({ maxResults: String(params.maxResults) });
      if (params.q) query.set("q", params.q);
      if (params.pageToken) query.set("pageToken", params.pageToken);
      const page = await call("messages.list", "GET", `/messages?${query}`, listResponseSchema);
      return { messages: page.messages ?? [], ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}) };
    },

    async getMessageMetadata(id, headers) {
      const query = new URLSearchParams({ format: "metadata" });
      for (const header of headers) query.append("metadataHeaders", header);
      const message = await call("messages.get", "GET", `${messagePath(id)}?${query}`, metadataResponseSchema);
      return {
        id: message.id,
        threadId: message.threadId,
        labelIds: message.labelIds ?? [],
        snippet: message.snippet ?? "",
        internalDate: message.internalDate ?? "0",
        headers: message.payload?.headers ?? [],
      };
    },

    async getRawMessage(id) {
      const message = await call("messages.get", "GET", `${messagePath(id)}?format=raw`, rawResponseSchema);
      return {
        id: message.id,
        threadId: message.threadId,
        labelIds: message.labelIds ?? [],
        snippet: message.snippet ?? "",
        internalDate: message.internalDate ?? "0",
        // Gmail returns base64url; GmailClient's contract is base64url too.
        raw: message.raw,
      };
    },

    async createDraft(params) {
      const message: { raw: string; threadId?: string } = { raw: params.raw };
      if (params.threadId) message.threadId = params.threadId;
      const draft = await call("drafts.create", "POST", "/drafts", draftResponseSchema, { message });
      return { id: draft.id, message: { id: draft.message.id, threadId: draft.message.threadId } };
    },

    async sendMessage(params) {
      const body: { raw: string; threadId?: string } = { raw: params.raw };
      if (params.threadId) body.threadId = params.threadId;
      const sent = await call("messages.send", "POST", "/messages/send", sendResponseSchema, body);
      const ref: GmailMessageRef & { labelIds?: string[] } = { id: sent.id, threadId: sent.threadId };
      if (sent.labelIds) ref.labelIds = sent.labelIds;
      return ref;
    },
  };
}
