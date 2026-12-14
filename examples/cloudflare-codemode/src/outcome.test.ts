import { describe, expect, it } from "vitest";

import { OUTCOME_RESULT_SCHEMA, readGatepointResult, withOutcomeSchema } from "./outcome";

const text = (value: string) => [{ type: "text", text: value }];

describe("readGatepointResult", () => {
  it("returns an action's structuredContent as its result", () => {
    const read = readGatepointResult({ content: text('{"id":"m1"}'), structuredContent: { id: "m1" } });
    expect(read).toEqual({ kind: "result", value: { id: "m1" } });
  });

  it("parses text-only results as JSON, else returns the text", () => {
    expect(readGatepointResult({ content: text('{"n":1}') })).toEqual({ kind: "result", value: { n: 1 } });
    expect(readGatepointResult({ content: text("plain") })).toEqual({ kind: "result", value: "plain" });
  });

  it("reads approval_pending (not an error result) with its approval_id", () => {
    const read = readGatepointResult({
      content: text("gmail_forward needs the user's approval and has not run yet (approval apr_1)."),
      structuredContent: { status: "approval_pending", approval_id: "apr_1", tool_call_id: "tc_1", message: "Waiting" },
    });
    expect(read).toEqual({
      kind: "outcome",
      outcome: {
        status: "approval_pending",
        message: "gmail_forward needs the user's approval and has not run yet (approval apr_1).",
        approval_id: "apr_1",
        tool_call_id: "tc_1",
      },
    });
  });

  it("does not mistake an action result's own status for Gatepoint's", () => {
    const pullRequest = { number: 7, status: "approval_pending" };
    expect(readGatepointResult({ structuredContent: pullRequest })).toEqual({ kind: "result", value: pullRequest });
    const job = { id: "j1", status: "failed" };
    expect(readGatepointResult({ structuredContent: job })).toEqual({ kind: "result", value: job });
  });

  it("reads a denied error result from structuredContent", () => {
    const read = readGatepointResult({
      isError: true,
      content: text("Gatepoint blocked gmail_forward: external recipient. Do not retry."),
      structuredContent: { status: "denied", code: "policy_denied", reason: "external recipient" },
    });
    expect(read).toEqual({
      kind: "outcome",
      outcome: {
        status: "denied",
        message: "Gatepoint blocked gmail_forward: external recipient. Do not retry.",
        code: "policy_denied",
        reason: "external recipient",
      },
    });
  });

  it("reads the gatepoint_status line when structuredContent is missing, and strips it from the message", () => {
    const read = readGatepointResult({
      isError: true,
      content: text(
        'Rate limited by Gatepoint: try again in 30 seconds.\ngatepoint_status: {"status":"rate_limited","retry_after_seconds":30}\n',
      ),
    });
    expect(read).toEqual({
      kind: "outcome",
      outcome: {
        status: "rate_limited",
        message: "Rate limited by Gatepoint: try again in 30 seconds.",
        retry_after_seconds: 30,
      },
    });
  });

  it("keeps a status it does not know yet", () => {
    const read = readGatepointResult({ isError: true, structuredContent: { status: "paused_by_admin" } });
    expect(read).toEqual({
      kind: "outcome",
      outcome: { status: "paused_by_admin", message: "Gatepoint: paused_by_admin" },
    });
  });

  it("returns other errors (invalid arguments) as errors, including a status line that does not parse", () => {
    expect(
      readGatepointResult({ isError: true, content: text("The arguments for gmail_forward are invalid.") }),
    ).toEqual({ kind: "error", message: "The arguments for gmail_forward are invalid." });
    expect(readGatepointResult({ isError: true, content: text("Oops\ngatepoint_status: {not json") })).toEqual({
      kind: "error",
      message: "Oops\ngatepoint_status: {not json",
    });
  });
});

describe("withOutcomeSchema", () => {
  const statusBranch = {
    type: "object",
    properties: { status: { type: "string", enum: ["denied", "approval_pending"] } },
  };
  const action = { type: "object", properties: { id: { type: "string" } } };

  it("replaces Gatepoint's status branch with the { gatepoint } branch", () => {
    const schema = withOutcomeSchema({ type: "object", anyOf: [action, statusBranch] });
    expect(schema.anyOf).toEqual([action, OUTCOME_RESULT_SCHEMA]);
  });

  it("adds the branch to a plain schema, or to an unknown output", () => {
    expect(withOutcomeSchema(action).anyOf).toEqual([action, OUTCOME_RESULT_SCHEMA]);
    expect(withOutcomeSchema(undefined).anyOf).toEqual([{}, OUTCOME_RESULT_SCHEMA]);
  });
});
