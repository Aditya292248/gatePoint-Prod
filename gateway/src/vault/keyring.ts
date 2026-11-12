/** Length in bytes of every key the vault uses: KEKs and per-record DEKs (AES-256). */
export const VAULT_KEY_BYTES = 32;

/**
 * The key-encryption keys (KEKs) the vault can use, by version. New records are sealed
 * under `currentVersion`; older versions stay readable while their VAULT_KEK_V<n> is set,
 * which is what key rotation will build on.
 *
 * The keys are held in a private field and left out of toJSON() and inspection, so
 * logging or serializing the config never prints them.
 */
export class VaultKeyring {
  readonly #keys: ReadonlyMap<number, Buffer>;

  constructor(
    public readonly currentVersion: number,
    keys: ReadonlyMap<number, Buffer>,
  ) {
    for (const [version, key] of keys) {
      if (key.length !== VAULT_KEY_BYTES) {
        throw new Error(`VAULT_KEK_V${version} must be ${VAULT_KEY_BYTES} bytes`);
      }
    }
    // Copy so later changes to the caller's map or buffers cannot change the keyring.
    this.#keys = new Map([...keys].map(([version, key]) => [version, Buffer.from(key)]));
  }

  /** True when the current KEK is set, i.e. the vault can seal new records. */
  get configured(): boolean {
    return this.#keys.has(this.currentVersion);
  }

  /** The KEK versions that are set, ascending. */
  get versions(): number[] {
    return [...this.#keys.keys()].sort((a, b) => a - b);
  }

  /** The KEK for `version`, or undefined when VAULT_KEK_V<version> is not set. */
  key(version: number): Buffer | undefined {
    return this.#keys.get(version);
  }

  toJSON(): { currentVersion: number; versions: number[] } {
    return { currentVersion: this.currentVersion, versions: this.versions };
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `VaultKeyring ${JSON.stringify(this.toJSON())}`;
  }
}
