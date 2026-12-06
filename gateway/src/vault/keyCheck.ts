/**
 * Startup check that the vault's keys open the credentials already stored. server.ts runs it when a
 * vault key came from the data directory's secrets.json: a stack that stored credentials under
 * another key (the old public dev default, or a secrets.json that was lost or swapped) would
 * otherwise generate or load a key that reads none of them, and say nothing until each one fails.
 */
import type { PrismaClient } from "@prisma/client";

import { VaultError } from "./errors";
import { open } from "./envelope";
import type { VaultKeyring } from "./keyring";

export interface UnreadableCredentials {
  readonly kekVersion: number;
  /** Credentials stored under that version. */
  readonly count: number;
}

/**
 * For each KEK version in use, tries to open the most recently written credential. Returns the
 * versions whose credential the keyring can't open (wrong key, or a version that isn't set).
 * `tenantId` limits the check to one tenant (tests share one database).
 */
export async function findUnreadableCredentials(
  db: Pick<PrismaClient, "vaultedCredential">,
  keyring: VaultKeyring,
  tenantId?: string,
): Promise<UnreadableCredentials[]> {
  const where = tenantId === undefined ? {} : { tenantId };
  const versions = await db.vaultedCredential.groupBy({
    by: ["kekVersion"],
    where,
    _count: { _all: true },
    orderBy: { kekVersion: "asc" },
  });
  const unreadable: UnreadableCredentials[] = [];
  for (const { kekVersion, _count } of versions) {
    const row = await db.vaultedCredential.findFirst({
      where: { ...where, kekVersion },
      orderBy: { updatedAt: "desc" },
    });
    if (!row) continue; // Deleted in between.
    try {
      open(
        {
          ciphertext: Buffer.from(row.ciphertext),
          iv: Buffer.from(row.iv),
          authTag: Buffer.from(row.authTag),
          wrappedDek: Buffer.from(row.wrappedDek),
          kekVersion,
        },
        row,
        keyring,
      ).fill(0);
    } catch (error) {
      if (!(error instanceof VaultError)) throw error;
      unreadable.push({ kekVersion, count: _count._all });
    }
  }
  return unreadable;
}

/** Why the gateway won't start, and the two ways out. Names variables and counts, never a value. */
export function describeUnreadableCredentials(unreadable: readonly UnreadableCredentials[], file: string): string {
  const what = unreadable.map(({ kekVersion, count }) => `${count} sealed under VAULT_KEK_V${kekVersion}`).join(", ");
  return [
    `The credential vault's key can't open the credentials already stored (${what}), using the vault key from ${file}.`,
    "They were stored under another key: the old default dev key, or the key in a secrets.json that was lost or replaced. The gateway refuses to start rather than run with credentials it can't read.",
    "Set GATEPOINT_VAULT_KEK_V1 in .env (VAULT_KEK_V1 for a gateway outside compose) to the key they were stored with, then start again. The README's note on upgrading from the old default secrets has that key.",
    `If the key is lost, those credentials can't be recovered: delete the rows of the "VaultedCredential" table, start again, and reconnect the accounts.`,
  ].join("\n");
}
