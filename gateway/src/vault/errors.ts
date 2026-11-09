export type VaultErrorCode =
  /** VAULT_KEK_V<current> is not set, so nothing can be sealed. */
  | "not_configured"
  /** The record was sealed under a KEK version that is not set. */
  | "unknown_kek_version"
  /** Authentication failed: the record was tampered with, copied to another owner, or the KEK is wrong. */
  | "decrypt_failed"
  /** A tenantId, ownerType, ownerId or secret the vault does not accept. */
  | "invalid_input"
  /** The owner already has a credential in a different tenant. */
  | "owner_conflict";

/**
 * Every error the vault throws. Messages name the problem and, at most, the record's
 * tenant, owner and KEK version; never the secret or any key material.
 */
export class VaultError extends Error {
  constructor(
    public readonly code: VaultErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VaultError";
  }
}
