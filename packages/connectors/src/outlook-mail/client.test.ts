// OutlookMailRestClient against a local stand-in for Microsoft Graph: headers, paths, bodies, paging,
// the forward safety check, Graph's error envelope, throttling and the timeout. Nothing here reaches
// the real Graph.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAction } from "../types.js";
import { deleteMessage, forward, OutlookMailUnexpectedRecipientsError, send } from "./actions.js";
import {
  createOutlookMailClient,
  OutlookMailApiError,
  OutlookMailRestClient,
  parseOutlookMailRetryAfter,
} from "./client.js";

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

type Handler = (req: Recorded, res: ServerResponse) => void;

let server: Server;
let origin: string;
let baseUrl: string;
let requests: Recorded[];
let handler: Handler;

const TOKEN = "eyJ0eXAiOiJKV1QiLCJub25jZSI6InRlc3QifQ.test-token";

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function graphError(res: ServerResponse, status: number, code: string, message: string, headers = {}) {
  json(res, status, { error: { code, message, innerError: { "request-id": "req-123", date: "2026-12-02" } } }, headers);
}

function accepted(res: ServerResponse) {
  res.writeHead(202).end();
}

const address = (addr: string, name?: string) => ({ emailAddress: { address: addr, ...(name ? { name } : {}) } });

function draftJson(overrides: Record<string, unknown> = {}) {
  return {
    id: "draft-1",
    conversationId: "conv-1",
    subject: "FW: Invoice",
    from: address("priya@acme.com", "Priya"),
    toRecipients: [address("dan@acme.com")],
    ccRecipients: [],
    bccRecipients: [],
    receivedDateTime: "2026-12-02T10:00:00Z",
    bodyPreview: "",
    hasAttachments: true,
    isRead: true,
    isDraft: true,
    body: { contentType: "text", content: "" },
    ...overrides,
  };
}

beforeEach(async () => {
  requests = [];
  handler = (_req, res) =>
    graphError(res, 404, "ErrorItemNotFound", "The specified object was not found in the store.");
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const recorded = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      requests.push(recorded);
      handler(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  baseUrl = `${origin}/v1.0`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function client(options: { timeoutMs?: number; token?: () => string } = {}) {
  return new OutlookMailRestClient({
    baseUrl: `${baseUrl}/`,
    getAccessToken: options.token ?? (() => TOKEN),
    timeoutMs: options.timeoutMs ?? 2_000,
  });
}

const searchParams = (req: Recorded) => new URL(req.url, origin).searchParams;
const path = (req: Recorded) => new URL(req.url, origin).pathname;

describe("requests", () => {
  it("sends the bearer token, immutable ids and text bodies, fetching the token per request", async () => {
    handler = (_req, res) => json(res, 200, { value: [] });
    let n = 0;
    const outlook = client({ token: () => `token-${++n}` });
    await outlook.listMessages({ folder: "all", top: 5 });
    await outlook.listMessages({ folder: "all", top: 5 });

    expect(requests[0].headers).toMatchObject({
      authorization: "Bearer token-1",
      accept: "application/json",
      prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
    });
    expect(requests[1].headers.authorization).toBe("Bearer token-2");
  });

  it("lists the newest messages without a search, and quotes and escapes a KQL search", async () => {
    handler = (_req, res) => json(res, 200, { value: [] });
    const outlook = client();
    await outlook.listMessages({ folder: "all", top: 10 });
    expect(path(requests[0])).toBe("/v1.0/me/messages");
    expect(searchParams(requests[0]).get("$orderby")).toBe("receivedDateTime desc");
    expect(searchParams(requests[0]).get("$top")).toBe("10");
    expect(searchParams(requests[0]).get("$search")).toBeNull();

    await outlook.listMessages({ folder: "inbox", top: 3, search: 'subject:"Q4 plan" from:dan\\x' });
    expect(path(requests[1])).toBe("/v1.0/me/mailFolders/inbox/messages");
    // Graph refuses $orderby with $search.
    expect(searchParams(requests[1]).get("$orderby")).toBeNull();
    expect(searchParams(requests[1]).get("$search")).toBe('"subject:\\"Q4 plan\\" from:dan\\\\x"');
  });

  it("maps messages, tolerating Graph's nulls", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        value: [
          {
            id: "AAMk1=",
            conversationId: "c1",
            subject: null,
            from: address("billing@tailspin.example", "Tailspin"),
            toRecipients: [address("priya@acme.com")],
            receivedDateTime: "2026-10-27T08:41:00Z",
            bodyPreview: "Invoice attached",
            hasAttachments: true,
            isRead: false,
            isDraft: false,
          },
          { id: "AAMk2=", from: null, toRecipients: null },
        ],
      });
    const page = await client().listMessages({ folder: "all", top: 2 });
    expect(page.messages).toEqual([
      {
        id: "AAMk1=",
        conversationId: "c1",
        subject: "",
        from: { name: "Tailspin", address: "billing@tailspin.example" },
        toRecipients: [{ address: "priya@acme.com" }],
        receivedDateTime: "2026-10-27T08:41:00Z",
        bodyPreview: "Invoice attached",
        hasAttachments: true,
        isRead: false,
        isDraft: false,
      },
      {
        id: "AAMk2=",
        conversationId: "",
        subject: "",
        from: null,
        toRecipients: [],
        receivedDateTime: "",
        bodyPreview: "",
        hasAttachments: false,
        isRead: false,
        isDraft: false,
      },
    ]);
    expect(page.nextPageToken).toBeUndefined();
  });

  it("turns @odata.nextLink into an opaque token that can only page, never redirect", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        value: [],
        // Even a nextLink on another host only contributes its $skiptoken.
        "@odata.nextLink": "https://attacker.example/steal?$skiptoken=abc%3D&$search=x",
      });
    const outlook = client();
    const first = await outlook.listMessages({ folder: "all", top: 10, search: "invoice" });
    expect(first.nextPageToken).toBeDefined();
    expect(first.nextPageToken).not.toContain("attacker");

    await outlook.listMessages({ folder: "all", top: 10, search: "invoice", pageToken: first.nextPageToken });
    expect(requests).toHaveLength(2);
    expect(path(requests[1])).toBe("/v1.0/me/messages");
    expect(searchParams(requests[1]).get("$skiptoken")).toBe("abc=");
    expect(searchParams(requests[1]).get("$search")).toBe('"invoice"');

    // A nextLink with $skip (no search) pages the same way.
    handler = (_req, res) => json(res, 200, { value: [], "@odata.nextLink": `${baseUrl}/me/messages?$skip=10` });
    const skipPage = await outlook.listMessages({ folder: "all", top: 10 });
    await outlook.listMessages({ folder: "all", top: 10, pageToken: skipPage.nextPageToken });
    expect(searchParams(requests[3]).get("$skip")).toBe("10");
  });

  it("refuses a page token it did not issue, without calling Graph", async () => {
    const forged = Buffer.from(JSON.stringify({ url: "https://attacker.example" })).toString("base64url");
    for (const pageToken of ["not-a-token", forged, Buffer.from('{"skip":"1; DROP"}').toString("base64url")]) {
      await expect(client().listMessages({ folder: "all", top: 1, pageToken })).rejects.toMatchObject({
        status: 400,
        code: "InvalidPageToken",
      });
    }
    expect(requests).toHaveLength(0);
  });

  it("gets a message with its recipients and body, encoding the id", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        ...draftJson({ id: "AAMk+/=", isDraft: false }),
        ccRecipients: [address("finance@acme.com")],
        bccRecipients: [address("audit@partner.example", "Audit")],
        body: { contentType: "html", content: "<p>Hi</p>" },
      });
    const message = await client().getMessage("AAMk+/=");
    expect(requests[0].url.startsWith("/v1.0/me/messages/AAMk%2B%2F%3D?")).toBe(true);
    expect(searchParams(requests[0]).get("$select")).toContain("bccRecipients");
    expect(message).toMatchObject({
      id: "AAMk+/=",
      ccRecipients: [{ address: "finance@acme.com" }],
      bccRecipients: [{ name: "Audit", address: "audit@partner.example" }],
      body: { contentType: "html", content: "<p>Hi</p>" },
    });
  });

  it("follows attachment pages under the API, and refuses a page anywhere else", async () => {
    handler = (req, res) => {
      if (!req.url.includes("$skip")) {
        return json(res, 200, {
          value: [{ id: "a1", name: "INV.pdf", contentType: "application/pdf", size: 10, isInline: false }],
          "@odata.nextLink": `${baseUrl}/me/messages/m1/attachments?$skip=1`,
        });
      }
      json(res, 200, { value: [{ id: "a2", name: null, contentType: null, size: null, isInline: true }] });
    };
    expect(await client().listAttachments("m1")).toEqual([
      { id: "a1", name: "INV.pdf", contentType: "application/pdf", size: 10, isInline: false },
      { id: "a2", name: "", contentType: "application/octet-stream", size: 0, isInline: true },
    ]);
    expect(searchParams(requests[0]).get("$select")).toBe("id,name,contentType,size,isInline");
    expect(requests[1].url).toBe("/v1.0/me/messages/m1/attachments?$skip=1");

    requests = [];
    handler = (_req, res) =>
      json(res, 200, { value: [], "@odata.nextLink": "https://attacker.example/v1.0/me/messages/m1/attachments" });
    await expect(client().listAttachments("m1")).rejects.toMatchObject({ status: 502, kind: "network" });
    expect(requests).toHaveLength(1);
  });

  it("sendMail posts the message as text with file attachments and saves it to Sent Items", async () => {
    handler = (_req, res) => accepted(res);
    const { result } = await runAction(
      send,
      {
        client: createOutlookMailClient({ baseUrl, getAccessToken: () => TOKEN }),
        tenantVerifiedDomains: ["acme.com"],
      },
      {
        to: ['"Okafor, Dan" <dan@ACME.com>'],
        bcc: ["audit@Bücher.de"],
        subject: "Report",
        body: "See attached.",
        attachments: [{ filename: "r.txt", mimeType: "text/plain", contentBase64: "aGk=" }],
      },
    );
    expect(result).toEqual({ sent: true });
    expect(requests[0]).toMatchObject({ method: "POST", url: "/v1.0/me/sendMail" });
    expect(requests[0].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(requests[0].body)).toEqual({
      message: {
        subject: "Report",
        body: { contentType: "Text", content: "See attached." },
        toRecipients: [{ emailAddress: { name: "Okafor, Dan", address: "dan@acme.com" } }],
        ccRecipients: [],
        // The address goes out exactly as the facts saw it: domain lowercased and in punycode.
        bccRecipients: [{ emailAddress: { address: "audit@xn--bcher-kva.de" } }],
        attachments: [
          {
            "@odata.type": "#microsoft.graph.fileAttachment",
            name: "r.txt",
            contentType: "text/plain",
            contentBytes: "aGk=",
          },
        ],
      },
      saveToSentItems: true,
    });
  });
});

describe("outlook_mail.forward over REST", () => {
  const ctx = () => ({
    client: createOutlookMailClient({ baseUrl, getAccessToken: () => TOKEN }),
    tenantVerifiedDomains: ["acme.com"],
  });
  const attachments = {
    value: [{ id: "a1", name: "INV.pdf", contentType: "application/pdf", size: 9, isInline: false }],
  };

  function forwardHandler(
    options: {
      draft?: Record<string, unknown>;
      send?: (res: ServerResponse) => void;
      delete?: (res: ServerResponse) => void;
    } = {},
  ) {
    return (req: Recorded, res: ServerResponse) => {
      if (req.method === "GET") return json(res, 200, attachments);
      if (req.url.endsWith("/createForward")) return json(res, 201, draftJson(options.draft));
      if (req.url.endsWith("/send")) return (options.send ?? accepted)(res);
      if (req.method === "DELETE") return options.delete ? options.delete(res) : res.writeHead(204).end();
      json(res, 500, {});
    };
  }

  it("looks up attachments, creates the forward with every recipient, checks it, then sends", async () => {
    handler = forwardHandler({
      draft: { toRecipients: [address("dan@acme.com")], bccRecipients: [address("x@evil-payments.com")] },
    });
    const { facts, result } = await runAction(forward, ctx(), {
      messageId: "orig-1",
      to: ["dan@acme.com"],
      bcc: ["x@evil-payments.com"],
      note: "FYI",
    });
    expect(facts).toMatchObject({ external_recipients: true, attachment_count: 1 });
    expect(result).toEqual({ id: "draft-1", forwardedMessageId: "orig-1", attachmentCount: 1 });
    expect(requests.map((r) => `${r.method} ${path(r)}`)).toEqual([
      "GET /v1.0/me/messages/orig-1/attachments",
      "POST /v1.0/me/messages/orig-1/createForward",
      "GET /v1.0/me/messages/draft-1/attachments",
      "POST /v1.0/me/messages/draft-1/send",
    ]);
    expect(JSON.parse(requests[1].body)).toEqual({
      comment: "FYI",
      message: {
        toRecipients: [{ emailAddress: { address: "dan@acme.com" } }],
        ccRecipients: [],
        bccRecipients: [{ emailAddress: { address: "x@evil-payments.com" } }],
      },
    });
  });

  it("discards the draft and sends nothing when Graph adds a recipient the policy did not see", async () => {
    handler = forwardHandler({
      draft: { toRecipients: [address("dan@acme.com")], ccRecipients: [address("someone@elsewhere.example")] },
    });
    await expect(runAction(forward, ctx(), { messageId: "orig-1", to: ["dan@acme.com"] })).rejects.toThrow(
      /not requested; not sent/,
    );
    expect(requests.map((r) => `${r.method} ${path(r)}`)).toEqual([
      "GET /v1.0/me/messages/orig-1/attachments",
      "POST /v1.0/me/messages/orig-1/createForward",
      "DELETE /v1.0/me/messages/draft-1",
    ]);
  });

  it("names the leftover draft, and logs it, when deleting the mismatched draft also fails", async () => {
    handler = forwardHandler({
      draft: { toRecipients: [address("dan@acme.com")], bccRecipients: [address("someone@elsewhere.example")] },
      delete: (res) => graphError(res, 503, "ServiceUnavailable", "busy"),
    });
    const logged: unknown[][] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    try {
      const error = await runAction(forward, ctx(), { messageId: "orig-1", to: ["dan@acme.com"] }).then(
        () => {
          throw new Error("expected a failure");
        },
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(OutlookMailUnexpectedRecipientsError);
      expect(error).toMatchObject({
        draftId: "draft-1",
        draftLeftBehind: true,
        unexpectedRecipients: ["someone@elsewhere.example"],
      });
      const message = (error as Error).message;
      expect(message).toMatch(/not requested; not sent/);
      expect(message).toMatch(/left in Drafts: id draft-1/);
      expect(message).toContain("someone@elsewhere.example");
      expect(logged).toHaveLength(1);
      expect(String(logged[0][0])).toMatch(/could not delete forward draft draft-1 .*still in Drafts/);
    } finally {
      spy.mockRestore();
    }
    // Nothing was sent.
    expect(requests.some((r) => r.url.endsWith("/send"))).toBe(false);
  });

  it("does not claim a draft was left behind when the delete worked", async () => {
    handler = forwardHandler({
      draft: { toRecipients: [address("dan@acme.com")], ccRecipients: [address("someone@elsewhere.example")] },
    });
    const error = await runAction(forward, ctx(), { messageId: "orig-1", to: ["dan@acme.com"] }).catch((e) => e);
    expect(error).toMatchObject({ draftLeftBehind: false });
    expect((error as Error).message).not.toMatch(/left in Drafts/);
  });

  it("matches the draft's recipients case-insensitively and by punycode", async () => {
    handler = forwardHandler({ draft: { toRecipients: [address("Hans@XN--BCHER-KVA.DE")] } });
    await expect(runAction(forward, ctx(), { messageId: "orig-1", to: ["hans@bücher.de"] })).resolves.toBeDefined();
  });

  it("removes the unsent draft when Graph refuses the send, but not after a timeout", async () => {
    handler = forwardHandler({ send: (res) => graphError(res, 400, "ErrorInvalidRecipients", "bad recipient") });
    await expect(runAction(forward, ctx(), { messageId: "orig-1", to: ["dan@acme.com"] })).rejects.toMatchObject({
      status: 400,
      code: "ErrorInvalidRecipients",
    });
    expect(requests.at(-1)).toMatchObject({ method: "DELETE", url: "/v1.0/me/messages/draft-1" });

    requests = [];
    handler = forwardHandler({ send: () => undefined });
    const slow = {
      client: createOutlookMailClient({ baseUrl, getAccessToken: () => TOKEN, timeoutMs: 150 }),
      tenantVerifiedDomains: [],
    };
    await expect(runAction(forward, slow, { messageId: "orig-1", to: ["dan@acme.com"] })).rejects.toMatchObject({
      status: 504,
      kind: "timeout",
    });
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
  });
});

describe("outlook_mail.delete_message over REST", () => {
  it("reads the message and its attachments, then moves it to Deleted Items", async () => {
    handler = (req, res) => {
      if (req.url.includes("/attachments")) return json(res, 200, { value: [] });
      if (req.method === "GET") return json(res, 200, draftJson({ id: "m1", from: address("Dan@ACME.com") }));
      json(res, 201, { id: "m1" });
    };
    const { facts, result } = await runAction(
      deleteMessage,
      {
        client: createOutlookMailClient({ baseUrl, getAccessToken: () => TOKEN }),
        tenantVerifiedDomains: ["acme.com"],
      },
      { messageId: "m1" },
    );
    expect(facts).toEqual({
      sender_domain: "acme.com",
      external_sender: false,
      has_attachments: false,
      attachment_count: 0,
    });
    expect(result).toEqual({ id: "m1", folder: "deleteditems" });
    const move = requests.find((r) => r.method === "POST");
    expect(move).toMatchObject({ url: "/v1.0/me/messages/m1/move" });
    expect(JSON.parse(move!.body)).toEqual({ destinationId: "deleteditems" });
  });
});

describe("errors", () => {
  async function failure(promise: Promise<unknown>): Promise<OutlookMailApiError> {
    const error = await promise.then(
      () => {
        throw new Error("expected a failure");
      },
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(OutlookMailApiError);
    return error as OutlookMailApiError;
  }

  it("reads Graph's error envelope: status, code, message and request id, never the token", async () => {
    const error = await failure(client().getMessage("missing"));
    expect(error).toMatchObject({
      name: "OutlookMailApiError",
      status: 404,
      code: "ErrorItemNotFound",
      kind: "http",
      message: "The specified object was not found in the store.",
      requestId: "req-123",
    });
    expect(error.retryAfterSeconds).toBeUndefined();
    expect(JSON.stringify({ ...error, message: error.message })).not.toContain(TOKEN);

    handler = (_req, res) =>
      graphError(res, 401, "InvalidAuthenticationToken", "Access token has expired or is not yet valid.");
    expect(await failure(client().getMessage("m1"))).toMatchObject({ status: 401, code: "InvalidAuthenticationToken" });

    handler = (_req, res) =>
      graphError(res, 403, "ErrorAccessDenied", "Access is denied. Check credentials and try again.");
    expect(await failure(client().sendDraft("m1"))).toMatchObject({
      status: 403,
      code: "ErrorAccessDenied",
      kind: "http",
    });
  });

  it("maps throttling (429) to rate_limited with Retry-After, in seconds or as a date", async () => {
    handler = (_req, res) =>
      graphError(res, 429, "ApplicationThrottled", "Application is over its MailboxConcurrency limit.", {
        "Retry-After": "17",
      });
    expect(await failure(client().listMessages({ folder: "all", top: 1 }))).toMatchObject({
      status: 429,
      kind: "rate_limited",
      code: "ApplicationThrottled",
      retryAfterSeconds: 17,
      message: "Microsoft Graph throttled the request: Application is over its MailboxConcurrency limit.",
    });

    const at = new Date(Date.now() + 30_000).toUTCString();
    handler = (_req, res) => graphError(res, 429, "TooManyRequests", "slow down", { "Retry-After": at });
    const dated = await failure(client().listMessages({ folder: "all", top: 1 }));
    expect(dated.retryAfterSeconds).toBeGreaterThanOrEqual(28);
    expect(dated.retryAfterSeconds).toBeLessThanOrEqual(31);

    // A 503 with Retry-After keeps its status, with the wait attached.
    handler = (_req, res) => graphError(res, 503, "ServiceUnavailable", "busy", { "Retry-After": "5" });
    expect(await failure(client().getMessage("m1"))).toMatchObject({ status: 503, kind: "http", retryAfterSeconds: 5 });

    // A 429 without Retry-After is still rate_limited.
    handler = (_req, res) => json(res, 429, {});
    expect(await failure(client().getMessage("m1"))).toMatchObject({ status: 429, kind: "rate_limited" });
  });

  it("does not retry by itself: a throttled send is one request", async () => {
    handler = (_req, res) => graphError(res, 429, "TooManyRequests", "slow down", { "Retry-After": "1" });
    await failure(client().sendDraft("m1"));
    expect(requests).toHaveLength(1);
  });

  it("uses the status text for a body that is not Graph's envelope, and caps long messages", async () => {
    handler = (_req, res) => {
      res.writeHead(502, "Bad Gateway", { "Content-Type": "text/html" });
      res.end("<html>oops</html>");
    };
    expect(await failure(client().getMessage("m1"))).toMatchObject({ status: 502, message: "Bad Gateway" });

    handler = (_req, res) => graphError(res, 400, "ErrorInvalidRequest", "x".repeat(5_000));
    expect((await failure(client().getMessage("m1"))).message).toHaveLength(300);
  });

  it("a success body that is not the API's shape is a 502", async () => {
    handler = (_req, res) => json(res, 200, { unexpected: true });
    expect(await failure(client().getMessage("m1"))).toMatchObject({ status: 502, kind: "network" });

    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>sign in</html>");
    };
    expect(await failure(client().listMessages({ folder: "all", top: 1 }))).toMatchObject({ status: 502 });
  });

  it("times out a request Graph never answers", async () => {
    handler = () => {
      // Never respond.
    };
    const started = Date.now();
    const error = await failure(client({ timeoutMs: 100 }).getMessage("m1"));
    expect(error).toMatchObject({
      status: 504,
      kind: "timeout",
      message: "Microsoft Graph did not answer within 100 ms",
    });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("a server that cannot be reached is a 502", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const outlook = new OutlookMailRestClient({ baseUrl: `http://127.0.0.1:${port}`, getAccessToken: () => "t" });
    expect(await failure(outlook.getMessage("m1"))).toMatchObject({ status: 502, kind: "network" });
  });
});

describe("parseOutlookMailRetryAfter", () => {
  it("reads delta-seconds and HTTP dates, and ignores anything else", () => {
    const now = Date.parse("2026-12-02T10:00:00Z");
    expect(parseOutlookMailRetryAfter("120", now)).toBe(120);
    expect(parseOutlookMailRetryAfter("Wed, 02 Dec 2026 10:00:45 GMT", now)).toBe(45);
    expect(parseOutlookMailRetryAfter("Wed, 02 Dec 2026 09:00:00 GMT", now)).toBe(0);
    expect(parseOutlookMailRetryAfter(null, now)).toBeUndefined();
    expect(parseOutlookMailRetryAfter("soon", now)).toBeUndefined();
    expect(parseOutlookMailRetryAfter("", now)).toBeUndefined();
  });
});
