// Every MCP tool result Gatepoint builds, one per branch of results.ts, checked against the status
// list the tools' outputSchema declares (outputSchema.ts). The types already stop results.ts from
// returning a status that is not listed; this test fails when the two drift the other way (a listed
// status nothing returns any more), or when a status object stops matching the schema the SDK client
// validates it with.
//
// Every error result with a status also ends its text with a `gatepoint_status:` line, the same JSON,
// for clients that keep only an error's text (Code Mode throws it as an Error message).
//
// Negative cases: a status object with a status outside the list does not validate; an error
// without a status, and a result that is not an error, get no status line.
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";

import { storedOutcome, type HeldOutcome } from "../approvals/execute";
import { ExecuteActionError } from "../pipeline/executeAction";
import { GATEPOINT_OUTCOME_STATUSES, GATEPOINT_STATUS_SCHEMA } from "./outputSchema";
import {
  errorResult,
  heldResult,
  outcomeResult,
  rateLimitedResult,
  rejectionResult,
  STATUS_LINE_PREFIX,
} from "./results";

const TOOL = "gmail_forward";
const URL = "https://app.example.test/connections";
const recorded = { toolCallId: "tc_1", actionId: "gmail.forward" };
const pending = { status: "approval_pending", approvalId: "ap_1", reason: "Waiting.", ...recorded } as const;

const outcomes: HeldOutcome[] = [
  { status: "succeeded", result: { id: "m1", threadId: "t1" }, ...recorded },
  { status: "denied", phase: "request", code: "policy_denied", reason: "Blocked by a rule", ...recorded },
  { status: "denied", phase: "response", code: "response_withheld", reason: "Withheld", ...recorded },
  {
    status: "denied",
    phase: "approval",
    code: "approval_denied",
    reason: "The user denied this request.",
    ...recorded,
  },
  {
    status: "denied",
    phase: "approval",
    code: "too_many_pending_approvals",
    reason: "Too many requests are already waiting for approval.",
    ...recorded,
  },
  { status: "expired", reason: "Nobody approved this request in time.", ...recorded },
  pending,
  { status: "failed", code: "upstream_error", message: "Gmail said no.", ...recorded },
  { status: "failed", code: "upstream_timeout", message: "Gmail did not answer.", ...recorded },
  { status: "failed", code: "connection_required", message: "Reconnect Gmail.", ...recorded },
  { status: "failed", code: "outcome_unknown", message: "Gatepoint stopped while running this call.", ...recorded },
];

/** Every result results.ts can build. */
function everyResult(): CallToolResult[] {
  return [
    errorResult("Something failed inside Gatepoint."),
    ...outcomes.map((outcome) => outcomeResult(TOOL, outcome, URL)),
    ...outcomes.map((outcome) => heldResult(TOOL, { outcome }, pending, URL)),
    heldResult(TOOL, { outcome: null, approved: false }, pending, URL),
    heldResult(TOOL, { outcome: null, approved: true }, pending, URL),
    rateLimitedResult(TOOL, { bucket: "write", retryAfterSeconds: 6 }),
    rejectionResult(TOOL, new ExecuteActionError("invalid_args", "Invalid", []), URL),
    rejectionResult(
      TOOL,
      new ExecuteActionError("connection_required", "Connect Gmail.", { connectorId: "gmail", reason: "missing" }),
      URL,
    ),
    rejectionResult(TOOL, new ExecuteActionError("unknown_action", "Unknown"), URL),
    rejectionResult(TOOL, new ExecuteActionError("unknown_agent", "Unknown"), URL),
  ];
}

const validate = new AjvJsonSchemaValidator().getValidator(GATEPOINT_STATUS_SCHEMA);
const statusOf = (result: CallToolResult) =>
  typeof result.structuredContent?.status === "string" ? result.structuredContent.status : null;

describe("MCP results and the outputSchema status list", () => {
  it("return exactly the statuses the outputSchema lists, no more and no fewer", () => {
    const returned = new Set(
      everyResult()
        .map(statusOf)
        .filter((status) => status !== null),
    );
    expect([...returned].sort()).toEqual([...GATEPOINT_OUTCOME_STATUSES].sort());
  });

  it("every status object matches the schema clients validate it with", () => {
    for (const result of everyResult()) {
      if (statusOf(result) === null) continue;
      expect(validate(result.structuredContent), statusOf(result)!).toMatchObject({ valid: true });
    }
  });

  it("a status outside the list does not validate", () => {
    expect(validate({ status: "maybe" })).toMatchObject({ valid: false });
  });

  it("an expired call reads as not run, and an outcome-unknown call as possibly done and not to repeat", () => {
    const expired = outcomeResult(TOOL, outcomes[5], URL);
    expect(expired.isError).toBe(true);
    expect(expired.structuredContent).toEqual({
      status: "expired",
      code: "approval_expired",
      reason: "Nobody approved this request in time.",
      tool_call_id: "tc_1",
    });
    expect(JSON.stringify(expired.content)).toContain("did not run");

    const unknown = outcomeResult(TOOL, outcomes[10], URL);
    expect(unknown.isError).toBe(true);
    expect(unknown.structuredContent).toMatchObject({ status: "outcome_unknown", code: "outcome_unknown" });
    expect(JSON.stringify(unknown.content)).toContain("may or may not have happened");
    expect(JSON.stringify(unknown.content)).toContain(`Do not call ${TOOL} again`);
  });

  it("says who refused a denied call, so an agent never reports a rule's block as the user's denial", () => {
    const codes = outcomes
      .filter((outcome) => outcome.status === "denied")
      .map((outcome) => outcomeResult(TOOL, outcome, URL).structuredContent?.code);
    expect(codes).toEqual(["policy_denied", "response_withheld", "approval_denied", "too_many_pending_approvals"]);
  });

  it("words a denial whose stored code it does not know neutrally, never as the user's rule or the user's denial", () => {
    const row = (errorCode: string | null) => ({
      id: "tc_9",
      toolId: "gmail.forward",
      actionId: "gmail.forward",
      status: "DENIED" as const,
      response: null,
      errorCode,
      errorMessage: "Refused.",
    });
    const unknown = storedOutcome(row("some_future_code"));
    expect(unknown).toMatchObject({ status: "denied", code: "refused" });
    const result = outcomeResult(TOOL, unknown!, URL);
    expect(result.structuredContent).toMatchObject({ status: "denied", code: "refused" });
    const text = JSON.stringify(result.content);
    expect(text).not.toMatch(/user's rule|blocked|denied this/);
    expect(text).toContain(`${TOOL} did not run`);

    expect(storedOutcome(row("policy_denied"))).toMatchObject({ code: "policy_denied", phase: "request" });
    expect(storedOutcome(row("approval_denied"))).toMatchObject({ code: "approval_denied", phase: "approval" });
  });

  it("an error with a status ends its text with that status as one line of JSON, as a thrown Error keeps it", () => {
    const withStatus = everyResult().filter((result) => result.isError && statusOf(result) !== null);
    expect(new Set(withStatus.map(statusOf))).toEqual(
      new Set(["denied", "expired", "failed", "outcome_unknown", "connection_required", "rate_limited"]),
    );
    for (const result of withStatus) {
      // What Code Mode's McpConnector throws: the text parts joined, structuredContent dropped.
      const thrown = new Error(result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"));
      const last = thrown.message.split("\n").at(-1)!;
      expect(last.startsWith(STATUS_LINE_PREFIX), statusOf(result)!).toBe(true);
      expect(JSON.parse(last.slice(STATUS_LINE_PREFIX.length))).toEqual(result.structuredContent);
    }

    const limited = rateLimitedResult(TOOL, { bucket: "read", retryAfterSeconds: 1 });
    expect(limited.content).toEqual([
      {
        type: "text",
        text: expect.stringMatching(
          /\ngatepoint_status: \{"status":"rate_limited","retry_after_seconds":1,"message":"[^"\n]+"\}$/,
        ),
      },
    ]);
  });

  it("an error without a status, and a result that is not an error, get no status line", () => {
    for (const result of everyResult()) {
      if (result.isError && statusOf(result) !== null) continue;
      expect(JSON.stringify(result.content)).not.toContain(STATUS_LINE_PREFIX);
    }
    expect(errorResult("Something failed inside Gatepoint.").content).toEqual([
      { type: "text", text: "Something failed inside Gatepoint." },
    ]);
  });
});
