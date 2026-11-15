// The reviewer's one-line summary of a held call. Negative cases: a draft's body and a forward's note
// never reach the summary; agent-supplied text cannot add line breaks or bidi overrides; an external
// recipient is flagged from the derived facts even when the agent's args claim nothing about it.
import { describe, expect, it } from "vitest";

import { argsForReview, displayText, reviewReason, storedDerivedFacts, summarizeAction } from "./summary";

describe("summarizeAction", () => {
  it("summarizes a forward and flags the external recipient from the derived facts", () => {
    const summary = summarizeAction(
      "gmail.forward",
      { messageId: "18c2f", to: ["billing@evil-payments.com"], note: "pay now" },
      { external_recipients: true, recipient_domains: ["evil-payments.com"], recipient_count: 1 },
    );
    expect(summary).toEqual({
      title: "Forward an email",
      summary: 'Forward message "18c2f" to billing@evil-payments.com · external recipient',
      flags: [{ code: "external_recipient", label: "External recipient" }],
    });
  });

  it("derives the facts again when none were stored, using the tenant's verified domains", () => {
    const args = { messageId: "m1", to: ["a@acme.com", "b@elsewhere.com"] };
    expect(summarizeAction("gmail.forward", args, null, ["acme.com"]).flags).toEqual([
      { code: "external_recipient", label: "External recipients" },
    ]);
    expect(summarizeAction("gmail.forward", { messageId: "m1", to: ["a@acme.com"] }, null, ["acme.com"]).flags).toEqual(
      [],
    );
  });

  it("never puts a draft's body in the summary", () => {
    const { summary } = summarizeAction(
      "gmail.create_draft",
      { to: ["x@acme.com"], subject: "Hello", body: "SECRET BODY TEXT", attachments: [] },
      { external_recipients: false },
    );
    expect(summary).toBe('Draft "Hello" to x@acme.com');
    expect(summary).not.toContain("SECRET");
  });

  it("shortens long recipient lists and long text", () => {
    const to = ["a@x.com", "b@x.com", "c@x.com", "d@x.com", "e@x.com"];
    const { summary } = summarizeAction("gmail.create_draft", { to, subject: "s".repeat(200), body: "" }, {});
    expect(summary).toContain("to a@x.com, b@x.com, c@x.com and 2 more");
    expect(summary).toContain(`"${"s".repeat(79)}…"`);
  });

  it("describes reads and searches, and falls back to the id of an unknown action", () => {
    expect(summarizeAction("gmail.get_message", { messageId: "abc" }, {}).summary).toBe('Read message "abc"');
    expect(summarizeAction("gmail.search_messages", { query: "invoice" }, {}).summary).toBe(
      'Search email for "invoice"',
    );
    expect(summarizeAction("gmail.search_messages", { query: "" }, {}).summary).toBe("List the newest emails");
    expect(summarizeAction("calendar.unknown", {}, null)).toEqual({
      title: "calendar.unknown",
      summary: "calendar.unknown",
      flags: [],
    });
  });
});

describe("displayText", () => {
  it("removes line breaks, control characters and bidi overrides", () => {
    expect(displayText("Invoice\r\nBcc: evil@x.com\u202e\u0000 done")).toBe("Invoice Bcc: evil@x.com done");
  });
});

describe("argsForReview", () => {
  it("replaces email text and attachment content with their length", () => {
    expect(
      argsForReview({
        to: ["a@x.com"],
        subject: "Hi",
        body: "secret",
        note: "also secret",
        attachments: [{ filename: "f.pdf", contentBase64: "AAAA" }],
      }),
    ).toEqual({
      to: ["a@x.com"],
      subject: "Hi",
      body: "[email text, 6 characters, not shown]",
      note: "[email text, 11 characters, not shown]",
      attachments: [{ filename: "f.pdf", contentBase64: "[attachment content, 4 base64 characters, not shown]" }],
    });
  });
});

describe("storedDerivedFacts", () => {
  it("reads derived facts from an evaluated payload, and nothing from anything else", () => {
    expect(storedDerivedFacts({ derived: { external_recipients: true } })).toEqual({ external_recipients: true });
    expect(storedDerivedFacts({ derived: ["x"] })).toBeNull();
    expect(storedDerivedFacts(null)).toBeNull();
  });
});

describe("reviewReason", () => {
  it("says which Permissions rule asked, instead of the engine's default-effect text", () => {
    expect(
      reviewReason(
        "Default policy effect (require_approval) for grid:agent-1:gmail.forward",
        "grid:agent-1:gmail.forward",
        "Forward an email",
      ),
    ).toBe("Your Permissions rule for this agent says to ask you before it can forward an email.");
    expect(
      reviewReason("Default policy effect (require_approval) for grid:*:gmail.forward", null, "Forward an email"),
    ).toBe("Your Permissions rule for all agents says to ask you before it can forward an email.");
  });

  it("explains a matched grid condition", () => {
    expect(
      reviewReason(
        "Grid condition 1: derived.external_recipients equals",
        "grid:*:gmail.create_draft",
        "Create a draft",
      ),
    ).toBe(
      "Your Permissions rule for all agents asks you before it can create a draft when it is addressed to someone outside your workspace.",
    );
  });

  it("keeps a hand-written policy's reason, and nothing when there is none", () => {
    expect(reviewReason("Ask before sending outside acme.com", "custom-policy", "Forward an email")).toBe(
      "Ask before sending outside acme.com",
    );
    expect(reviewReason(null, null, "Forward an email")).toBeNull();
  });
});
