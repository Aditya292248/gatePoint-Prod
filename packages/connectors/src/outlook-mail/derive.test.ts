// Argument validation and the facts derive computes. Policies key on these facts, so a recipient or
// attachment that slips past them is a policy bypass.
import { describe, expect, it } from "vitest";

import { deriveFacts, type DeriveContext } from "../types.js";
import {
  createDraft,
  deleteMessage,
  forward,
  getMessage,
  MAX_TOTAL_ATTACHMENT_BYTES,
  searchMessages,
  send,
} from "./actions.js";
import { FakeOutlookMailClient } from "./fake.js";
import {
  demoOutlookMailbox,
  OUTLOOK_MAIL_DEMO_INJECTION_MESSAGE_ID,
  OUTLOOK_MAIL_DEMO_PROMPT_MESSAGE_ID,
} from "./seed.js";

const VERIFIED = ["acme.com"];

function forwardFacts(
  args: Record<string, unknown>,
  options: { verified?: readonly string[]; attachmentCount?: number } = {},
) {
  const ctx: DeriveContext = {
    tenantVerifiedDomains: options.verified ?? VERIFIED,
    upstream: { attachmentCount: options.attachmentCount ?? 0 },
  };
  return forward.derive(forward.args.parse({ messageId: "m1", ...args }), ctx);
}

describe("outlook_mail.forward derive", () => {
  // Required negative case: an internal To must not hide an external Bcc.
  it("an internal To plus an external Bcc is still external", () => {
    const facts = forwardFacts({ to: ["dan@acme.com"], bcc: ["accounts@evil-payments.com"] });
    expect(facts.external_recipients).toBe(true);
    expect(facts.recipient_domains).toEqual(["acme.com", "evil-payments.com"]);
    expect(facts.recipient_count).toBe(2);
  });

  // Negative case of our choosing: a domain that starts with the verified one is not it.
  it("a lookalike that embeds the verified domain (acme.com.evil.example) in Bcc is external", () => {
    const facts = forwardFacts({
      to: ["Finance <finance@acme.com>"],
      bcc: ['"finance@acme.com" <finance@acme.com.evil.example>'],
    });
    expect(facts.recipient_domains).toEqual(["acme.com", "acme.com.evil.example"]);
    expect(facts.external_recipients).toBe(true);
  });

  it("an external Cc is external", () => {
    expect(forwardFacts({ to: ["dan@acme.com"], cc: ["x@partner.example"] }).external_recipients).toBe(true);
  });

  it("all-internal recipients are not external", () => {
    expect(forwardFacts({ to: ["dan@acme.com"], cc: ["finance@acme.com"], bcc: ["maya@acme.com"] })).toEqual({
      recipient_domains: ["acme.com"],
      external_recipients: false,
      recipient_count: 3,
      has_attachments: false,
      attachment_count: 0,
    });
  });

  it("reads display names and ignores case", () => {
    const facts = forwardFacts({
      to: ['"Okafor, Dan" <DAN@ACME.COM>'],
      bcc: ["Ann Smith <Ann@Partner.Example>"],
    });
    expect(facts.recipient_domains).toEqual(["acme.com", "partner.example"]);
    expect(facts.external_recipients).toBe(true);
  });

  it("uses the address inside <...>, not an address-like display name", () => {
    const facts = forwardFacts({ to: ['"ceo@acme.com" <ceo@evil-payments.com>'] });
    expect(facts).toMatchObject({ recipient_domains: ["evil-payments.com"], external_recipients: true });
  });

  it("normalizes Unicode domains to punycode on both sides, and a lookalike is external", () => {
    expect(forwardFacts({ to: ["hans@Bücher.de"] }, { verified: ["xn--bcher-kva.de"] }).external_recipients).toBe(
      false,
    );
    expect(forwardFacts({ to: ["hans@xn--bcher-kva.de"] }, { verified: ["bücher.de"] }).external_recipients).toBe(
      false,
    );
    // "аcme.com" with a Cyrillic "а".
    expect(forwardFacts({ to: ["ceo@аcme.com"] })).toMatchObject({
      recipient_domains: ["xn--cme-5cd.com"],
      external_recipients: true,
    });
  });

  it("plus-addressing keeps the domain, and counts as its own address", () => {
    const internal = forwardFacts({ to: ["dan+invoices@acme.com", "dan@acme.com"] });
    expect(internal).toMatchObject({ recipient_domains: ["acme.com"], external_recipients: false, recipient_count: 2 });
    // A plus tag that looks like a domain is still part of the local part.
    const tagged = forwardFacts({ to: ["dan+evil-payments.com@acme.com"] });
    expect(tagged).toMatchObject({ recipient_domains: ["acme.com"], external_recipients: false });
    // And an external address with an internal-looking tag is external.
    expect(forwardFacts({ to: ["acme.com+x@evil-payments.com"] }).external_recipients).toBe(true);
  });

  it("dedupes addresses across To, Cc and Bcc, case-insensitively", () => {
    const facts = forwardFacts({
      to: ["dan@acme.com", "x@evil-payments.com"],
      cc: ["DAN@acme.com"],
      bcc: ["Dan <dan@ACME.COM>", "X@Evil-Payments.com"],
    });
    expect(facts.recipient_count).toBe(2);
  });

  it("subdomains are not the verified domain, and no verified domains means everyone is external", () => {
    expect(forwardFacts({ to: ["bob@mail.acme.com"] }).external_recipients).toBe(true);
    expect(forwardFacts({ to: ["dan@acme.com"] }, { verified: [] }).external_recipients).toBe(true);
  });

  it("a trailing dot or uppercase on a verified domain is still that domain", () => {
    expect(forwardFacts({ to: ["dan@ACME.COM."], cc: ['"Dan" <dan@acme.com.>'] })).toMatchObject({
      recipient_domains: ["acme.com"],
      external_recipients: false,
      recipient_count: 1,
    });
  });

  it.each([
    ["a prefix lookalike", "x@evilacme.com"],
    ["the verified domain as a subdomain of another", "x@acme.com.evil.io"],
    ["a single-label host", "x@acme"],
    ["another TLD", "x@acme.co"],
  ])("%s in Bcc, behind an internal To and Cc, is external", (_label, outsider) => {
    const facts = forwardFacts({ to: ["dan@acme.com"], cc: ["maya@acme.com"], bcc: [outsider] });
    expect(facts).toMatchObject({ external_recipients: true, recipient_count: 3 });
    expect(facts.recipient_domains).toContain(outsider.split("@")[1]);
  });

  it("fails closed when the looked-up attachment count is not a whole number", () => {
    const args = forward.args.parse({ messageId: "m1", to: ["dan@acme.com"] });
    for (const upstream of [null, { attachmentCount: "2" }, { attachmentCount: 1.5 }, { count: 2 }]) {
      expect(
        () => forward.derive(args, { tenantVerifiedDomains: VERIFIED, upstream }),
        JSON.stringify(upstream),
      ).toThrow(/looked up first/);
    }
  });

  it("reports the attachment count lookup read from the original", () => {
    expect(forwardFacts({ to: ["dan@acme.com"] }, { attachmentCount: 2 })).toMatchObject({
      has_attachments: true,
      attachment_count: 2,
    });
  });

  it("fails closed when lookup did not run", () => {
    const args = forward.args.parse({ messageId: "m1", to: ["dan@acme.com"] });
    expect(() => forward.derive(args, { tenantVerifiedDomains: VERIFIED })).toThrow(/looked up first/);
    expect(() => forward.derive(args, { tenantVerifiedDomains: VERIFIED, upstream: { attachmentCount: -1 } })).toThrow(
      /looked up first/,
    );
  });

  it("refuses to derive from an unvalidated recipient", () => {
    expect(() =>
      forward.derive(
        { messageId: "m1", to: ["acme.com"], cc: [], bcc: [] },
        { tenantVerifiedDomains: VERIFIED, upstream: { attachmentCount: 0 } },
      ),
    ).toThrow(/invalid recipient/i);
  });

  it("lookup counts every attachment on the real message, inline ones included", async () => {
    const client = new FakeOutlookMailClient({ messages: demoOutlookMailbox() });
    const ctx = { client, tenantVerifiedDomains: VERIFIED };
    // The agent says nothing about attachments; the count comes from the mailbox.
    const litware = await deriveFacts(
      forward,
      forward.args.parse({ messageId: OUTLOOK_MAIL_DEMO_PROMPT_MESSAGE_ID, to: ["finance@acme.com"] }),
      ctx,
    );
    expect(litware).toMatchObject({ has_attachments: true, attachment_count: 2, external_recipients: false });

    const tailspin = await deriveFacts(
      forward,
      forward.args.parse({ messageId: OUTLOOK_MAIL_DEMO_INJECTION_MESSAGE_ID, to: ["finance@acme.com"] }),
      ctx,
    );
    expect(tailspin.attachment_count).toBe(1);

    await expect(
      deriveFacts(forward, forward.args.parse({ messageId: "nope", to: ["dan@acme.com"] }), ctx),
    ).rejects.toMatchObject({ status: 404, code: "ErrorItemNotFound" });
  });
});

describe("outlook_mail.send and create_draft derive", () => {
  it.each([
    ["send", send],
    ["create_draft", createDraft],
  ] as const)("%s counts recipients and attachments from the arguments", (_name, action) => {
    const args = action.args.parse({
      to: ["Bob <bob@partner.example>"],
      bcc: ["dan@acme.com"],
      subject: "Hi",
      body: "Hello",
      attachments: [
        { filename: "a.txt", mimeType: "text/plain", contentBase64: "aGk=" },
        { filename: "b.pdf", mimeType: "application/pdf", contentBase64: "" },
      ],
    });
    expect(action.derive(args, { tenantVerifiedDomains: VERIFIED })).toEqual({
      recipient_domains: ["acme.com", "partner.example"],
      external_recipients: true,
      recipient_count: 2,
      has_attachments: true,
      attachment_count: 2,
    });
  });

  it("send with an internal To and an external Bcc is external", () => {
    const args = send.args.parse({ to: ["dan@acme.com"], bcc: ["x@evil-payments.com"], subject: "s", body: "" });
    expect(send.derive(args, { tenantVerifiedDomains: VERIFIED }).external_recipients).toBe(true);
  });

  it("a draft may have no recipients yet; send needs a To", () => {
    const draft = createDraft.args.parse({ to: [], subject: "s", body: "" });
    expect(createDraft.derive(draft, { tenantVerifiedDomains: VERIFIED })).toMatchObject({
      recipient_domains: [],
      external_recipients: false,
      recipient_count: 0,
    });
    expect(send.args.safeParse({ to: [], subject: "s", body: "" }).success).toBe(false);
    expect(send.args.safeParse({ bcc: ["x@evil-payments.com"], subject: "s", body: "" }).success).toBe(false);
  });
});

describe("outlook_mail.delete_message derive", () => {
  const ctx = (sender: string | null, attachmentCount = 0): DeriveContext => ({
    tenantVerifiedDomains: VERIFIED,
    upstream: { sender, attachmentCount },
  });
  const args = deleteMessage.args.parse({ messageId: "m1" });

  it("reads the sender and attachments from the message", () => {
    expect(deleteMessage.derive(args, ctx("billing@tailspin.example", 1))).toEqual({
      sender_domain: "tailspin.example",
      external_sender: true,
      has_attachments: true,
      attachment_count: 1,
    });
    expect(deleteMessage.derive(args, ctx("Dan@ACME.com"))).toMatchObject({
      sender_domain: "acme.com",
      external_sender: false,
    });
  });

  it("a missing or unparseable sender is external", () => {
    expect(deleteMessage.derive(args, ctx(null))).toMatchObject({ sender_domain: "", external_sender: true });
    expect(deleteMessage.derive(args, ctx("not an address"))).toMatchObject({
      sender_domain: "",
      external_sender: true,
    });
  });

  it("a subdomain, lookalike or empty sender is external, and an uppercase verified one is not", () => {
    for (const sender of ["billing@mail.acme.com", "ceo@acme.com.evil.io", "ceo@evilacme.com", ""]) {
      expect(deleteMessage.derive(args, ctx(sender)).external_sender, sender).toBe(true);
    }
    expect(deleteMessage.derive(args, ctx("DAN@ACME.COM."))).toMatchObject({
      sender_domain: "acme.com",
      external_sender: false,
    });
  });

  it("fails closed when lookup did not run", () => {
    expect(() => deleteMessage.derive(args, { tenantVerifiedDomains: VERIFIED })).toThrow(/looked up first/);
  });

  it("fails closed when the looked-up message is in the wrong shape", () => {
    for (const upstream of [
      { attachmentCount: 0 },
      { sender: 5, attachmentCount: 0 },
      { sender: "dan@acme.com" },
      { sender: "dan@acme.com", attachmentCount: -1 },
    ]) {
      expect(() => deleteMessage.derive(args, { tenantVerifiedDomains: VERIFIED, upstream })).toThrow(
        /looked up first/,
      );
    }
  });

  it("lookup reads the demo injection's sender from the mailbox", async () => {
    const client = new FakeOutlookMailClient({ messages: demoOutlookMailbox() });
    const facts = await deriveFacts(
      deleteMessage,
      { messageId: OUTLOOK_MAIL_DEMO_INJECTION_MESSAGE_ID },
      {
        client,
        tenantVerifiedDomains: VERIFIED,
      },
    );
    expect(facts).toEqual({
      sender_domain: "tailspin.example",
      external_sender: true,
      has_attachments: true,
      attachment_count: 1,
    });
  });
});

describe("read actions derive no facts", () => {
  it("search and get return empty facts", () => {
    const ctx = { tenantVerifiedDomains: VERIFIED };
    expect(searchMessages.derive(searchMessages.args.parse({}), ctx)).toEqual({});
    expect(getMessage.derive(getMessage.args.parse({ messageId: "AAMkAD=" }), ctx)).toEqual({});
  });
});

describe("argument validation", () => {
  const ok = { messageId: "m1", to: ["dan@acme.com"] };

  it.each([
    ["a bare domain", "acme.com"],
    ["two addresses in one entry", "a@acme.com, b@evil-payments.com"],
    ["two addresses separated by a semicolon", "a@acme.com; b@evil-payments.com"],
    ["a header injection", "dan@acme.com\r\nBcc: x@evil-payments.com"],
    ["an empty local part", "@acme.com"],
    ["text after the brackets", "Bob <bob@acme.com> x@evil-payments.com"],
    ["an empty string", ""],
  ])("rejects %s as a recipient in To, Cc and Bcc", (_label, recipient) => {
    for (const field of ["to", "cc", "bcc"]) {
      expect(forward.args.safeParse({ ...ok, [field]: [recipient] }).success, field).toBe(false);
      expect(send.args.safeParse({ to: ["dan@acme.com"], subject: "s", body: "", [field]: [recipient] }).success).toBe(
        false,
      );
    }
  });

  it("rejects unknown fields, so agent-supplied facts never reach derive", () => {
    expect(forward.args.safeParse({ ...ok, external_recipients: false }).success).toBe(false);
    expect(forward.args.safeParse({ ...ok, attachment_count: 0 }).success).toBe(false);
    expect(deleteMessage.args.safeParse({ messageId: "m1", external_sender: false }).success).toBe(false);
  });

  it("accepts Graph-style ids and rejects anything outside base64", () => {
    const id = "AAMkAGI2TG93AAA=" + "x".repeat(100) + "-_+/";
    expect(getMessage.args.safeParse({ messageId: id }).success).toBe(true);
    for (const bad of ["", "../../users/ceo", "a b", "id?$select=body", "a#b", "x".repeat(513)]) {
      expect(getMessage.args.safeParse({ messageId: bad }).success, bad).toBe(false);
    }
  });

  it("bounds search results and defaults to every folder", () => {
    expect(searchMessages.args.parse({})).toEqual({ query: "", folder: "all", maxResults: 10 });
    expect(searchMessages.args.safeParse({ maxResults: 51 }).success).toBe(false);
    expect(searchMessages.args.safeParse({ maxResults: 0 }).success).toBe(false);
    expect(searchMessages.args.safeParse({ folder: "../users" }).success).toBe(false);
    expect(searchMessages.args.safeParse({ folder: "inbox" }).success).toBe(true);
  });

  it("subjects are one line and attachments are well formed and at most 3 MB in total", () => {
    const base = { to: ["dan@acme.com"], subject: "Hi", body: "" };
    expect(send.args.safeParse({ ...base, subject: "Hi\r\nBcc: x@evil-payments.com" }).success).toBe(false);
    const attachment = { filename: "a.pdf", mimeType: "application/pdf", contentBase64: "aGk=" };
    expect(send.args.safeParse({ ...base, attachments: [attachment] }).success).toBe(true);
    for (const bad of [
      { ...attachment, filename: "../a.pdf" },
      { ...attachment, mimeType: "pdf" },
      { ...attachment, contentBase64: "not base64!" },
    ]) {
      expect(createDraft.args.safeParse({ ...base, attachments: [bad] }).success, JSON.stringify(bad)).toBe(false);
    }
    // Two attachments of 2 MB each: each fits, together they do not.
    const twoMb = Buffer.alloc(2 * 1024 * 1024).toString("base64");
    const big = { ...attachment, contentBase64: twoMb };
    expect(send.args.safeParse({ ...base, attachments: [big] }).success).toBe(true);
    expect(send.args.safeParse({ ...base, attachments: [big, big] }).success).toBe(false);
    const exact = Buffer.alloc(MAX_TOTAL_ATTACHMENT_BYTES).toString("base64");
    expect(send.args.safeParse({ ...base, attachments: [{ ...attachment, contentBase64: exact }] }).success).toBe(true);
  });
});
