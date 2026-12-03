// The effect every workspace starts with for each action, before anyone sets a rule: the "*" (all
// agents) grid cell the gateway seeds. The permissions panel shows the same value as the default.
import type { GridEffect } from "@gatepoint/policy";

import type { AnyActionDefinition, ConnectorManifest, RiskTier, Verb } from "./types.js";

// For a connector that ships condition presets: its author chose each action's risk tier with the
// presets in mind, so the tier decides.
export const RISK_TIER_DEFAULT_EFFECT: Readonly<Record<RiskTier, GridEffect>> = Object.freeze({
  READ: "ALLOW",
  WRITE: "ASK",
  DESTRUCTIVE: "BLOCK",
});

// For a connector with no presets: the verb decides, so a new connector is safe before anyone has
// written a rule for it. Reading is allowed, anything that changes or sends something asks, and
// deleting is blocked.
export const VERB_DEFAULT_EFFECT: Readonly<Record<Verb, GridEffect>> = Object.freeze({
  read: "ALLOW",
  create: "ASK",
  update: "ASK",
  send: "ASK",
  delete: "BLOCK",
});

// Whether any action of the connector ships a condition preset.
export function shipsPresets(manifest: Pick<ConnectorManifest, "actions">): boolean {
  return manifest.actions.some((action) => (action.presets?.length ?? 0) > 0);
}

// The default effect of one of the manifest's actions.
export function defaultEffectFor(
  manifest: Pick<ConnectorManifest, "actions">,
  action: Pick<AnyActionDefinition, "verb" | "riskTier">,
): GridEffect {
  return shipsPresets(manifest) ? RISK_TIER_DEFAULT_EFFECT[action.riskTier] : VERB_DEFAULT_EFFECT[action.verb];
}
