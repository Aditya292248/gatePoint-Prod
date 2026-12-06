/**
 * Connection.connectorId is the provider's id ("google", "github") since migration
 * 20261205120000_connection_provider_key. A row keyed the old way, by connector ("gmail"), can still
 * appear: an older gateway writing during a rollout, or a restore from before the migration. Every
 * lookup of an existing row reads its key through here, so such a row is still served, listed,
 * refreshed, healed on reconnect and disconnectable like any other connection of its provider.
 */

/** Old connector-id keys, by the provider whose connections they are. */
export const LEGACY_CONNECTION_KEYS: Readonly<Record<string, string>> = Object.freeze({ gmail: "google" });

/** The provider a stored Connection.connectorId belongs to: the key itself, or the provider of a legacy key. */
export function providerOfConnectionKey(key: string): string {
  return Object.prototype.hasOwnProperty.call(LEGACY_CONNECTION_KEYS, key) ? LEGACY_CONNECTION_KEYS[key] : key;
}

/** Every Connection.connectorId a provider's rows may carry, for a database filter: its id first. */
export function connectionKeysOf(provider: string): string[] {
  return [provider, ...Object.keys(LEGACY_CONNECTION_KEYS).filter((key) => LEGACY_CONNECTION_KEYS[key] === provider)];
}
