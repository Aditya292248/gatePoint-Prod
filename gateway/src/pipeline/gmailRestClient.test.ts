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
import { createGmailRestClient } from "./gmailRestClient";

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
});
