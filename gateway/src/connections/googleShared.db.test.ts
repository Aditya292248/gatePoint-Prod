// One Google connection for every Google connector, granted incrementally: with Calendar registered
// next to Gmail (as its wiring PR will do), "Connect Gmail" and then "Connect Google Calendar" for
// the same Google account leave one Connection whose granted scopes are the union Google reports,
// and each connect asks only for its own connector's scopes (Google keeps the earlier grant).
//
// Negative cases: a Calendar connect whose Calendar boxes were unticked is refused for Calendar
// (scope_not_granted) and leaves the Gmail grant as it was; ?connector= must be one of Google's own
// connectors.
import { randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";
import { FakeGoogle } from "../test/fakeGoogle";

vi.mock("../pipeline/connectors", async (importOriginal) => {
  const original = await importOriginal<typeof import("../pipeline/connectors")>();
  const { CONNECTORS, calendarConnector } = await import("@gatepoint/connectors");
  const { createConnectorRegistry } = await import("../pipeline/connectorRegistry");
  return {
    ...original,
    connectorRegistry: createConnectorRegistry(original.registrationsFor([...CONNECTORS, calendarConnector])),
  };
});

const CLIENT_ID = "shared-client.apps.googleusercontent.com";
const CLIENT_SECRET = "shared-client-secret";
const REDIRECT_URI = "http://localhost:3000/v1/connections/google/callback";
const WEB_APP_URL = "http://web.test";
const GMAIL_READONLY = "https://www.googleapis.com/auth/gmail.readonly";
const GMAIL_COMPOSE = "https://www.googleapis.com/auth/gmail.compose";
const GMAIL_SEND = "https://www.googleapis.com/auth/gmail.send";
const EVENTS = "https://www.googleapis.com/auth/calendar.events";
const EVENTS_READONLY = "https://www.googleapis.com/auth/calendar.events.readonly";
const GMAIL_GRANT = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  GMAIL_COMPOSE,
  GMAIL_READONLY,
  GMAIL_SEND,
];

const fake = new FakeGoogle(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
await fake.listen();

process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
process.env.GOOGLE_REDIRECT_URI = REDIRECT_URI;
process.env.GOOGLE_AUTH_URL = `${fake.baseUrl}/auth`;
process.env.GOOGLE_TOKEN_URL = `${fake.baseUrl}/token`;
process.env.GOOGLE_REVOKE_URL = `${fake.baseUrl}/revoke`;
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

const { createLogger } = await import("../lib/logger");
const { createApp } = await import("../app");

describe.skipIf(!databaseUrl)("one Google connection for Gmail and Calendar (real database, fake Google)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  const sub = `sub-${randomBytes(6).toString("hex")}`;

  const as = () => ({ "X-Root-Admin-Token": t.tokens.admin });

  beforeAll(async () => {
    app = createApp({ logger: createLogger({ level: "silent" }) });
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "google-shared");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    await fake.close();
  });

  async function start(query: Record<string, string> = {}): Promise<URL> {
    const response = await request(app).get("/v1/connections/google/start").query(query).set(as());
    expect(response.status, JSON.stringify(response.body)).toBe(302);
    return new URL(response.headers.location);
  }

  /** Starts a connect, plays Google's consent screen granting `scope`, and runs the callback. */
  async function connect(query: Record<string, string>, granted: string[]) {
    const authUrl = await start(query);
    const code = fake.issueCode({
      codeChallenge: authUrl.searchParams.get("code_challenge")!,
      sub,
      email: "priya@acme.example.test",
      scope: granted.join(" "),
    });
    return request(app)
      .get("/v1/connections/google/callback")
      .query({ code, state: authUrl.searchParams.get("state")! })
      .set(as());
  }

  const adminConnections = () =>
    prisma.connection.findMany({
      where: { tenantId: t.tenantId, userId: t.userIds.admin },
      orderBy: { createdAt: "asc" },
    });

  it("asks for every Google connector's scopes without ?connector, and only one connector's with it", async () => {
    const all = (await start()).searchParams;
    expect(all.get("scope")!.split(" ")).toEqual([
      "openid",
      "email",
      ...[GMAIL_COMPOSE, GMAIL_READONLY, GMAIL_SEND, EVENTS, EVENTS_READONLY].sort(),
    ]);
    expect(all.get("include_granted_scopes")).toBe("true");

    const calendar = (await start({ connector: "calendar" })).searchParams;
    expect(calendar.get("scope")!.split(" ")).toEqual(["openid", "email", EVENTS, EVENTS_READONLY]);
    expect(calendar.get("include_granted_scopes")).toBe("true");

    const gmail = (await start({ connector: "gmail" })).searchParams;
    expect(gmail.get("scope")!.split(" ")).toEqual(["openid", "email", GMAIL_COMPOSE, GMAIL_READONLY, GMAIL_SEND]);
  });

  it("refuses a connector Google does not serve, or that is not a connector id", async () => {
    for (const connector of ["github", "nope", "Gmail", "gmail,calendar"]) {
      const response = await request(app).get("/v1/connections/google/start").query({ connector }).set(as());
      expect(response.status, connector).toBe(400);
      expect(["invalid_connector"]).toContain(response.body.error.code);
    }
  });

  it("connecting Calendar after Gmail adds to the same Google connection", async () => {
    const gmail = await connect({ connector: "gmail" }, GMAIL_GRANT);
    expect(gmail.headers.location).toBe(`${WEB_APP_URL}/connections?connected=gmail`);
    const [first] = await adminConnections();
    expect(first).toMatchObject({
      connectorId: "google",
      externalAccountId: sub,
      grantedScopes: [...GMAIL_GRANT].sort(),
    });

    // Google merges the account's grants (include_granted_scopes) and reports the union.
    const calendar = await connect({ connector: "calendar" }, [...GMAIL_GRANT, EVENTS]);
    expect(calendar.headers.location).toBe(`${WEB_APP_URL}/connections?connected=calendar`);

    const rows = await adminConnections();
    expect(rows.map((row) => row.id)).toEqual([first.id]);
    expect(rows[0].grantedScopes).toEqual([...GMAIL_GRANT, EVENTS].sort());

    const listed = await request(app).get("/v1/dashboard/connections").set(as());
    expect(listed.body.connections.find((c: { id: string }) => c.id === first.id)).toMatchObject({
      provider: "google",
      // calendar.events covers the read actions' calendar.events.readonly too.
      connector_ids: ["gmail", "calendar"],
    });
    const added = await prisma.decisionLog.findMany({
      where: { tenantId: t.tenantId, kind: "connection.added", payload: { path: ["connectionId"], equals: first.id } },
      orderBy: { seq: "asc" },
    });
    expect(added.map((entry) => (entry.payload as { reconnected: boolean }).reconnected)).toEqual([false, true]);
  });

  it("NEGATIVE: a Calendar connect with the Calendar boxes unticked is refused and keeps the Gmail grant", async () => {
    const before = await adminConnections();
    const response = await connect({ connector: "calendar" }, GMAIL_GRANT);
    expect(response.headers.location).toBe(`${WEB_APP_URL}/connections?error=scope_not_granted&connector=calendar`);
    const after = await adminConnections();
    expect(after.map((row) => [row.id, row.grantedScopes, row.updatedAt.getTime()])).toEqual(
      before.map((row) => [row.id, row.grantedScopes, row.updatedAt.getTime()]),
    );
  });
});
