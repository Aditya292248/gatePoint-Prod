// A local HTTP stand-in for the slice of Gmail's REST API (gmail/v1) the real Gmail client
// uses, backed by an in-memory FakeGmailClient. Tests point GMAIL_API_URL (or the client's
// baseUrl) at it, so the real client's fetch calls, headers and JSON are exercised for real.
//
// Every request must carry `Authorization: Bearer <token>` accepted by `isValidToken`.
import { createServer, type IncomingMessage, type Server } from "http";
import type { AddressInfo } from "net";
import { FakeGmailClient, GmailApiError } from "@gatepoint/connectors";

export interface RecordedGmailRequest {
  method: string;
  path: string;
  query: Record<string, string[]>;
  bearer: string | undefined;
}

const PREFIX = "/gmail/v1/users/me";

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}

function gmailError(status: number, message: string) {
  return { status, body: { error: { code: status, message, status: "FAILED_PRECONDITION" } } };
}

export class FakeGmailApi {
  readonly requests: RecordedGmailRequest[] = [];
  private server: Server | undefined;
  private rejectTokensOnce = new Set<string>();

  constructor(
    readonly client: FakeGmailClient,
    private readonly isValidToken: (token: string) => boolean,
  ) {}

  get baseUrl(): string {
    const address = this.server?.address() as AddressInfo | undefined;
    if (!address) {
      throw new Error("FakeGmailApi is not listening.");
    }
    return `http://127.0.0.1:${address.port}`;
  }

  async listen(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req)
        .then(({ status, body }) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        })
        .catch((error: unknown) => {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: 500, message: String(error) } }));
        });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** Answers 401 to the next request bearing `token`, as Gmail does for a revoked access token. */
  rejectTokenOnce(token: string): void {
    this.rejectTokensOnce.add(token);
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const url = new URL(req.url ?? "/", "http://fake");
    const query: Record<string, string[]> = {};
    for (const [key, value] of url.searchParams) {
      (query[key] ??= []).push(value);
    }
    const authorization = req.headers.authorization;
    const bearer = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : undefined;
    this.requests.push({ method: req.method ?? "GET", path: url.pathname, query, bearer });

    if (!bearer || !this.isValidToken(bearer) || this.rejectTokensOnce.delete(bearer)) {
      return gmailError(401, "Request had invalid authentication credentials.");
    }
    if (!url.pathname.startsWith(PREFIX)) {
      return gmailError(404, "Not found");
    }

    const path = url.pathname.slice(PREFIX.length);
    try {
      if (req.method === "GET" && path === "/messages") {
        const page = await this.client.listMessages({
          q: url.searchParams.get("q") ?? undefined,
          maxResults: Number(url.searchParams.get("maxResults") ?? "100"),
          pageToken: url.searchParams.get("pageToken") ?? undefined,
        });
        // Gmail leaves `messages` out of an empty result.
        return {
          status: 200,
          body: {
            ...(page.messages.length ? { messages: page.messages } : {}),
            ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}),
            resultSizeEstimate: page.messages.length,
          },
        };
      }

      const messageMatch = /^\/messages\/([^/]+)$/.exec(path);
      if (req.method === "GET" && messageMatch) {
        const id = decodeURIComponent(messageMatch[1]);
        const format = url.searchParams.get("format");
        if (format === "raw") {
          const message = await this.client.getRawMessage(id);
          return { status: 200, body: { ...message, sizeEstimate: message.raw.length } };
        }
        if (format === "metadata") {
          const { headers, ...message } = await this.client.getMessageMetadata(id, query.metadataHeaders ?? []);
          return { status: 200, body: { ...message, payload: { mimeType: "multipart/mixed", headers } } };
        }
        return gmailError(400, "Unsupported format");
      }

      if (req.method === "POST" && path === "/drafts") {
        const body = (await readJson(req)) as { message?: { raw?: string; threadId?: string } };
        if (!body?.message?.raw) return gmailError(400, "Missing draft message");
        const draft = await this.client.createDraft({ raw: body.message.raw, threadId: body.message.threadId });
        return { status: 200, body: { id: draft.id, message: { ...draft.message, labelIds: ["DRAFT"] } } };
      }

      if (req.method === "POST" && path === "/messages/send") {
        const body = (await readJson(req)) as { raw?: string; threadId?: string };
        if (!body?.raw) return gmailError(400, "Missing raw message");
        return { status: 200, body: await this.client.sendMessage({ raw: body.raw, threadId: body.threadId }) };
      }
    } catch (error) {
      if (error instanceof GmailApiError) {
        return gmailError(error.status, error.message);
      }
      throw error;
    }
    return gmailError(404, "Not found");
  }
}
