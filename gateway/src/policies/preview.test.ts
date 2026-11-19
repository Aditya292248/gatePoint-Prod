// The parts of the rule preview that need no database: what a call was decided as then, and the
// one-line summary, which must carry only derived facts (never subjects, queries, ids or addresses).
import { describe, expect, it } from "vitest";

import { previewSummary, thenEffect } from "./preview";

describe("thenEffect", () => {
  it("uses the decision stored with the call, whatever the status became", () => {
    expect(thenEffect({ status: "SUCCEEDED", meta: { decision: { effect: "require_approval" } } })).toBe("ASK");
    expect(thenEffect({ status: "DENIED", meta: { decision: { effect: "require_approval" } } })).toBe("ASK");
    expect(thenEffect({ status: "SUCCEEDED", meta: { decision: { effect: "deny" } } })).toBe("BLOCK");
  });

  it("falls back to the status when no decision was stored", () => {
    expect(thenEffect({ status: "DENIED", meta: null })).toBe("BLOCK");
    expect(thenEffect({ status: "APPROVAL_PENDING", meta: {} })).toBe("ASK");
    expect(thenEffect({ status: "SUCCEEDED", meta: { decision: { effect: "bogus" } } })).toBe("ALLOW");
    expect(thenEffect({ status: "FAILED", meta: null })).toBe("ALLOW");
  });
});

describe("previewSummary", () => {
  const secrets = {
    args: { subject: "SECRET-SUBJECT", query: "SECRET-QUERY", messageId: "SECRET-ID", to: ["ceo@evil.example"] },
  };

  it("describes a forward and a draft by recipient domains, outside flag and attachments", () => {
    const derived = {
      recipient_domains: ["evil.example", "acme.com"],
      recipient_count: 2,
      external_recipients: true,
      attachment_count: 1,
    };
    expect(previewSummary("gmail.forward", { ...secrets, derived })).toBe(
      "Forward to 2 recipients at evil.example, acme.com · outside your organization · 1 attachment",
    );
    expect(
      previewSummary("gmail.create_draft", { ...secrets, derived: { ...derived, external_recipients: false } }),
    ).toBe("Draft to 2 recipients at evil.example, acme.com · 1 attachment");
  });

  it("never shows message ids, subjects, search text or addresses for any action", () => {
    for (const action of [
      "gmail.forward",
      "gmail.create_draft",
      "gmail.get_message",
      "gmail.search_messages",
      "x.other",
    ]) {
      const text = previewSummary(action, { ...secrets, derived: {} });
      expect(text).not.toMatch(/SECRET|ceo@/);
    }
    expect(previewSummary("gmail.get_message", secrets)).toBe("Read an email");
    expect(previewSummary("gmail.search_messages", secrets)).toBe("Searched email");
  });
});
