// The effect every workspace starts with for each action, before anyone sets a rule: the "*" (all
// agents) grid cell the gateway seeds. The permissions panel shows the same value as the default.
import type { GridEffect } from "@gatepoint/policy";

import type { AnyActionDefinition, RiskTier } from "./types.js";

// Reading is allowed, a write asks first, and anything destructive is blocked.
export const RISK_TIER_DEFAULT_EFFECT: Readonly<Record<RiskTier, GridEffect>> = Object.freeze({
  READ: "ALLOW",
  WRITE: "ASK",
  DESTRUCTIVE: "BLOCK",
});

// The default effect of an action: its risk tier's.
export function defaultEffectFor(action: Pick<AnyActionDefinition, "riskTier">): GridEffect {
  return RISK_TIER_DEFAULT_EFFECT[action.riskTier];
}
