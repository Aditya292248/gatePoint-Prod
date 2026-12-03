import { describe, expect, it } from "vitest";

import { calendarConnector } from "./calendar/manifest.js";
import { defaultEffectFor, RISK_TIER_DEFAULT_EFFECT } from "./defaults.js";
import { githubConnector } from "./github/manifest.js";
import { gmailConnector } from "./gmail/manifest.js";

describe("default effects", () => {
  it("follow the risk tier: READ Allow, WRITE Ask, DESTRUCTIVE Block", () => {
    expect(RISK_TIER_DEFAULT_EFFECT).toEqual({ READ: "ALLOW", WRITE: "ASK", DESTRUCTIVE: "BLOCK" });
    for (const action of [...gmailConnector.actions, ...githubConnector.actions]) {
      expect(defaultEffectFor(action)).toBe(RISK_TIER_DEFAULT_EFFECT[action.riskTier]);
    }
  });

  it("NEGATIVE: a connector with no presets still starts with its delete blocked", () => {
    expect(calendarConnector.actions.some((action) => (action.presets?.length ?? 0) > 0)).toBe(false);
    expect(calendarConnector.actions.map((a) => [a.id, defaultEffectFor(a)])).toEqual([
      ["calendar.list_events", "ALLOW"],
      ["calendar.get_event", "ALLOW"],
      ["calendar.create_event", "ASK"],
      ["calendar.update_event", "ASK"],
      ["calendar.delete_event", "BLOCK"],
    ]);
  });
});
