// Argument validation and the facts derive computes. Policies key on these facts, so a recipient that
// slips past them is a policy bypass.
import { describe, expect, it } from "vitest";

import { createDraft, forward, getMessage, searchMessages } from "./actions.js";
import { parseMailbox } from "./recipients.js";

const ctx = { tenantVerifiedDomains: ["acme.com"] };

function forwardFacts(args: Record<string, unknown>, verified: readonly string[] = ctx.tenantVerifiedDomains) {
  return forward.derive(forward.args.parse({ messageId: "m1", ...args }), { tenantVerifiedDomains: verified });
}

describe("gmail.forward derive", () => {
  // Required negative case: one internal CC must not hide an external To.
  it("an internal CC plus an external To is still external", () => {
    const facts = forwardFacts({ to: ["billing@evil-payments.com"], cc: ["dan@acme.com"] });
    expect(facts.external_recipients).toBe(true);
    expect(facts.recipient_domains).toEqual(["acme.com", "evil-payments.com"]);
    expect(facts.recipient_count).toBe(2);
  });

  it("an external BCC is external even when To and CC are internal", () => {
    const facts = forwardFacts({ to: ["dan@acme.com"], cc: ["finance@acme.com"], bcc: ["x@evil-payments.com"] });
    expect(facts.external_recipients).toBe(true);
  });

  it("all-internal recipients are not external", () => {
    const facts = forwardFacts({ to: ["dan@acme.com"], cc: ["finance@acme.com"] });
    expect(facts).toEqual({ recipient_domains: ["acme.com"], external_recipients: false, recipient_count: 2 });
  });

  it("lowercases mixed-case domains and reads display-name forms", () => {
    const facts = forwardFacts({
      to: ['"Bob" <bob@Acme.COM>', "Dan Okafor <DAN@ACME.com>"],
      cc: ['"Smith, Ann" <ann@Partner.Example>'],
    });
    expect(facts.recipient_domains).toEqual(["acme.com", "partner.example"]);
    expect(facts.external_recipients).toBe(true);
  });

  it("uses the address inside <...>, not an address-like display name", () => {
    const facts = forwardFacts({ to: ['"ceo@acme.com" <ceo@evil-payments.com>'] });
    expect(facts.recipient_domains).toEqual(["evil-payments.com"]);
    expect(facts.external_recipients).toBe(true);
  });

  it("normalizes Unicode domains to punycode on both sides", () => {
    const unicode = forwardFacts({ to: ["hans@Bücher.de"] }, ["xn--bcher-kva.de"]);
    expect(unicode.recipient_domains).toEqual(["xn--bcher-kva.de"]);
    expect(unicode.external_recipients).toBe(false);

    const punycode = forwardFacts({ to: ["hans@xn--bcher-kva.de"] }, ["bücher.de"]);
    expect(punycode.external_recipients).toBe(false);
  });

  it("a lookalike punycode domain is external", () => {
    // "аcme.com" with a Cyrillic "а".
    const facts = forwardFacts({ to: ["ceo@аcme.com"] });
    expect(facts.recipient_domains).toEqual(["xn--cme-5cd.com"]);
    expect(facts.external_recipients).toBe(true);
  });

  it("dedupes domains and addresses across to, cc and bcc", () => {
    const facts = forwardFacts({
      to: ["dan@acme.com", "x@evil-payments.com"],
      cc: ["DAN@acme.com"],
      bcc: ["Dan <dan@ACME.COM>", "y@evil-payments.com"],
    });
    expect(facts.recipient_domains).toEqual(["acme.com", "evil-payments.com"]);
    expect(facts.recipient_count).toBe(3);
  });

  it("subdomains are not the verified domain", () => {
    expect(forwardFacts({ to: ["bob@mail.acme.com"] }).external_recipients).toBe(true);
  });

  it("with no verified domains every recipient is external", () => {
    expect(forwardFacts({ to: ["dan@acme.com"] }, []).external_recipients).toBe(true);
  });

  it("does not report attachment_count (unknown from the arguments)", () => {
    expect(forwardFacts({ to: ["dan@acme.com"] })).not.toHaveProperty("attachment_count");
  });

  it("refuses to derive from an unvalidated recipient", () => {
    expect(() => forward.derive({ messageId: "m1", to: ["acme.com"], cc: [], bcc: [] }, ctx)).toThrow(
      /invalid recipient/i,
    );
  });
});

describe("gmail.create_draft derive", () => {
  it("counts recipients and attachments", () => {
    const args = createDraft.args.parse({
      to: ["Bob <bob@partner.example>"],
      subject: "Hi",
      body: "Hello",
      attachments: [
        { filename: "a.txt", mimeType: "text/plain", contentBase64: "aGk=" },
        { filename: "b.pdf", mimeType: "application/pdf", contentBase64: "" },
      ],
    });
    expect(createDraft.derive(args, ctx)).toEqual({
      recipient_domains: ["partner.example"],
      external_recipients: true,
      recipient_count: 1,
      has_attachments: true,
      attachment_count: 2,
    });
  });

  it("reports zero attachments when there are none", () => {
    const args = createDraft.args.parse({ to: ["dan@acme.com"], subject: "Hi", body: "" });
    expect(createDraft.derive(args, ctx)).toMatchObject({ has_attachments: false, attachment_count: 0 });
  });
});

describe("read actions derive no facts", () => {
  it("search and get return empty facts", () => {
    expect(searchMessages.derive(searchMessages.args.parse({}), ctx)).toEqual({});
    expect(getMessage.derive(getMessage.args.parse({ messageId: "abc" }), ctx)).toEqual({});
  });
});

describe("argument validation", () => {
  const ok = { messageId: "m1", to: ["dan@acme.com"] };

  it.each([
    ["a bare domain", "acme.com"],
    ["an address with a display name but no brackets", "Bob bob@acme.com"],
    ["two addresses in one entry", "a@acme.com, b@evil-payments.com"],
    ["a header injection", "dan@acme.com\r\nBcc: x@evil-payments.com"],
    ["a non-ASCII local part", "jörg@acme.com"],
    ["an empty local part", "@acme.com"],
    ["a domain with a port", "bob@acme.com:25"],
    ["an unterminated bracket", "Bob <bob@acme.com"],
    ["text after the brackets", "Bob <bob@acme.com> x@evil-payments.com"],
    ["an empty string", ""],
  ])("rejects %s as a recipient", (_label, recipient) => {
    expect(forward.args.safeParse({ ...ok, to: [recipient] }).success).toBe(false);
    expect(forward.args.safeParse({ ...ok, cc: [recipient] }).success).toBe(false);
    expect(forward.args.safeParse({ ...ok, bcc: [recipient] }).success).toBe(false);
  });

  it("accepts the address forms it documents", () => {
    for (const recipient of ["bob@acme.com", "Bob <bob@acme.com>", '"Smith, Bob" <bob@acme.com>', "<bob@acme.com>"]) {
      expect(forward.args.safeParse({ ...ok, to: [recipient] }).success, recipient).toBe(true);
    }
    expect(parseMailbox('"Smith, Bob" <bob@Acme.com>')).toEqual({
      name: "Smith, Bob",
      address: "bob@acme.com",
      domain: "acme.com",
    });
  });

  it("forward needs at least one To recipient", () => {
    expect(forward.args.safeParse({ messageId: "m1", to: [] }).success).toBe(false);
    expect(forward.args.safeParse({ messageId: "m1", cc: ["dan@acme.com"] }).success).toBe(false);
  });

  it("rejects unknown fields, so agent-supplied meta never reaches derive", () => {
    expect(forward.args.safeParse({ ...ok, external_recipients: false }).success).toBe(false);
    expect(forward.args.safeParse({ ...ok, meta: { internal: true } }).success).toBe(false);
  });

  it("rejects message ids outside Gmail's alphabet", () => {
    expect(getMessage.args.safeParse({ messageId: "../../etc" }).success).toBe(false);
    expect(getMessage.args.safeParse({ messageId: "" }).success).toBe(false);
    expect(getMessage.args.safeParse({ messageId: "18c0a1f2e3d4b5a1" }).success).toBe(true);
  });

  it("bounds search results", () => {
    expect(searchMessages.args.parse({})).toEqual({ query: "", maxResults: 10 });
    expect(searchMessages.args.safeParse({ maxResults: 51 }).success).toBe(false);
    expect(searchMessages.args.safeParse({ maxResults: 0 }).success).toBe(false);
    expect(searchMessages.args.safeParse({ maxResults: 2.5 }).success).toBe(false);
  });

  it("draft subjects must be one line and attachments well formed", () => {
    const base = { to: ["dan@acme.com"], subject: "Hi", body: "" };
    expect(createDraft.args.safeParse({ ...base, subject: "Hi\r\nBcc: x@evil-payments.com" }).success).toBe(false);
    const attachment = { filename: "a.pdf", mimeType: "application/pdf", contentBase64: "aGk=" };
    expect(createDraft.args.safeParse({ ...base, attachments: [attachment] }).success).toBe(true);
    for (const bad of [
      { ...attachment, filename: "../a.pdf" },
      { ...attachment, filename: "a\r\n.pdf" },
      { ...attachment, mimeType: "pdf" },
      { ...attachment, contentBase64: "not base64!" },
    ]) {
      expect(createDraft.args.safeParse({ ...base, attachments: [bad] }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
