// How long a request's `_meta["dev.gatepoint/hold_ms"]` makes Gatepoint hold an Ask call: it can
// shorten the configured hold (0 answers approval_pending at once), never lengthen it.
// mcp.db.test.ts and approvals.db.test.ts check the same end to end over a real MCP client.
//
// Negative cases: a value above the configured hold does not extend it, and anything that is not an
// integer from 0 to MAX_APPROVAL_HOLD_MS is ignored.
import { describe, expect, it } from "vitest";

import { MAX_APPROVAL_HOLD_MS } from "../config";
import { HOLD_MS_META_KEY, requestedHoldMs, serverInstructions } from "./server";

const CONFIGURED = 45_000;
const meta = (value: unknown) => ({ [HOLD_MS_META_KEY]: value });

describe("requestedHoldMs", () => {
  it("is the configured hold when the request asks for nothing", () => {
    expect(requestedHoldMs(undefined, CONFIGURED)).toBe(CONFIGURED);
    expect(requestedHoldMs({ progressToken: 1 }, CONFIGURED)).toBe(CONFIGURED);
  });

  it("shortens the hold to what the request asks for, down to 0", () => {
    expect(requestedHoldMs(meta(0), CONFIGURED)).toBe(0);
    expect(requestedHoldMs(meta(5_000), CONFIGURED)).toBe(5_000);
    expect(requestedHoldMs(meta(CONFIGURED), CONFIGURED)).toBe(CONFIGURED);
  });

  it("never extends the configured hold", () => {
    expect(requestedHoldMs(meta(MAX_APPROVAL_HOLD_MS), CONFIGURED)).toBe(CONFIGURED);
    expect(requestedHoldMs(meta(1_000), 300)).toBe(300);
    expect(requestedHoldMs(meta(0), 0)).toBe(0);
  });

  it("ignores anything but an integer from 0 to MAX_APPROVAL_HOLD_MS", () => {
    for (const value of [-1, 1.5, MAX_APPROVAL_HOLD_MS + 1, Number.NaN, Infinity, "0", null, true, {}, [0]]) {
      expect(requestedHoldMs(meta(value), CONFIGURED), String(value)).toBe(CONFIGURED);
    }
  });
});

describe("serverInstructions", () => {
  it("tells agents that call tools from code how to read a status, and never to repeat outcome_unknown", () => {
    const instructions = serverInstructions("https://app.example.test/connections");
    expect(instructions).toContain("gatepoint_status");
    expect(instructions).toMatch(/approval_pending, stop and return the approval_id/);
    expect(instructions).toMatch(/outcome_unknown, it may or may not have happened: never repeat it/);
  });
});
