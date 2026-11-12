import type { PrismaClient } from "@prisma/client";
import { z } from "zod";

import type { Logger } from "../lib/logger";
import { open, seal, type RecordBinding } from "./envelope";
import { VaultError } from "./errors";
import type { VaultKeyring } from "./keyring";

/** The models whose rows own a vaulted credential. */
export const VAULT_OWNER_TYPES = ["connection", "slack_installation"] as const;
export type VaultOwnerType = (typeof VAULT_OWNER_TYPES)[number];

/** Identifies one credential. Every vault call is scoped to `tenantId`. */
export interface CredentialRef {
  tenantId: string;
  ownerType: VaultOwnerType;
  ownerId: string;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** The plaintext the vault stores: a small JSON object such as `{ refreshToken, scope }`. */
export type VaultSecret = { [key: string]: JsonValue };

/** Largest secret accepted, as serialized JSON. OAuth token sets are well under 1 KiB. */
export const MAX_SECRET_BYTES = 16 * 1024;

export interface Vault {
  /** Encrypts and stores `secret` for the owner, replacing any credential it already has. */
  putCredential(input: CredentialRef & { secret: VaultSecret }): Promise<void>;
  /** The owner's secret, or null when it has none in this tenant. Throws VaultError if decryption fails. */
  getCredential(ref: CredentialRef): Promise<VaultSecret | null>;
  /** Deletes the owner's credential in this tenant; returns whether one existed. */
  deleteCredential(ref: CredentialRef): Promise<boolean>;
}

export interface VaultOptions {
  db: Pick<PrismaClient, "vaultedCredential">;
  keyring: VaultKeyring;
  logger: Logger;
}

// "|" separates the parts of the AAD (envelope.ts), so ids must not contain it.
const idSchema = z
  .string()
  .min(1)
  .max(191)
  .refine((value) => !value.includes("|"));

const refSchema = z.object({
  tenantId: idSchema,
  ownerType: z.enum(VAULT_OWNER_TYPES),
  ownerId: idSchema,
});

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(jsonValueSchema),
  ]),
);
const secretSchema = z.record(jsonValueSchema);

function parseRef(input: CredentialRef): RecordBinding {
  const parsed = refSchema.safeParse({ tenantId: input.tenantId, ownerType: input.ownerType, ownerId: input.ownerId });
  if (!parsed.success) {
    // Field names only: ids are not secret, but there is no reason to echo input back.
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".")))].join(", ");
    throw new VaultError(
      "invalid_input",
      `Invalid credential reference (${fields}): tenantId and ownerId must be 1-191 characters without "|", ownerType one of ${VAULT_OWNER_TYPES.join(", ")}.`,
    );
  }
  return parsed.data;
}

function serializeSecret(secret: VaultSecret): Buffer {
  // The message never includes zod's issues, which could quote parts of the secret.
  if (!secretSchema.safeParse(secret).success) {
    throw new VaultError("invalid_input", "The secret must be a JSON object of strings, numbers, booleans and nulls.");
  }
  const plaintext = Buffer.from(JSON.stringify(secret), "utf8");
  if (plaintext.length > MAX_SECRET_BYTES) {
    throw new VaultError("invalid_input", `The secret is larger than ${MAX_SECRET_BYTES} bytes as JSON.`);
  }
  return plaintext;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

/**
 * Builds a vault over the VaultedCredential table. Most code uses the process-wide one
 * in ./index.ts; tests build their own with a test keyring and logger.
 */
export function createVault({ db, keyring, logger }: VaultOptions): Vault {
  const log = logger.child({ component: "vault" });

  /**
   * Replaces the owner's record in this tenant, or creates it. The update is filtered by
   * tenantId, so an owner whose credential is in another tenant matches nothing here and
   * the create then fails on the unique (ownerType, ownerId) index: the row is never moved
   * into this tenant. Sealed fresh (new DEK and IVs) for every write.
   */
  async function write(binding: RecordBinding, plaintext: Buffer): Promise<number> {
    const update = async () => {
      const sealed = seal(plaintext, binding, keyring);
      const { count } = await db.vaultedCredential.updateMany({ where: binding, data: sealed });
      return count > 0 ? sealed.kekVersion : undefined;
    };

    const updated = await update();
    if (updated !== undefined) {
      return updated;
    }

    const sealed = seal(plaintext, binding, keyring);
    try {
      await db.vaultedCredential.create({ data: { ...binding, ...sealed } });
      return sealed.kekVersion;
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }

    // The owner has a record after all: a concurrent first write in this tenant (update
    // it), or a record in another tenant (nothing matches, so refuse).
    const retried = await update();
    if (retried === undefined) {
      throw new VaultError(
        "owner_conflict",
        `${binding.ownerType} ${binding.ownerId} already has a credential in another tenant.`,
      );
    }
    return retried;
  }

  return {
    async putCredential(input) {
      const binding = parseRef(input);
      const plaintext = serializeSecret(input.secret);
      try {
        const kekVersion = await write(binding, plaintext);
        log.info({ ...binding, kekVersion }, "Vault credential stored");
      } finally {
        plaintext.fill(0);
      }
    },

    async getCredential(ref) {
      const binding = parseRef(ref);
      const row = await db.vaultedCredential.findFirst({ where: binding });
      if (!row) {
        return null;
      }

      let plaintext: Buffer;
      try {
        plaintext = open(
          {
            ciphertext: Buffer.from(row.ciphertext),
            iv: Buffer.from(row.iv),
            authTag: Buffer.from(row.authTag),
            wrappedDek: Buffer.from(row.wrappedDek),
            kekVersion: row.kekVersion,
          },
          binding,
          keyring,
        );
      } catch (error) {
        if (error instanceof VaultError) {
          log.warn(
            { ...binding, kekVersion: row.kekVersion, code: error.code },
            "Vault credential could not be decrypted",
          );
        }
        throw error;
      }

      try {
        const secret: unknown = JSON.parse(plaintext.toString("utf8"));
        if (typeof secret !== "object" || secret === null || Array.isArray(secret)) {
          throw new Error("not an object");
        }
        log.debug({ ...binding, kekVersion: row.kekVersion }, "Vault credential read");
        return secret as VaultSecret;
      } catch {
        // Authenticated but not a JSON object: only possible if something other than
        // putCredential sealed it. The parse error is dropped, since it can quote the plaintext.
        throw new VaultError("decrypt_failed", "Vault record decrypted to something other than a JSON object.");
      } finally {
        plaintext.fill(0);
      }
    },

    async deleteCredential(ref) {
      const binding = parseRef(ref);
      const { count } = await db.vaultedCredential.deleteMany({ where: binding });
      if (count > 0) {
        log.info(binding, "Vault credential deleted");
      }
      return count > 0;
    },
  };
}
