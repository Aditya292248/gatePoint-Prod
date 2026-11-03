import { ToolCallStatus } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { HttpError } from "../lib/errors";
import { assertToolCallDecidable, decidedByUserId } from "./decision";

function expectHttpError(fn: () => void, status: number, code: string): HttpError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(status);
    expect((error as HttpError).code).toBe(code);
    return error as HttpError;
  }
  throw new Error("expected assertToolCallDecidable to throw");
}

describe("assertToolCallDecidable", () => {
  it("rejects approving an already-denied call with 409 already_decided", () => {
    const denied = { tenantId: "tenant-1", status: ToolCallStatus.FAILED };
    const error = expectHttpError(() => assertToolCallDecidable(denied, "tenant-1"), 409, "already_decided");
    expect(error.details).toEqual({ status: ToolCallStatus.FAILED });
  });

  it("rejects deciding an already-succeeded call with 409 already_decided", () => {
    const succeeded = { tenantId: "tenant-1", status: ToolCallStatus.SUCCEEDED };
    const error = expectHttpError(() => assertToolCallDecidable(succeeded, null), 409, "already_decided");
    expect(error.details).toEqual({ status: ToolCallStatus.SUCCEEDED });
  });

  it("returns 404 for a missing call", () => {
    expectHttpError(() => assertToolCallDecidable(null, "tenant-1"), 404, "tool_call_not_found");
  });

  it("returns 404 for a call outside the tenant scope, even if it is decided", () => {
    const otherTenant = { tenantId: "tenant-2", status: ToolCallStatus.SUCCEEDED };
    expectHttpError(() => assertToolCallDecidable(otherTenant, "tenant-1"), 404, "tool_call_not_found");
  });

  it("allows a pending call", () => {
    const pending = { tenantId: "tenant-1", status: ToolCallStatus.PENDING };
    expect(() => assertToolCallDecidable(pending, "tenant-1")).not.toThrow();
    expect(() => assertToolCallDecidable(pending, null)).not.toThrow();
  });
});

describe("decidedByUserId", () => {
  it("is null for root-token requests", () => {
    expect(decidedByUserId({ kind: "root" })).toBeNull();
    expect(decidedByUserId(undefined)).toBeNull();
  });

  it("is the user id for sessions and personal access tokens", () => {
    expect(decidedByUserId({ kind: "session", userId: "user-1" })).toBe("user-1");
    expect(decidedByUserId({ kind: "pat", userId: "user-2" })).toBe("user-2");
  });
});
