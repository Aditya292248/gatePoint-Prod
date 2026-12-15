import { describe, expect, it } from "vitest";

import { gatepointStatus, toSandboxValue } from "./outcome";

const text = (value: string) => [{ type: "text", text: value }];

describe("toSandboxValue", () => {
  it("returns an action's structuredContent, else its text parsed as JSON, else the text", () => {
    expect(toSandboxValue({ content: text('{"id":"m1"}'), structuredContent: { id: "m1" } })).toEqual({ id: "m1" });
    expect(toSandboxValue({ content: text('{"n":1}') })).toEqual({ n: 1 });
    expect(toSandboxValue({ content: text("plain") })).toBe("plain");
  });

  it("returns approval_pending, a normal result, with its approval_id", () => {
    const pending = { status: "approval_pending", approval_id: "apr_1", tool_call_id: "tc_1" };
    expect(toSandboxValue({ content: text("Waiting for approval."), structuredContent: pending })).toEqual(pending);
  });

  it("returns an error result's status object instead of throwing", () => {
    const denied = { status: "denied", code: "approval_denied", reason: "The user denied this request." };
    expect(
      toSandboxValue({
        isError: true,
        content: text(`gmail_forward did not run.\ngatepoint_status: ${JSON.stringify(denied)}`),
        structuredContent: denied,
      }),
    ).toEqual(denied);
  });

  it("throws an error that is not a Gatepoint status, with its text", () => {
    expect(() => toSandboxValue({ isError: true, content: text("Invalid arguments: to is required") })).toThrow(
      "Invalid arguments: to is required",
    );
    // A status Gatepoint does not use is not taken for one of its decisions.
    expect(() =>
      toSandboxValue({ isError: true, content: text("boom"), structuredContent: { status: "queued" } }),
    ).toThrow("boom");
  });
});

describe("gatepointStatus", () => {
  it("reads only Gatepoint's statuses", () => {
    expect(gatepointStatus({ status: "rate_limited", retry_after_seconds: 3 })).toBe("rate_limited");
    expect(gatepointStatus({ status: "open" })).toBeUndefined();
    expect(gatepointStatus("approval_pending")).toBeUndefined();
    expect(gatepointStatus(null)).toBeUndefined();
  });
});
