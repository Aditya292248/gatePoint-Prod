/**
 * The credential vault: encrypted storage for the secrets the gateway uses on a tenant's
 * behalf (OAuth refresh tokens, Slack bot tokens). Agents never see these; the gateway
 * reads them only to call the provider itself. See envelope.ts for the encryption.
 *
 * Access tokens are not stored here: they are short-lived and only cached in memory.
 */
import { getConfig } from "../config";
import { logger } from "../lib/logger";
import { prisma } from "../prisma";
import { createVault, type CredentialRef, type Vault, type VaultSecret } from "./vault";

export { VaultError, type VaultErrorCode } from "./errors";
export { VaultKeyring } from "./keyring";
export {
  MAX_SECRET_BYTES,
  VAULT_OWNER_TYPES,
  createVault,
  type CredentialRef,
  type JsonValue,
  type Vault,
  type VaultOwnerType,
  type VaultSecret,
} from "./vault";

let defaultVault: Vault | undefined;

function vault(): Vault {
  defaultVault ??= createVault({ db: prisma, keyring: getConfig().vault, logger });
  return defaultVault;
}

/** Encrypts and stores `secret` for the owner, replacing any credential it already has. */
export function putCredential(input: CredentialRef & { secret: VaultSecret }): Promise<void> {
  return vault().putCredential(input);
}

/** The owner's secret, or null when it has none in this tenant. Throws VaultError if decryption fails. */
export function getCredential(ref: CredentialRef): Promise<VaultSecret | null> {
  return vault().getCredential(ref);
}

/** Deletes the owner's credential in this tenant; returns whether one existed. */
export function deleteCredential(ref: CredentialRef): Promise<boolean> {
  return vault().deleteCredential(ref);
}
