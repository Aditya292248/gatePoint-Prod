// How long a request's `_meta["dev.gatepoint/hold_ms"]` makes Gatepoint hold an Ask call: it can
// shorten the configured hold (0 answers approval_pending at once), never lengthen it. And the run id
// a request's `_meta["dev.gatepoint/execution_id"]` labels a call with, which never reaches policy.
// mcp.db.test.ts and approvals.db.test.ts check the same end to end over a real MCP client.
//
// Negative cases: a value above the configured hold does not extend it, and anything that is not an
// integer from 0 to MAX_APPROVAL_HOLD_MS is ignored; a run id that is not 1 to 64 of [A-Za-z0-9_-]
// is ignored, and a run id on the caller changes neither the policy input nor the args hash.
import { describe, expect, it } from "vitest";

import { MAX_APPROVAL_HOLD_MS } from "../config";
import { connectorRegistry } from "../pipeline/connectors";
import { hashArgs, requestPayloadFor } from "../pipeline/executeAction";
import {
  EXECUTION_ID_META_KEY,
  HOLD_MS_META_KEY,
  requestedExecutionId,
  requestedHoldMs,
  serverInstructions,
} from "./server";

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

describe("requestedExecutionId", () => {
  const meta = (value: unknown) => ({ [EXECUTION_ID_META_KEY]: value });

  it("is the run id the request's _meta gives", () => {
    expect(EXECUTION_ID_META_KEY).toBe("dev.gatepoint/execution_id");
    for (const value of ["a", "run-1", "script_2026-12-14", "x".repeat(64), "ABC-def_123"]) {
      expect(requestedExecutionId(meta(value))).toBe(value);
    }
  });

  it("ignores anything but a string of 1 to 64 of [A-Za-z0-9_-]", () => {
    expect(requestedExecutionId(undefined)).toBeUndefined();
    expect(requestedExecutionId({ progressToken: 1 })).toBeUndefined();
    for (const value of ["", "x".repeat(65), "run 1", "run/1", "run.1", "rün", "run\n", 42, null, true, {}, ["run"]]) {
      expect(requestedExecutionId(meta(value)), JSON.stringify(value)).toBeUndefined();
    }
  });

  it("never reaches the policy input or the args hash", () => {
    const action = connectorRegistry.findAction("gmail.forward")!;
    const args = { messageId: "m-1", to: ["a@acme.com"], cc: [], bcc: [] };
    const caller = { tenantId: "t-1", agentId: "agent-1", userId: "user-1" };
    const derived = { external_recipients: false };
    const plain = requestPayloadFor(caller, action, args, derived, undefined);
    const labeled = requestPayloadFor(
      { ...caller, executionId: "run-1" } as typeof caller,
      action,
      args,
      derived,
      undefined,
    );
    expect(labeled).toEqual(plain);
    expect(JSON.stringify(labeled)).not.toContain("run-1");
    expect(hashArgs(args)).toBe(hashArgs({ ...args }));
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
