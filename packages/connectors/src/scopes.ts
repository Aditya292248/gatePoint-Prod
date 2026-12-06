// Which actions a connection's granted scopes cover. Several connectors can share one provider's
// connection (Gmail, Calendar and Drive all run through one Google account), so the gateway asks
// "does this connection grant what this action needs", never "is this the connector's connection".
// tools/list, executeAction, the consent screen and the Connections page all use these.
import type { AnyActionDefinition, ConnectorManifest } from "./types.js";

// Google scopes are URLs; "https://www.googleapis.com/auth/drive.readonly" is the read-only form
// of ".../auth/drive".
const READONLY_SUFFIX = ".readonly";

// GitHub App permissions are stored as "<name>:<level>", e.g. "contents:write".
const PERMISSION_LEVELS = ["read", "write", "admin"] as const;

function permissionLevel(scope: string): { name: string; rank: number } | null {
  const at = scope.lastIndexOf(":");
  if (at <= 0 || scope.includes("/")) return null;
  const rank = (PERMISSION_LEVELS as readonly string[]).indexOf(scope.slice(at + 1));
  return rank < 0 ? null : { name: scope.slice(0, at), rank };
}

// Whether a granted scope gives what `needed` asks for: the same scope, or a broader form of it.
// Only these forms count, so an unrelated scope never covers another:
// - X covers X.readonly ("drive" covers "drive.readonly", "calendar.events" "calendar.events.readonly");
// - name:write covers name:read, and name:admin both.
export function scopeCovers(granted: string, needed: string): boolean {
  if (granted === needed) return true;
  if (needed.endsWith(READONLY_SUFFIX) && needed.slice(0, -READONLY_SUFFIX.length) === granted) return true;
  const want = permissionLevel(needed);
  const have = permissionLevel(granted);
  return Boolean(want && have && want.name === have.name && have.rank >= want.rank);
}

// Every scope in `needed` is covered by one of `granted`.
export function scopesCover(granted: readonly string[], needed: readonly string[]): boolean {
  return needed.every((scope) => granted.some((have) => scopeCovers(have, scope)));
}

// The scopes in `needed` that `granted` does not cover.
export function missingScopes(granted: readonly string[], needed: readonly string[]): string[] {
  return needed.filter((scope) => !granted.some((have) => scopeCovers(have, scope)));
}

// The connection's scopes cover everything the action needs.
export function grantsAction(granted: readonly string[], action: Pick<AnyActionDefinition, "scopes">): boolean {
  return scopesCover(granted, action.scopes);
}

// Every scope the connectors' actions need, once each, sorted: what one connect flow asks for.
export function connectorScopes(manifests: readonly Pick<ConnectorManifest, "actions">[]): string[] {
  return [...new Set(manifests.flatMap((manifest) => manifest.actions.flatMap((action) => action.scopes)))].sort();
}
