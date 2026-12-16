// Supabase end to end on the gateway's own defaults: the All agents cell of supabase.run_query is
// seeded as Allow with condition rows, and the facts the rows test come from the SQL's PostgreSQL
// parse tree and Supabase's branch list, never from the agent.
//
// - a SELECT runs read-only and returns rows;
// - an INSERT, an UPDATE, a filtered DELETE and several statements wait for approval;
// - NEGATIVE: DELETE FROM a table with no WHERE, and SELECT 1; DROP TABLE x, are denied with nothing
//   sent to the database;
// - NEGATIVE: SQL the parser refuses is refused as invalid arguments, with the parser's reason,
//   before any upstream call;
// - the rows are ordinary grid rows: an admin's own cell replaces them;
// - apply_migration starts as Ask: NEGATIVE, a DROP TABLE waits for approval with nothing applied,
//   a DELETE of every row inside a migration is denied, and an admin's Never these schemas row on
//   auth denies a migration that touches auth.users.
import {
  SUPABASE_DEMO_BRANCH_REF,
  SUPABASE_DEMO_PROD_REF,
  SUPABASE_SCOPES,
  type FakeSupabaseClient,
} from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import { randomBytes } from "crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction, ExecuteActionError } = await import("./executeAction");
const { saveGridCell, seedGridDefaults } = await import("../policies/gridCells");
const { existingKitFake, resetKitFakes } = await import("./connectors/kit");
const { createLogger } = await import("../lib/logger");

const log = createLogger({ level: "silent" });

describe.skipIf(!databaseUrl)("Supabase run_query on the seeded defaults (real database, fake Supabase)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let connectionId: string;

  const fake = () => existingKitFake("supabase", { tenantId: t.tenantId, connectionId }) as FakeSupabaseClient;
  const call = (actionId: string, args: Record<string, unknown>) =>
    executeAction({ tenantId: t.tenantId, agentId: t.agentId, userId: t.userIds.reviewer, actionId, args }, { log });
  const query = (sql: string) => call("supabase.run_query", { project_ref: SUPABASE_DEMO_PROD_REF, query: sql });
  const migrate = (sql: string, projectRef = SUPABASE_DEMO_BRANCH_REF) =>
    call("supabase.apply_migration", { project_ref: projectRef, name: "change_schema", query: sql });
  const lastDerived = async () =>
    (
      await prisma.toolCall.findFirstOrThrow({
        where: { tenantId: t.tenantId, actionId: "supabase.run_query" },
        orderBy: { createdAt: "desc" },
      })
    ).evaluatedPayload as { derived: Record<string, unknown> };

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "supabase");
    await prisma.ruleGridCell.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.reviewer,
        connectorId: "supabase",
        externalAccountId: `acme-corp-${randomBytes(4).toString("hex")}`,
        externalEmail: "owner@acme.example",
        grantedScopes: Object.values(SUPABASE_SCOPES),
        status: "ACTIVE",
      },
    });
    connectionId = connection.id;
  });

  beforeEach(() => resetKitFakes());

  afterAll(async () => {
    if (t) await cleanupTenants(prisma, [t.tenantId]);
  });

  it("seeds run_query's All agents cell as Allow with the default rows, apply_migration as Ask, and the reads by tier", async () => {
    const cells = await prisma.ruleGridCell.findMany({
      where: { tenantId: t.tenantId, agentKey: "*", actionId: { startsWith: "supabase." } },
    });
    expect(cells.map((cell) => [cell.actionId, cell.effect]).sort(([a], [b]) => a.localeCompare(b))).toEqual([
      ["supabase.apply_migration", "ASK"],
      ["supabase.describe_table", "ALLOW"],
      ["supabase.generate_typescript_types", "ALLOW"],
      ["supabase.get_advisors", "ALLOW"],
      ["supabase.get_project", "ALLOW"],
      ["supabase.list_edge_functions", "ALLOW"],
      ["supabase.list_extensions", "ALLOW"],
      ["supabase.list_migrations", "ALLOW"],
      ["supabase.list_projects", "ALLOW"],
      ["supabase.list_storage_buckets", "ALLOW"],
      ["supabase.list_tables", "ALLOW"],
      ["supabase.run_query", "ALLOW"],
    ]);
    expect(cells.find((cell) => cell.actionId === "supabase.apply_migration")?.conditions).toEqual([
      { field: "derived.deletes_without_where", operator: "equals", value: true, effect: "BLOCK" },
    ]);
    const runQuery = cells.find((cell) => cell.actionId === "supabase.run_query")!;
    expect(runQuery.custom).toBe(false);
    expect(runQuery.conditions).toEqual(
      expect.arrayContaining([
        { field: "derived.statement_types", operator: "contains", value: "insert", effect: "ASK" },
        { field: "derived.statement_types", operator: "contains", value: "update", effect: "ASK" },
        { field: "derived.is_multi_statement", operator: "equals", value: true, effect: "ASK" },
        { field: "derived.statement_types", operator: "contains", value: "ddl", effect: "BLOCK" },
        { field: "derived.deletes_without_where", operator: "equals", value: true, effect: "BLOCK" },
      ]),
    );
  });

  it("runs a SELECT read-only and returns the rows", async () => {
    const outcome = await query("select * from public.customers");
    expect(outcome).toMatchObject({
      status: "succeeded",
      result: { statement_types: ["select"], row_count: 3, truncated: false },
    });
    expect(fake().queries).toEqual([expect.objectContaining({ readOnly: true })]);
    expect((await lastDerived()).derived).toMatchObject({ is_read_only: true, risk_tier: "READ", is_branch: false });
  });

  it.each([
    "insert into public.orders (id, customer_id, total_cents, status) values (3, 1, 100, 'paid')",
    "update public.orders set status = 'void' where id = 1",
    "delete from public.orders where id = 1",
    "select 1; select 2",
    "select * from auth.users",
    "select pg_sleep(5)",
  ])("asks before %s", async (sql) => {
    expect(await query(sql)).toMatchObject({ status: "approval_pending" });
    expect(fake()?.queries ?? []).toEqual([]);
  });

  it("NEGATIVE: denies DELETE FROM a table with no WHERE, and sends nothing", async () => {
    expect(await query("DELETE FROM public.orders")).toMatchObject({ status: "denied", code: "policy_denied" });
    expect((await lastDerived()).derived).toMatchObject({
      statement_types: ["delete"],
      has_where: false,
      deletes_without_where: true,
      risk_tier: "DESTRUCTIVE",
    });
    expect(fake()?.queries ?? []).toEqual([]);
  });

  it("NEGATIVE: denies SELECT 1; DROP TABLE x as several statements with DDL, and sends nothing", async () => {
    expect(await query("SELECT 1; DROP TABLE x")).toMatchObject({ status: "denied", code: "policy_denied" });
    expect((await lastDerived()).derived).toMatchObject({
      statement_types: ["select", "ddl"],
      is_multi_statement: true,
      statement_count: 2,
      tables: ["public.x"],
    });
    expect(fake()?.queries ?? []).toEqual([]);
  });

  it("NEGATIVE: refuses SQL the parser cannot read, with its reason, before any upstream call", async () => {
    const attempt = query("DELETE FROM WHERE id = 1");
    await expect(attempt).rejects.toBeInstanceOf(ExecuteActionError);
    await expect(attempt).rejects.toMatchObject({
      code: "invalid_args",
      details: [expect.objectContaining({ message: expect.stringMatching(/not valid PostgreSQL: syntax error/) })],
    });
    expect(existingKitFake("supabase", { tenantId: t.tenantId, connectionId })).toBeUndefined();
  });

  it("lets an admin replace the default rows: their own Allow cell runs a write", async () => {
    await prisma.$transaction((tx) =>
      saveGridCell(
        tx,
        { tenantId: t.tenantId, agentKey: "*", actionId: "supabase.run_query", effect: "ALLOW", conditions: [] },
        t.userIds.admin,
      ),
    );
    expect(await query("update public.orders set status = 'void' where id = 1")).toMatchObject({ status: "succeeded" });
    expect(fake().writes).toEqual([expect.objectContaining({ readOnly: false })]);
  });

  it("runs the new reads at once", async () => {
    expect(await call("supabase.list_migrations", { project_ref: SUPABASE_DEMO_PROD_REF })).toMatchObject({
      status: "succeeded",
      result: { migrations: expect.arrayContaining([expect.objectContaining({ name: "create_orders" })]) },
    });
    expect(
      await call("supabase.get_advisors", { project_ref: SUPABASE_DEMO_PROD_REF, type: "security" }),
    ).toMatchObject({ status: "succeeded", result: { lints: [] } });
  });

  it("NEGATIVE: holds a migration that drops a table for approval, and applies nothing", async () => {
    expect(await migrate("drop table public.orders", SUPABASE_DEMO_PROD_REF)).toMatchObject({
      status: "approval_pending",
    });
    const derived = (
      await prisma.toolCall.findFirstOrThrow({
        where: { tenantId: t.tenantId, actionId: "supabase.apply_migration" },
        orderBy: { createdAt: "desc" },
      })
    ).evaluatedPayload as { derived: Record<string, unknown> };
    expect(derived.derived).toMatchObject({ statement_types: ["ddl"], tables: ["public.orders"], is_branch: false });
    expect(fake()?.migrationsApplied ?? []).toEqual([]);
  });

  it("holds even a harmless migration on a preview branch: the cell is Ask", async () => {
    expect(await migrate("alter table public.orders add column notes text")).toMatchObject({
      status: "approval_pending",
    });
    expect(fake()?.migrationsApplied ?? []).toEqual([]);
  });

  it("NEGATIVE: denies a migration that deletes every row of a table", async () => {
    expect(await migrate("alter table public.orders add column notes text; delete from public.orders")).toMatchObject({
      status: "denied",
      code: "policy_denied",
    });
    expect(fake()?.migrationsApplied ?? []).toEqual([]);
  });

  it("NEGATIVE: an admin's Never these schemas row on auth denies a migration on auth.users", async () => {
    await prisma.$transaction((tx) =>
      saveGridCell(
        tx,
        {
          tenantId: t.tenantId,
          agentKey: "*",
          actionId: "supabase.apply_migration",
          effect: "ASK",
          conditions: [
            { field: "derived.schemas", operator: "contains_any", value: ["auth", "vault"], effect: "BLOCK" },
          ],
        },
        t.userIds.admin,
      ),
    );
    expect(
      await migrate(
        "create trigger on_signup after insert on auth.users for each row execute function public.handle_new_user()",
      ),
    ).toMatchObject({ status: "denied", code: "policy_denied" });
    expect(fake()?.migrationsApplied ?? []).toEqual([]);
  });
});
