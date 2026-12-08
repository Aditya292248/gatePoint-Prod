// The kit registration without a database: a manifest with its own fake and client kit becomes a
// registration with no gateway code (fakes per connection, tokens from its provider, one retry after
// a 401, errors mapped), and the registry is built from @gatepoint/connectors' CONNECTORS list.
import {
  CalendarApiError,
  calendarConnector,
  CONNECTORS,
  FakeCalendarClient,
  gmailConnector,
  type ConnectorManifest,
} from "@gatepoint/connectors";
import { describe, expect, it, vi } from "vitest";

const accessToken = vi.fn(async (_ref: unknown, options: { forceRefresh?: boolean }) =>
  options.forceRefresh ? "fresh-token" : "cached-token",
);
vi.mock("../../connections/providers", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../connections/providers")>();
  return {
    ...original,
    providerEntry: (provider: string) =>
      provider === "google" ? { ...original.providerEntry("google")!, accessToken } : original.providerEntry(provider),
  };
});

const { kitRegistration, retryOnceOnUnauthorized } = await import("./kit");
const { connectorRegistry, registrationsFor } = await import(".");
const { OAuth2ConnectionError } = await import("../../connections/oauth2");
const { createLogger } = await import("../../lib/logger");

const log = createLogger({ level: "silent" });
const ref = (connectionId: string) => ({ tenantId: "t1", connectionId });

describe("the registry", () => {
  it("registers every manifest in CONNECTORS, in order, on the gateway adapters for Gmail and GitHub", () => {
    expect(connectorRegistry.manifests).toEqual(CONNECTORS);
    expect(connectorRegistry.providerOf("gmail")).toBe("google");
    expect(connectorRegistry.providerOf("github")).toBe("github");
    expect(connectorRegistry.connectorsOf("google").map((c) => c.manifest.id)).toEqual([
      "gmail",
      "calendar",
      "drive",
      "sheets",
    ]);
    expect(connectorRegistry.connectorsOf("microsoft").map((c) => c.manifest.id)).toEqual([
      "outlook_mail",
      "outlook_calendar",
    ]);
  });

  it("registers a manifest with a kit from the manifest alone", () => {
    const [calendar] = registrationsFor([calendarConnector]);
    expect(calendar.manifest).toBe(calendarConnector);
    expect(calendar.provider).toBe("google");
  });

  it("refuses a manifest with no connect flow, fake or client and no adapter", () => {
    const { connect: _c, ...noConnect } = calendarConnector;
    const { fake: _f, ...noFake } = calendarConnector;
    const { client: _k, ...noClient } = calendarConnector;
    expect(() => kitRegistration(noConnect as ConnectorManifest)).toThrow(/no connect flow/);
    expect(() => kitRegistration(noFake as ConnectorManifest)).toThrow(/manifest.fake and manifest.client/);
    expect(() => kitRegistration(noClient as ConnectorManifest)).toThrow(/manifest.fake and manifest.client/);
    // Gmail's real client is a gateway adapter, so its manifest alone is not enough.
    expect(() => kitRegistration(gmailConnector as ConnectorManifest)).toThrow(/manifest.fake and manifest.client/);
  });
});

describe("kitRegistration", () => {
  const calendar = kitRegistration(calendarConnector as ConnectorManifest);

  it("keeps one fake per connection, seeded by the manifest", () => {
    const a = calendar.fakeClient(ref("c1"), log);
    expect(a).toBeInstanceOf(FakeCalendarClient);
    expect(calendar.fakeClient(ref("c1"), log)).toBe(a);
    expect(calendar.fakeClient(ref("c2"), log)).not.toBe(a);
  });

  it("maps the provider's token errors, then the client's own", () => {
    expect(calendar.upstreamFailure(new OAuth2ConnectionError("invalid_grant", "Rejected."))?.code).toBe(
      "connection_required",
    );
    expect(calendar.upstreamFailure(new OAuth2ConnectionError("token_refresh_failed", "Later."))?.code).toBe(
      "upstream_unavailable",
    );
    expect(calendar.upstreamFailure(new CalendarApiError(401, "Unauthorized"))).toMatchObject({
      code: "connection_required",
      message: expect.stringContaining("reconnect Google Calendar"),
    });
    expect(calendar.upstreamFailure(new CalendarApiError(504, "Slow", "timeout"))?.code).toBe("upstream_timeout");
    expect(calendar.upstreamFailure(new CalendarApiError(500, "Broken"))?.code).toBe("upstream_error");
    expect(calendar.upstreamFailure(new Error("not the client's"))).toBeUndefined();
  });

  it("builds the real client with tokens from the provider, refreshing once after a 401", async () => {
    accessToken.mockClear();
    const seen: string[] = [];
    let calls = 0;
    const fetch = vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers.Authorization ?? init.headers.authorization);
      calls += 1;
      return new Response(calls === 1 ? "{}" : JSON.stringify({ items: [] }), { status: calls === 1 ? 401 : 200 });
    });
    vi.stubGlobal("fetch", fetch);
    try {
      const client = calendar.realClient(ref("c1"), log) as { listEvents(p: object): Promise<{ events: unknown[] }> };
      await expect(client.listEvents({ calendarId: "primary", maxResults: 5 })).resolves.toMatchObject({ events: [] });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(seen).toEqual(["Bearer cached-token", "Bearer fresh-token"]);
    expect(accessToken.mock.calls.map(([, options]) => Boolean(options.forceRefresh))).toEqual([false, true]);
  });
});

describe("retryOnceOnUnauthorized", () => {
  const unauthorized = new Error("401");
  const isUnauthorized = (error: unknown) => error === unauthorized;

  it("retries a method once after an unauthorized error, and never after any other", async () => {
    const onUnauthorized = vi.fn();
    let attempts = 0;
    const client = retryOnceOnUnauthorized(
      {
        name: "plain value",
        async flaky() {
          attempts += 1;
          if (attempts === 1) throw unauthorized;
          return "ok";
        },
        async alwaysUnauthorized(): Promise<string> {
          throw unauthorized;
        },
        async broken(): Promise<string> {
          throw new Error("500");
        },
      },
      isUnauthorized,
      onUnauthorized,
    );
    expect(client.name).toBe("plain value");
    await expect(client.flaky()).resolves.toBe("ok");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    await expect(client.alwaysUnauthorized()).rejects.toBe(unauthorized);
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
    await expect(client.broken()).rejects.toThrow("500");
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
  });
});
