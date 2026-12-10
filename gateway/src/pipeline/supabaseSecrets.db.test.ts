// The Supabase credential stays with the gateway. The real Supabase client runs (CONNECTOR_MODE real)
// against a stand-in for the Management API at SUPABASE_API_URL, with an access token from the
// provider. The token goes to Supabase as a Bearer header and nowhere else: not in a result, a stored
// tool call or audit entry, a failure message, or any log line, at any log level.
import { Writable } from "node:stream";

import { SUPABASE_SCOPES } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import { randomBytes } from "crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const TOKEN = `sbp_oauth_${randomBytes(16).toString("hex")}`;
const REF = "acmeprodprojectref01";
const API = "http://supabase.invalid";

vi.mock("../connections/providers", async (importOriginal) => {
  const original = await importOriginal<typeof import("../connections/providers")>();
  return {
    ...original,
    providerEntry: (provider: string) =>
      provider === "supabase"
        ? { ...original.providerEntry("supabase")!, accessToken: async () => TOKEN }
        : original.providerEntry(provider),
  };
});

process.env.CONNECTOR_MODE = "real";
process.env.SUPABASE_API_URL = API;
const databaseUrl = useTestDatabase();

const { executeAction } = await import("./executeAction");
const { saveGridCell, seedGridDefaults } = await import("../policies/gridCells");
const { createLogger } = await import("../lib/logger");

let logs = "";
const log = createLogger({
  level: "trace",
  destination: new Writable({
    write(chunk, _encoding, done) {
      logs += String(chunk);
      done();
    },
  }),
});

// The Management API stand-in: it checks the Bearer token, and echoes nothing of it.
const seen: { url: string; authorization: string | null; body: unknown }[] = [];
async function managementApi(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const authorization = new Headers(init?.headers).get("authorization");
  seen.push({ url, authorization, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (authorization !== `Bearer ${TOKEN}`) return json(401, { message: "Unauthorized" });
  if (url === `${API}/v1/projects`) {
    return json(200, [{ ref: REF, name: "Acme", organization_slug: "acme", region: "eu", status: "ACTIVE_HEALTHY" }]);
  }
  if (url === `${API}/v1/projects/${REF}/branches`) return json(404, { message: "Branching is not enabled" });
  if (url === `${API}/v1/projects/${REF}/database/query`) {
    const { query } = (init?.body ? JSON.parse(String(init.body)) : {}) as { query?: string };
    if (query?.includes("nope")) return json(400, { message: 'ERROR: 42P01: relation "public.nope" does not exist' });
    return json(201, [{ id: 1, email: "ada@example.com" }]);
  }
  return json(404, { message: "Not found" });
}

describe.skipIf(!databaseUrl)("the Supabase token never leaves the gateway (real database, real client)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;

  const run = (query: string) =>
    executeAction(
      {
        tenantId: t.tenantId,
        agentId: t.agentId,
        userId: t.userIds.reviewer,
        actionId: "supabase.run_query",
        args: { project_ref: REF, query },
      },
      { log },
    );

  beforeAll(async () => {
    vi.stubGlobal("fetch", vi.fn(managementApi));
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "supabase-secrets");
    await prisma.ruleGridCell.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.reviewer,
        connectorId: "supabase",
        externalAccountId: "acme",
        externalEmail: "owner@acme.example",
        grantedScopes: Object.values(SUPABASE_SCOPES),
        status: "ACTIVE",
      },
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (t) await cleanupTenants(prisma, [t.tenantId]);
  });

  it("sends the token to Supabase only, and returns, stores and logs none of it", async () => {
    const outcomes = [
      await run("select id, email from public.customers"),
      await run("select * from public.nope"),
      await run("update public.orders set status = 'void' where id = 1"),
    ];
    // An admin allows writes for the last one, so a write's result is checked too.
    await prisma.$transaction((tx) =>
      saveGridCell(
        tx,
        { tenantId: t.tenantId, agentKey: "*", actionId: "supabase.run_query", effect: "ALLOW", conditions: [] },
        t.userIds.admin,
      ),
    );
    outcomes.push(await run("update public.orders set status = 'void' where id = 1"));

    expect(outcomes.map((outcome) => outcome.status)).toEqual(["succeeded", "failed", "approval_pending", "succeeded"]);
    expect(outcomes[0]).toMatchObject({ result: { rows: [{ id: 1, email: "ada@example.com" }], truncated: false } });
    expect(outcomes[1]).toMatchObject({ message: expect.stringContaining('relation "public.nope" does not exist') });

    // Every request reached the stand-in with the token, and the SELECT went read-only.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((request) => request.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(seen.find((request) => request.url.endsWith("/database/query"))?.body).toMatchObject({ read_only: true });

    const toolCalls = await prisma.toolCall.findMany({ where: { tenantId: t.tenantId } });
    const audit = await prisma.auditLog.findMany({ where: { tenantId: t.tenantId } });
    expect(logs.length).toBeGreaterThan(0);
    for (const [what, text] of [
      ["results", JSON.stringify(outcomes)],
      ["tool calls", JSON.stringify(toolCalls)],
      ["audit entries", JSON.stringify(audit)],
      ["logs", logs],
    ] as const) {
      expect(text.includes(TOKEN), `${what} contain the token`).toBe(false);
      expect(text.includes(TOKEN.slice(0, 20)), `${what} contain part of the token`).toBe(false);
    }
  });
});
