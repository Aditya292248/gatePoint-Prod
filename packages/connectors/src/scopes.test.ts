import { describe, expect, it } from "vitest";

import { CALENDAR_SCOPES } from "./calendar/client.js";
import { calendarConnector } from "./calendar/manifest.js";
import { gmailConnector } from "./gmail/manifest.js";
import { connectorScopes, grantsAction, missingScopes, scopeCovers, scopesCover } from "./scopes.js";

const DRIVE = "https://www.googleapis.com/auth/drive";
const DRIVE_READONLY = "https://www.googleapis.com/auth/drive.readonly";

describe("scopeCovers", () => {
  it("treats a scope as covering itself and its .readonly form", () => {
    expect(scopeCovers(DRIVE, DRIVE)).toBe(true);
    expect(scopeCovers(DRIVE, DRIVE_READONLY)).toBe(true);
    expect(scopeCovers(CALENDAR_SCOPES.events, CALENDAR_SCOPES.eventsReadonly)).toBe(true);
  });

  it("never lets a narrower scope cover a broader one, or a lookalike cover anything", () => {
    expect(scopeCovers(DRIVE_READONLY, DRIVE)).toBe(false);
    expect(scopeCovers(CALENDAR_SCOPES.eventsReadonly, CALENDAR_SCOPES.events)).toBe(false);
    // drive.file is not drive.readonly's broader form, and drive does not cover drive.appdata.
    expect(scopeCovers(`${DRIVE}.file`, DRIVE_READONLY)).toBe(false);
    expect(scopeCovers(DRIVE, `${DRIVE}.appdata`)).toBe(false);
    expect(scopeCovers("https://www.googleapis.com/auth/driv", DRIVE_READONLY)).toBe(false);
    expect(scopeCovers("", DRIVE_READONLY)).toBe(false);
  });

  it("orders GitHub App permission levels: admin > write > read, per permission", () => {
    expect(scopeCovers("contents:write", "contents:read")).toBe(true);
    expect(scopeCovers("contents:admin", "contents:write")).toBe(true);
    expect(scopeCovers("contents:read", "contents:write")).toBe(false);
    expect(scopeCovers("issues:write", "contents:read")).toBe(false);
    expect(scopeCovers("contents:owner", "contents:read")).toBe(false);
  });
});

describe("scopesCover and missingScopes", () => {
  it("needs every scope covered, and names the ones that are not", () => {
    expect(scopesCover([DRIVE], [DRIVE_READONLY, DRIVE])).toBe(true);
    expect(scopesCover([DRIVE_READONLY], [DRIVE_READONLY, DRIVE])).toBe(false);
    expect(missingScopes([DRIVE_READONLY], [DRIVE_READONLY, DRIVE])).toEqual([DRIVE]);
    expect(scopesCover([], [])).toBe(true);
  });

  it("a Google connection granted only Calendar covers Calendar's actions and none of Gmail's", () => {
    const granted = ["openid", "email", CALENDAR_SCOPES.events];
    expect(calendarConnector.actions.every((action) => grantsAction(granted, action))).toBe(true);
    expect(gmailConnector.actions.some((action) => grantsAction(granted, action))).toBe(false);
  });
});

describe("connectorScopes", () => {
  it("unions the scopes of several connectors, once each, sorted", () => {
    const scopes = connectorScopes([gmailConnector, calendarConnector]);
    expect(scopes).toEqual([...new Set(scopes)].sort());
    expect(scopes).toContain(CALENDAR_SCOPES.events);
    expect(scopes).toContain("https://www.googleapis.com/auth/gmail.send");
  });
});
