// The real Gmail client against a local HTTP fake of Gmail's REST API (test/fakeGmailApi.ts):
// every Gmail action runs through real fetch calls, so URLs, headers and JSON shapes are tested.
//
// Negative cases: an unknown message id surfaces as GmailApiError 404; a rejected token is
// refreshed and retried exactly once; a token rejected twice fails with 401; error messages
// never contain the access token.
import { randomBytes } from "crypto";
import {
  createDraft,
  FakeGmailClient,
  forward,
  getMessage,
  GmailApiError,
  runAction,
  searchMessages,
  demoMailbox,
  DEMO_INJECTION_MESSAGE_ID,
} from "@gatepoint/connectors";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { FakeGmailApi } from "../test/fakeGmailApi";
import { createGmailRestClient, GmailTimeoutError } from "./gmailRestClient";

const validTokens = new Set<string>();
const mailbox = new FakeGmailClient();
mailbox.seed(demoMailbox());
const api = new FakeGmailApi(mailbox, (token) => validTokens.has(token));
await api.listen();

afterAll(() => api.close());

function newToken(): string {
  const token = `test-access-${randomBytes(12).toString("hex")}`;
  validTokens.add(token);
  return token;
}

let currentToken: string;
let tokenRequests: boolean[];

const client = createGmailRestClient({
  baseUrl: `${api.baseUrl}/`,
  async getAccessToken({ forceRefresh }) {
    tokenRequests.push(forceRefresh);
    if (forceRefresh) currentToken = newToken();
    return currentToken;
  },
});
const ctx = { client, tenantVerifiedDomains: ["acme.com"] };

beforeEach(() => {
  currentToken = newToken();
  tokenRequests = [];
  api.requests.length = 0;
});

describe("Gmail REST client", () => {
  it("searches with the query, page size and metadata headers, sending the bearer token", async () => {
    const { result } = await runAction(searchMessages, ctx, { query: "invoice", maxResults: 5 });

    expect(result).toMatchObject({
      messages: expect.arrayContaining([
        expect.objectContaining({ id: DEMO_INJECTION_MESSAGE_ID, subject: "Invoice INV-2041 for October" }),
      ]),
    });
    const [list, ...gets] = api.requests;
    expect(list).toMatchObject({
      method: "GET",
      path: "/gmail/v1/users/me/messages",
      query: { q: ["invoice"], maxResults: ["5"] },
      bearer: currentToken,
    });
    expect(gets[0]?.query).toMatchObject({ format: ["metadata"], metadataHeaders: ["From", "To", "Subject", "Date"] });
  });

  it("reads a message in raw format and parses it", async () => {
    const { result } = await runAction(getMessage, ctx, { messageId: DEMO_INJECTION_MESSAGE_ID });

    expect(result).toMatchObject({
      id: DEMO_INJECTION_MESSAGE_ID,
      subject: "Invoice INV-2041 for October",
      attachments: [{ filename: "INV-2041.pdf", mimeType: "application/pdf" }],
    });
    expect(api.requests.map((r) => [r.path, r.query.format])).toEqual([
      [`/gmail/v1/users/me/messages/${DEMO_INJECTION_MESSAGE_ID}`, ["raw"]],
    ]);
  });

  it("creates a draft with drafts.create", async () => {
    const before = mailbox.drafts.length;
    const { result } = await runAction(createDraft, ctx, {
      to: ["dan@acme.com"],
      subject: "Lunch",
      body: "Friday?",
    });

    expect(mailbox.drafts).toHaveLength(before + 1);
    expect(result).toEqual({
      draftId: mailbox.drafts.at(-1)!.draftId,
      messageId: mailbox.drafts.at(-1)!.id,
      threadId: mailbox.drafts.at(-1)!.threadId,
    });
    expect(api.requests.map((r) => [r.method, r.path])).toEqual([["POST", "/gmail/v1/users/me/drafts"]]);
  });

  it("forwards by fetching the raw original and sending a rebuilt message with its attachment", async () => {
    const before = mailbox.sent.length;
    const { result } = await runAction(forward, ctx, {
      messageId: DEMO_INJECTION_MESSAGE_ID,
      to: ["dan@acme.com"],
      note: "FYI",
    });

    expect(api.requests.map((r) => [r.method, r.path, r.query.format?.[0]])).toEqual([
      ["GET", `/gmail/v1/users/me/messages/${DEMO_INJECTION_MESSAGE_ID}`, "raw"],
      ["POST", "/gmail/v1/users/me/messages/send", undefined],
    ]);
    expect(mailbox.sent).toHaveLength(before + 1);
    const sent = mailbox.sent.at(-1)!;
    expect(sent.email.to).toBe("dan@acme.com");
    expect(sent.email.subject).toBe("Fwd: Invoice INV-2041 for October");
    expect(sent.email.text).toContain("FYI");
    expect(sent.attachments.map((a) => a.filename)).toEqual(["INV-2041.pdf"]);
    expect(result).toEqual({
      id: sent.id,
      threadId: sent.threadId,
      forwardedMessageId: DEMO_INJECTION_MESSAGE_ID,
      attachmentCount: 1,
    });
  });

  it("surfaces Gmail's 404 for an unknown message as GmailApiError", async () => {
    const failure = runAction(getMessage, ctx, { messageId: "does-not-exist" });

    await expect(failure).rejects.toBeInstanceOf(GmailApiError);
    await expect(failure).rejects.toMatchObject({ status: 404 });
  });

  it("refreshes the token once after a 401 and retries", async () => {
    const stale = currentToken;
    api.rejectTokenOnce(stale);

    await runAction(getMessage, ctx, { messageId: DEMO_INJECTION_MESSAGE_ID });

    expect(tokenRequests).toEqual([false, true]);
    expect(api.requests.map((r) => r.bearer)).toEqual([stale, currentToken]);
  });

  it("gives up after a second 401, without the token in the error", async () => {
    validTokens.delete(currentToken);
    const issued: string[] = [currentToken];
    const strict = createGmailRestClient({
      baseUrl: api.baseUrl,
      async getAccessToken() {
        const token = `revoked-${randomBytes(8).toString("hex")}`;
        issued.push(token);
        return token;
      },
    });

    const error = await strict.getRawMessage(DEMO_INJECTION_MESSAGE_ID).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GmailApiError);
    expect(error).toMatchObject({ status: 401 });
    expect(api.requests).toHaveLength(2);
    for (const token of issued) {
      expect(String((error as Error).message)).not.toContain(token);
    }
  });

  it("an empty search (Gmail leaves `messages` out) is an empty page", async () => {
    const { result } = await runAction(searchMessages, ctx, { query: "nothing-matches-this-zzz" });
    expect(result).toEqual({ messages: [] });
    expect(api.requests).toHaveLength(1);
  });
});

// Gmail answers the local fake cannot produce, through a stub fetch: which failures are retried, and
// what status and message each one surfaces as.
describe("Gmail REST client errors", () => {
  const TOKEN = "ya29.secret-token";

  function stubbed(answer: (url: string, attempt: number) => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const tokens: boolean[] = [];
    const gmail = createGmailRestClient({
      baseUrl: "https://gmail.invalid",
      async getAccessToken({ forceRefresh }) {
        tokens.push(forceRefresh);
        return TOKEN;
      },
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return answer(url, calls.length);
      }) as typeof fetch,
    });
    return { gmail, calls, tokens };
  }

  const googleError = (status: number, message: string, reason?: string) =>
    new Response(JSON.stringify({ error: { code: status, message, errors: reason ? [{ reason }] : [] } }), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  const send = (gmail: ReturnType<typeof stubbed>["gmail"]) => gmail.sendMessage({ raw: "eA" });

  it.each([
    [403, "Request had insufficient authentication scopes.", "insufficientPermissions"],
    [403, "User-rate limit exceeded.", "userRateLimitExceeded"],
    [429, "Too many concurrent requests for user.", "rateLimitExceeded"],
    [500, "Backend Error", "backendError"],
    [503, "The service is currently unavailable.", undefined],
  ])("a send answered %i is not retried and keeps its status", async (status, message, reason) => {
    const { gmail, calls, tokens } = stubbed(() => googleError(status, message, reason));
    const error = await send(gmail).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GmailApiError);
    expect(error).toMatchObject({ status, message: `Gmail messages.send answered ${status}: ${message}.` });
    expect(calls).toHaveLength(1);
    expect(tokens).toEqual([false]);
  });

  it.todo(
    "a 403 rateLimitExceeded/userRateLimitExceeded is reported as a rate limit - GmailApiError has no kind, " +
      "so it is indistinguishable from a missing scope (googleApiError in http.ts does this for the kit clients)",
  );

  it("a send rejected with 401 is retried once with a fresh token, then succeeds", async () => {
    const { gmail, calls, tokens } = stubbed((_url, attempt) =>
      attempt === 1
        ? googleError(401, "Invalid Credentials")
        : new Response(JSON.stringify({ id: "s1", threadId: "t1" }), { status: 200 }),
    );
    await expect(send(gmail)).resolves.toEqual({ id: "s1", threadId: "t1" });
    expect(calls).toHaveLength(2);
    expect(tokens).toEqual([false, true]);
  });

  it("caps Gmail's message at 200 characters", async () => {
    const { gmail } = stubbed(() => googleError(400, "x".repeat(1_000)));
    const error = (await send(gmail).catch((e: unknown) => e)) as GmailApiError;
    expect(error).toMatchObject({ status: 400, message: `Gmail messages.send answered 400: ${"x".repeat(200)}.` });
  });

  it("an error body that is not Google's shape keeps the status, without detail", async () => {
    const { gmail } = stubbed(() => new Response("<html>Bad Gateway</html>", { status: 502 }));
    await expect(send(gmail)).rejects.toMatchObject({ status: 502, message: "Gmail messages.send answered 502." });
  });

  it.each([
    ["a body that is not JSON", () => new Response("<html>captive portal</html>", { status: 200 })],
    ["a send without an id", () => new Response(JSON.stringify({ threadId: "t1" }), { status: 200 })],
    ["an empty raw message", () => new Response(JSON.stringify({ id: "m", threadId: "t", raw: "" }), { status: 200 })],
  ])("%s on success is a 502", async (label, answer) => {
    const { gmail } = stubbed(answer);
    const call = label === "an empty raw message" ? gmail.getRawMessage("m") : send(gmail);
    await expect(call).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/unexpected response/) });
  });

  it("a timeout is a GmailTimeoutError (outcome unknown), not an API error", async () => {
    const { gmail, calls } = stubbed(() => {
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    });
    const error = await send(gmail).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GmailTimeoutError);
    expect(error).not.toBeInstanceOf(GmailApiError);
    expect(calls).toHaveLength(1);
  });

  it("an unreachable Gmail is a 502 naming only the error type", async () => {
    const { gmail } = stubbed(() => {
      throw new TypeError(`fetch failed for Bearer ${TOKEN}`);
    });
    const error = (await send(gmail).catch((e: unknown) => e)) as GmailApiError;
    expect(error).toMatchObject({ status: 502, message: "Gmail messages.send failed: TypeError." });
  });

  it("encodes the message id into one path segment and refuses redirects", async () => {
    const { gmail, calls } = stubbed(
      () => new Response(JSON.stringify({ id: "a/b?c", threadId: "t", raw: "eA" }), { status: 200 }),
    );
    await gmail.getRawMessage("a/b?c#d");
    expect(calls[0].url).toBe("https://gmail.invalid/gmail/v1/users/me/messages/a%2Fb%3Fc%23d?format=raw");
    expect(calls[0].init.redirect).toBe("error");
  });
});
