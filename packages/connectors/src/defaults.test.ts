import { describe, expect, it } from "vitest";

import { calendarConnector } from "./calendar/manifest.js";
import { defaultEffectFor, RISK_TIER_DEFAULT_EFFECT, shipsPresets, VERB_DEFAULT_EFFECT } from "./defaults.js";
import { githubConnector } from "./github/manifest.js";
import type { AnyActionDefinition, ConnectorManifest } from "./types.js";

const action = (verb: AnyActionDefinition["verb"], riskTier: AnyActionDefinition["riskTier"]) =>
  ({ verb, riskTier }) as Pick<AnyActionDefinition, "verb" | "riskTier">;
const noPresets: Pick<ConnectorManifest, "actions"> = { actions: [] };

describe("default effects", () => {
  it("by verb for a connector with no presets: read Allow, create/update/send Ask, delete Block", () => {
    expect(VERB_DEFAULT_EFFECT).toEqual({ read: "ALLOW", create: "ASK", update: "ASK", send: "ASK", delete: "BLOCK" });
    expect(shipsPresets(calendarConnector)).toBe(false);
    expect(calendarConnector.actions.map((a) => [a.id, defaultEffectFor(calendarConnector, a)])).toEqual([
      ["calendar.list_events", "ALLOW"],
      ["calendar.get_event", "ALLOW"],
      ["calendar.create_event", "ASK"],
      ["calendar.update_event", "ASK"],
      ["calendar.delete_event", "BLOCK"],
    ]);
  });

  it("NEGATIVE: a delete is Block without presets even when its tier says WRITE", () => {
    expect(defaultEffectFor(noPresets, action("delete", "WRITE"))).toBe("BLOCK");
    expect(defaultEffectFor(noPresets, action("read", "WRITE"))).toBe("ALLOW");
  });

  it("by risk tier for a connector that ships presets", () => {
    expect(shipsPresets(githubConnector)).toBe(true);
    for (const a of githubConnector.actions) {
      expect(defaultEffectFor(githubConnector, a)).toBe(RISK_TIER_DEFAULT_EFFECT[a.riskTier]);
    }
    expect(defaultEffectFor(githubConnector, action("send", "DESTRUCTIVE"))).toBe("BLOCK");
  });
});
