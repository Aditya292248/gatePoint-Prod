// The plain-language line for each decision kind, from payloads shaped like the ones the gateway
// writes. Negative cases: names the context cannot resolve (a former member, a deleted agent) fall
// back to neutral words instead of ids; a forward's note and body are never read from its args.
import { describe, expect, it } from "vitest";

import { callArgsSummary, describeEntry, type DescribeContext } from "./describe";

const names: Record<string, string> = { agent1: "Claude", user1: "Priya", user2: "Aditya" };
const ctx = (call?: DescribeContext["call"]): DescribeContext => ({
  call,
  agentName: (id) => (id ? (names[id] ?? null) : null),
  userName: (id) => (id ? (names[id] ?? null) : null),
});

describe("describeEntry", () => {
  it("names the agent, the user and the recipients of a request", () => {
    const call = {
      agentId: "agent1",
      userId: "user1",
      actionId: "gmail.forward",
      to: ["a@x.com", "b@y.com"],
      subject: null,
    };
    expect(
      describeEntry("call.requested", { actionId: "gmail.forward", agentId: "agent1", userId: "user1" }, ctx(call)),
    ).toEqual({ line: "Claude · Priya asked to forward an email to a@x.com and 1 other", tone: "neutral" });

    const draft = { ...call, actionId: "gmail.create_draft", to: ["finance@acme.com"], subject: "Overdue invoices" };
    expect(describeEntry("call.requested", { actionId: "gmail.create_draft" }, ctx(draft)).line).toBe(
      "Claude · Priya asked to save a draft 'Overdue invoices' to finance@acme.com",
    );
  });

  it("falls back to the derived recipient domains when the call is gone", () => {
    const payload = {
      actionId: "gmail.forward",
      agentId: "gone",
      userId: "gone",
      derived: { recipient_domains: ["evil-payments.com"], external_recipients: true },
    };
    expect(describeEntry("call.requested", payload, ctx()).line).toBe(
      "An agent asked to forward an email to an address at evil-payments.com",
    );
  });

  it("describes policy decisions by rule, grid cell, policy or default", () => {
    expect(describeEntry("policy.decided", { effect: "deny", ruleId: "block-all", reason: null }, ctx())).toEqual({
      line: "Rule 'block-all' matched → Block",
      tone: "block",
    });
    expect(
      describeEntry("policy.decided", { effect: "allow", policyIdentifier: "grid:*:gmail.search_messages" }, ctx()),
    ).toEqual({ line: "Gmail search is set to Allow for all agents", tone: "allow" });
    expect(
      describeEntry("policy.decided", { effect: "require_approval", policyIdentifier: "finance" }, ctx()).line,
    ).toBe("Policy 'finance' decided → Ask");
    expect(describeEntry("policy.decided", { effect: "deny", policyIdentifier: null }, ctx()).line).toBe(
      "No rule applied, so the default → Block",
    );
  });

  it("describes an Ask call denied by the approval cap, whatever rule asked", () => {
    const payload = {
      effect: "deny",
      reason: "too_many_pending_approvals",
      policyEffect: "require_approval",
      ruleId: "external-recipients",
      approvalCap: { limit: "agent", cap: 10, pending: 10 },
    };
    expect(describeEntry("policy.decided", payload, ctx())).toEqual({
      line: "Ask → Block: 10 approvals were already waiting for this agent",
      tone: "block",
    });
    expect(
      describeEntry("policy.decided", { ...payload, approvalCap: { limit: "tenant", cap: 1, pending: 1 } }, ctx()).line,
    ).toBe("Ask → Block: 1 approval was already waiting in the workspace");
    expect(describeEntry("policy.decided", { effect: "deny", reason: "too_many_pending_approvals" }, ctx()).line).toBe(
      "Ask → Block: Too many approvals were already waiting",
    );
  });

  it("describes approvals by channel and reviewer", () => {
    expect(
      describeEntry("approval.decided", { decision: "approved", decidedVia: "slack", decidedByUserId: "user2" }, ctx()),
    ).toEqual({ line: "Approved by Aditya in Slack", tone: "allow" });
    expect(
      describeEntry("approval.decided", { decision: "denied", decidedVia: "dashboard", actorKind: "root" }, ctx()).line,
    ).toBe("Denied by an operator (root token) in the dashboard");
    expect(
      describeEntry("approval.decided", { decision: "denied", decidedVia: "dashboard", decidedByUserId: "left" }, ctx())
        .line,
    ).toBe("Denied by a former member in the dashboard");
    expect(
      describeEntry("approval.decided", { decision: "denied", reason: "expired", decidedVia: "system" }, ctx()),
    ).toEqual({ line: "Expired: nobody approved it in time, so it did not run", tone: "block" });
  });

  it("describes outcomes", () => {
    expect(
      describeEntry("call.executed", { actionId: "gmail.forward", outcome: "succeeded", durationMs: 212 }, ctx()),
    ).toEqual({ line: "Gmail forward ran in 212 ms", tone: "allow" });
    expect(
      describeEntry(
        "call.executed",
        { actionId: "gmail.forward", outcome: "failed", upstreamCompleted: false, errorCode: "upstream_error" },
        ctx(),
      ),
    ).toEqual({ line: "Gmail forward failed (upstream_error)", tone: "block" });
    expect(describeEntry("call.outcome_unknown", {}, ctx()).tone).toBe("ask");
  });

  it("describes rule and connection changes", () => {
    expect(
      describeEntry(
        "rule.changed",
        { change: "disabled", policyIdentifier: "grid:agent1:gmail.forward", changedByUserId: "user1" },
        ctx(),
      ).line,
    ).toBe("Priya cleared the Gmail forward permission for Claude");
    expect(
      describeEntry(
        "rule.changed",
        { change: "updated", policyIdentifier: "finance", oldVersion: 1, newVersion: 2, changedByUserId: null },
        ctx(),
      ).line,
    ).toBe("An admin changed policy 'finance' (v1 → v2)");
    // Removing a hand-written policy never reads like an ordinary save.
    expect(
      describeEntry(
        "rule.changed",
        {
          change: "updated",
          reason: "custom_removed",
          policyIdentifier: "grid:agent1:gmail.forward",
          changedByUserId: "user1",
        },
        ctx(),
      ).line,
    ).toBe("Priya removed the custom Gmail forward rule for Claude; it now blocks");
    expect(
      describeEntry(
        "rule.changed",
        { change: "disabled", reason: "custom_removed", policyIdentifier: "finance", changedByUserId: "user1" },
        ctx(),
      ).line,
    ).toBe("Priya removed custom policy 'finance'");
    expect(
      describeEntry("connection.added", { connectorId: "gmail", ownerUserId: "user1", reconnected: true }, ctx()).line,
    ).toBe("Priya connected Gmail again");
    expect(
      describeEntry(
        "connection.revoked",
        { connectorId: "gmail", ownerUserId: "user1", revokedByUserId: "user2" },
        ctx(),
      ).line,
    ).toBe("Aditya disconnected Priya's Gmail");
    expect(describeEntry("chain.genesis", { tenantId: "t" }, ctx()).line).toBe("Decision log started");
  });
});

describe("callArgsSummary", () => {
  it("reads only the recipients, and the subject of a draft", () => {
    expect(callArgsSummary("gmail.forward", { messageId: "m1", to: ["a@x.com"], note: "secret note" })).toEqual({
      to: ["a@x.com"],
      subject: null,
    });
    expect(callArgsSummary("gmail.create_draft", { to: ["a@x.com"], subject: "Hi", body: "secret body" })).toEqual({
      to: ["a@x.com"],
      subject: "Hi",
    });
    expect(callArgsSummary("gmail.search_messages", "not an object")).toEqual({ to: [], subject: null });
  });
});
