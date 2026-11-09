// Input validation, which runs before the vault touches the database. The database
// behaviour (round trip, tenant scoping, tampering) is in vault.db.test.ts.
import { randomBytes } from "crypto";
import { describe, expect, it } from "vitest";

import { createLogger } from "../lib/logger";
import { VaultError } from "./errors";
import { VaultKeyring } from "./keyring";
import { MAX_SECRET_BYTES, createVault, type CredentialRef, type VaultOptions } from "./vault";

// Any database call fails the test: invalid input must be rejected first.
const db = new Proxy(
  {},
  {
    get() {
      throw new Error("the vault touched the database");
    },
  },
) as VaultOptions["db"];

const vault = createVault({
  db,
  keyring: new VaultKeyring(1, new Map([[1, randomBytes(32)]])),
  logger: createLogger({ level: "silent" }),
});

const ref: CredentialRef = { tenantId: "tenant-a", ownerType: "connection", ownerId: "conn-1" };

async function rejection(promise: Promise<unknown>): Promise<VaultError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(VaultError);
  return error as VaultError;
}

describe("vault input validation", () => {
  it.each([
    ["an empty tenantId", { ...ref, tenantId: "" }],
    ["a tenantId containing |", { ...ref, tenantId: "tenant-a|connection" }],
    ["an ownerId containing |", { ...ref, ownerId: "x|y" }],
    ["an unknown ownerType", { ...ref, ownerType: "github" as CredentialRef["ownerType"] }],
  ])("rejects %s on every call", async (_label, bad) => {
    for (const call of [
      vault.putCredential({ ...bad, secret: { refreshToken: "r" } }),
      vault.getCredential(bad),
      vault.deleteCredential(bad),
    ]) {
      expect((await rejection(call)).code).toBe("invalid_input");
    }
  });

  it.each([
    ["an array", ["1//refresh"]],
    ["a string", "1//refresh"],
    ["null", null],
    ["a function value", { refreshToken: () => "1//refresh" }],
    ["a non-finite number", { expiresIn: Number.POSITIVE_INFINITY }],
    ["a Date value", { expiresAt: new Date() }],
  ])("rejects a secret that is %s, without quoting it", async (_label, secret) => {
    const error = await rejection(vault.putCredential({ ...ref, secret: secret as never }));

    expect(error.code).toBe("invalid_input");
    expect(error.message).not.toContain("1//refresh");
  });

  it(`rejects a secret larger than ${MAX_SECRET_BYTES} bytes`, async () => {
    const error = await rejection(vault.putCredential({ ...ref, secret: { blob: "x".repeat(MAX_SECRET_BYTES) } }));

    expect(error.code).toBe("invalid_input");
  });
});
