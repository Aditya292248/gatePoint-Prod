import { describe, expect, it } from "vitest";

import { deriveFacts, runAction } from "../types.js";
import { capRows, describeTable, listProjects, listTables, queryArgsSchema, runQuery } from "./actions.js";
import { FakeSupabaseClient } from "./fake.js";
import { demoSupabase, SUPABASE_DEMO_BRANCH_REF, SUPABASE_DEMO_PROD_REF } from "./seed.js";

const ctx = (client = new FakeSupabaseClient()) => ({ client, tenantVerifiedDomains: [] });

describe("supabase schema browsers", () => {
  it("lists the granted projects", async () => {
    const { result } = await runAction(listProjects, ctx(), {});
    expect(result).toEqual({
      projects: [expect.objectContaining({ ref: SUPABASE_DEMO_PROD_REF, organization_slug: "acme-corp" })],
    });
  });

  it("lists the public schema by default, and other schemas when named", async () => {
    const pub = await runAction(listTables, ctx(), { project_ref: SUPABASE_DEMO_PROD_REF });
    expect(pub.facts).toEqual({ project_ref: SUPABASE_DEMO_PROD_REF, schemas: ["public"] });
    expect((pub.result as { tables: { name: string }[] }).tables.map((table) => table.name)).toEqual([
      "customers",
      "monthly_revenue",
      "orders",
    ]);
    const both = await runAction(listTables, ctx(), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      schemas: ["public", "AUTH"],
      limit: 2,
    });
    expect(both.facts.schemas).toEqual(["auth", "public"]);
    expect(both.result).toMatchObject({ truncated: true, tables: [{ schema: "auth" }, { schema: "public" }] });
  });

  it("describes a table, and refuses an unknown one", async () => {
    const { facts, result } = await runAction(describeTable, ctx(), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      table: "customers",
    });
    expect(facts).toEqual({ project_ref: SUPABASE_DEMO_PROD_REF, schema: "public", table: "public.customers" });
    expect(result).toMatchObject({
      table: { rls_enabled: true, kind: "table" },
      columns: expect.arrayContaining([expect.objectContaining({ name: "id", is_primary_key: true })]),
    });
    await expect(
      runAction(describeTable, ctx(), { project_ref: SUPABASE_DEMO_PROD_REF, table: "nope" }),
    ).rejects.toThrow(/No such table/);
  });

  it("refuses a malformed project ref or identifier before any call", () => {
    expect(listTables.args.safeParse({ project_ref: "../../v1/organizations" }).success).toBe(false);
    expect(
      describeTable.args.safeParse({ project_ref: SUPABASE_DEMO_PROD_REF, table: "x; drop table y" }).success,
    ).toBe(false);
  });
});

describe("supabase.run_query", () => {
  it("runs a SELECT read-only with the row limit around it, and returns rows as JSON", async () => {
    const client = new FakeSupabaseClient();
    const { facts, result } = await runAction(runQuery, ctx(client), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      query: "select * from public.customers",
      max_rows: 2,
    });
    expect(facts).toMatchObject({
      statement_types: ["select"],
      is_read_only: true,
      is_branch: false,
      tables: ["public.customers"],
      row_limit: 2,
      risk_tier: "READ",
    });
    expect(client.queries).toEqual([
      expect.objectContaining({ readOnly: true, query: expect.stringMatching(/AS gatepoint_result LIMIT 3$/) }),
    ]);
    expect(result).toMatchObject({ row_count: 2, truncated: true, truncated_reason: "row_limit" });
    expect((result as { rows: unknown[] }).rows[0]).toMatchObject({ email: "ada@example.com" });
  });

  it("sends writes without read-only, and Postgres-style refuses a write sent read-only", async () => {
    const client = new FakeSupabaseClient();
    await runAction(runQuery, ctx(client), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      query: "update public.orders set status = 'paid' where id = 2",
    });
    expect(client.writes).toEqual([expect.objectContaining({ readOnly: false })]);
    await expect(
      client.runQuery(SUPABASE_DEMO_PROD_REF, "delete from public.orders where id = 1", { readOnly: true }),
    ).rejects.toThrow(/read-only transaction/);
  });

  it("caps the result by size, with the reason", async () => {
    const client = new FakeSupabaseClient(demoSupabase(), { maxResultBytes: 200 });
    const { result } = await runAction(runQuery, ctx(client), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      query: "select * from public.customers",
    });
    expect(result).toMatchObject({ truncated: true, truncated_reason: "size_limit" });
    expect(JSON.stringify((result as { rows: unknown[] }).rows).length).toBeLessThanOrEqual(200);
  });

  it("never returns more than the gateway's limit, whatever the agent asks", async () => {
    const client = new FakeSupabaseClient(demoSupabase(), { maxRows: 1 });
    const { facts, result } = await runAction(runQuery, ctx(client), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      query: "select * from public.customers",
      max_rows: 50_000,
    });
    expect(facts.row_limit).toBe(1);
    expect(result).toMatchObject({ row_count: 1, truncated: true });
  });

  it("knows a preview branch from Supabase's branch list, not from the agent", async () => {
    const facts = await deriveFacts(
      runQuery,
      queryArgsSchema.parse({ project_ref: SUPABASE_DEMO_BRANCH_REF, query: "select 1" }),
      ctx(),
    );
    expect(facts).toMatchObject({ project_ref: SUPABASE_DEMO_BRANCH_REF, is_branch: true });
  });

  it("refuses a ref the connection was not granted", async () => {
    await expect(
      deriveFacts(runQuery, queryArgsSchema.parse({ project_ref: "zzzzzzzzzzzzzzzzzzzz", query: "select 1" }), ctx()),
    ).rejects.toThrow(/no project or branch with ref/);
  });

  it("NEGATIVE: unparseable SQL is refused by the arguments, with the parser's reason, and never sent", async () => {
    const client = new FakeSupabaseClient();
    const parsed = runQuery.args.safeParse({ project_ref: SUPABASE_DEMO_PROD_REF, query: "DELETE FROM WHERE" });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toMatch(/not valid PostgreSQL: syntax error/);
    await expect(
      runAction(runQuery, ctx(client), { project_ref: SUPABASE_DEMO_PROD_REF, query: "DELETE FROM WHERE" }),
    ).rejects.toThrow();
    expect(client.queries).toEqual([]);
  });

  it("refuses agent-supplied facts", () => {
    expect(
      runQuery.args.safeParse({
        project_ref: SUPABASE_DEMO_PROD_REF,
        query: "select 1",
        derived: { is_read_only: true },
      }).success,
    ).toBe(false);
  });

  it("words the approval with the SQL and its flags", () => {
    const derived = {
      is_branch: false,
      statement_types: ["select", "ddl"],
      deletes_without_where: false,
      is_multi_statement: true,
      project_ref: SUPABASE_DEMO_PROD_REF,
      tables: ["public.x"],
    };
    expect(
      runQuery.wording?.summary?.({ project_ref: SUPABASE_DEMO_PROD_REF, query: "SELECT 1; DROP TABLE x" }, null),
    ).toBe(`Run SQL on project ${SUPABASE_DEMO_PROD_REF}: "SELECT 1; DROP TABLE x"`);
    expect(runQuery.wording?.flags?.(derived).map((flag) => flag.code)).toEqual([
      "production_project",
      "schema_change",
      "multi_statement",
    ]);
    expect(runQuery.wording?.preview?.(derived)).toBe(`Run select, ddl on ${SUPABASE_DEMO_PROD_REF} touching public.x`);
  });
});

describe("capRows", () => {
  it("keeps whole rows only", () => {
    const rows = [{ a: "x".repeat(10) }, { a: "y".repeat(10) }];
    expect(capRows(rows, 10, 1_000)).toEqual({ rows, truncated: false, reason: null });
    expect(capRows(rows, 1, 1_000)).toEqual({ rows: [rows[0]], truncated: true, reason: "row_limit" });
    expect(capRows(rows, 10, 25)).toEqual({ rows: [rows[0]], truncated: true, reason: "size_limit" });
    expect(capRows([], 10, 10)).toEqual({ rows: [], truncated: false, reason: null });
  });
});
