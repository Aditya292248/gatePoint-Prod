import { describe, expect, it } from "vitest";

import { defaultConditionsFor, defaultEffectFor } from "../defaults.js";
import { actionOutputSchema, deriveFacts, presetFor, runAction } from "../types.js";
import {
  APPLY_MIGRATION_DEFAULT_CONDITIONS,
  applyMigration,
  capRows,
  capText,
  describeTable,
  generateTypescriptTypes,
  getAdvisors,
  getProject,
  listEdgeFunctions,
  listExtensions,
  listMigrations,
  listProjects,
  listStorageBuckets,
  listTables,
  migrationArgsSchema,
  queryArgsSchema,
  runQuery,
} from "./actions.js";
import { SUPABASE_SCOPES, SupabaseApiError } from "./client.js";
import { FakeSupabaseClient } from "./fake.js";
import { supabaseConnector } from "./manifest.js";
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

describe("supabase project tools", () => {
  it("gets a project with its services' health, judged on the project alone", async () => {
    const { facts, result } = await runAction(getProject, ctx(), { project_ref: SUPABASE_DEMO_PROD_REF });
    expect(facts).toEqual({ project_ref: SUPABASE_DEMO_PROD_REF });
    expect(result).toMatchObject({
      project: { ref: SUPABASE_DEMO_PROD_REF, status: "ACTIVE_HEALTHY", region: "eu-central-1" },
      services: expect.arrayContaining([{ name: "db", healthy: true, status: "ACTIVE_HEALTHY", error: null }]),
    });
    const branch = await runAction(getProject, ctx(), { project_ref: SUPABASE_DEMO_BRANCH_REF });
    expect(branch.result).toMatchObject({ project: { ref: SUPABASE_DEMO_BRANCH_REF, name: "feature-invoices" } });
  });

  it("passes on a rate limit, a timeout or an oversized answer instead of reading it as no services", async () => {
    for (const error of [
      new SupabaseApiError(429, "Slow down", "rate_limited"),
      new SupabaseApiError(0, "Supabase did not answer in time.", "timeout"),
      new SupabaseApiError(200, "Too large", "too_large"),
    ]) {
      const client = new FakeSupabaseClient();
      client.getServiceHealth = async () => {
        throw error;
      };
      await expect(runAction(getProject, ctx(client), { project_ref: SUPABASE_DEMO_PROD_REF })).rejects.toBe(error);
    }
  });

  it("still shows a project whose services don't answer, but lets a 401 through for a token refresh", async () => {
    const client = new FakeSupabaseClient();
    client.getServiceHealth = async () => {
      throw new SupabaseApiError(503, "Project is paused");
    };
    const { result } = await runAction(getProject, ctx(client), { project_ref: SUPABASE_DEMO_PROD_REF });
    expect(result).toMatchObject({ services: null });
    client.getServiceHealth = async () => {
      throw new SupabaseApiError(401, "Unauthorized");
    };
    await expect(runAction(getProject, ctx(client), { project_ref: SUPABASE_DEMO_PROD_REF })).rejects.toMatchObject({
      status: 401,
    });
  });

  it("lists migrations newest first, capped by the gateway's row limit", async () => {
    const { result } = await runAction(listMigrations, ctx(), { project_ref: SUPABASE_DEMO_PROD_REF });
    expect(result).toEqual({
      migrations: [
        { version: "20261101080000", name: "monthly_revenue_view" },
        { version: "20260201100000", name: "create_orders" },
        { version: "20260115090000", name: "create_customers" },
      ],
      truncated: false,
    });
    const capped = await runAction(listMigrations, ctx(new FakeSupabaseClient(demoSupabase(), { maxRows: 1 })), {
      project_ref: SUPABASE_DEMO_PROD_REF,
    });
    expect(capped.result).toMatchObject({ migrations: [{ name: "monthly_revenue_view" }], truncated: true });
  });

  it("lists extensions, or only the installed ones", async () => {
    const all = await runAction(listExtensions, ctx(), { project_ref: SUPABASE_DEMO_PROD_REF });
    expect((all.result as { extensions: { name: string }[] }).extensions.map((e) => e.name)).toEqual([
      "pg_net",
      "pgcrypto",
      "plpgsql",
      "vector",
    ]);
    const installed = await runAction(listExtensions, ctx(), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      installed_only: true,
    });
    expect(installed.facts).toEqual({ project_ref: SUPABASE_DEMO_PROD_REF });
    expect(installed.result).toEqual({
      extensions: [
        expect.objectContaining({ name: "pgcrypto", installed: true, installed_version: "1.3", schema: "extensions" }),
        expect.objectContaining({ name: "plpgsql", installed: true }),
      ],
      truncated: false,
    });
    const capped = await runAction(listExtensions, ctx(new FakeSupabaseClient(demoSupabase(), { maxRows: 2 })), {
      project_ref: SUPABASE_DEMO_PROD_REF,
    });
    expect(capped.result).toMatchObject({ extensions: [{ name: "pg_net" }, { name: "pgcrypto" }], truncated: true });
  });

  it("lists Storage buckets' settings, never their files", async () => {
    const { result } = await runAction(listStorageBuckets, ctx(), { project_ref: SUPABASE_DEMO_PROD_REF });
    expect(result).toEqual({
      buckets: [
        expect.objectContaining({ name: "avatars", public: true, file_size_limit: 1_048_576 }),
        expect.objectContaining({ name: "invoices", public: false, allowed_mime_types: null }),
      ],
      truncated: false,
    });
    const empty = await runAction(listStorageBuckets, ctx(), { project_ref: SUPABASE_DEMO_BRANCH_REF });
    expect(empty.result).toEqual({ buckets: [], truncated: false });
  });

  it("lists Edge Functions with the edge_functions:read scope alone", async () => {
    expect(listEdgeFunctions.scopes).toEqual([SUPABASE_SCOPES.edgeFunctionsRead]);
    const { result } = await runAction(listEdgeFunctions, ctx(), { project_ref: SUPABASE_DEMO_PROD_REF });
    expect(result).toEqual({
      functions: [expect.objectContaining({ slug: "send-receipt", status: "ACTIVE", version: 4, verify_jwt: true })],
      truncated: false,
    });
    const seed = demoSupabase();
    seed.edgeFunctions[SUPABASE_DEMO_PROD_REF] = Array.from({ length: 50 }, (_, index) => ({
      ...seed.edgeFunctions[SUPABASE_DEMO_PROD_REF]![0]!,
      slug: `fn-${index}`,
      name: `fn-${index}`,
    }));
    const capped = await runAction(listEdgeFunctions, ctx(new FakeSupabaseClient(seed, { maxResultBytes: 1_000 })), {
      project_ref: SUPABASE_DEMO_PROD_REF,
    });
    const cut = capped.result as { functions: unknown[]; truncated: boolean };
    expect(cut.truncated).toBe(true);
    expect(cut.functions.length).toBeGreaterThan(0);
    expect(JSON.stringify(cut.functions).length).toBeLessThanOrEqual(1_000);
  });

  it("generates TypeScript types for the named schemas, cut at a whole line when too large", async () => {
    const { facts, result } = await runAction(generateTypescriptTypes, ctx(), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      schemas: ["public", "PUBLIC"],
    });
    expect(facts).toEqual({ project_ref: SUPABASE_DEMO_PROD_REF, schemas: ["public"] });
    const types = (result as { types: string }).types;
    expect(types).toContain("export type Database");
    expect(types).toMatch(/customers: \{\n\s+Row: \{\n\s+id: number/);
    expect(types).toContain("total_cents: number | null");
    const small = await runAction(
      generateTypescriptTypes,
      ctx(new FakeSupabaseClient(demoSupabase(), { maxResultBytes: 120 })),
      {
        project_ref: SUPABASE_DEMO_PROD_REF,
      },
    );
    const cut = small.result as { types: string; truncated: boolean };
    expect(cut.truncated).toBe(true);
    expect(cut.types.endsWith("\n")).toBe(true);
    expect(Buffer.byteLength(cut.types)).toBeLessThanOrEqual(120);
  });

  it("gets the security and performance advisors' findings", async () => {
    const seed = demoSupabase();
    seed.tables[SUPABASE_DEMO_PROD_REF]!.push({
      schema: "public",
      name: "audit_events",
      kind: "table",
      rowEstimate: 0,
      rlsEnabled: false,
      comment: null,
      columns: [],
      rows: [],
    });
    const client = new FakeSupabaseClient(seed);
    const security = await runAction(getAdvisors, ctx(client), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      type: "security",
    });
    expect(security.facts).toEqual({ project_ref: SUPABASE_DEMO_PROD_REF, advisor_type: "security" });
    expect(security.result).toEqual({
      lints: [
        expect.objectContaining({
          name: "rls_disabled_in_public",
          level: "ERROR",
          metadata: expect.objectContaining({ entity: "public.audit_events" }),
        }),
      ],
      truncated: false,
    });
    const performance = await runAction(getAdvisors, ctx(client), {
      project_ref: SUPABASE_DEMO_PROD_REF,
      type: "performance",
    });
    expect(performance.result).toMatchObject({ lints: [{ name: "no_primary_key" }] });
    expect(getAdvisors.args.safeParse({ project_ref: SUPABASE_DEMO_PROD_REF, type: "everything" }).success).toBe(false);
  });

  it("refuses a project the connection was not granted", async () => {
    for (const action of [getProject, listMigrations, listExtensions, listStorageBuckets, listEdgeFunctions]) {
      await expect(runAction(action, ctx(), { project_ref: "zzzzzzzzzzzzzzzzzzzz" })).rejects.toThrow(/not granted/);
    }
  });

  it("returns no key, secret or password from any Supabase tool", () => {
    const names: string[] = [];
    const walk = (schema: unknown) => {
      if (typeof schema !== "object" || schema === null) return;
      const properties = (schema as { properties?: Record<string, unknown> }).properties ?? {};
      for (const [name, inner] of Object.entries(properties)) {
        names.push(name);
        walk(inner);
      }
      walk((schema as { items?: unknown }).items);
    };
    for (const action of supabaseConnector.actions) walk(actionOutputSchema(action));
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((name) => /api_?key|anon_key|service_role|secret|password|token/i.test(name))).toEqual([]);
  });
});

describe("supabase.apply_migration", () => {
  const migrate = (query: string, name = "change_schema", projectRef = SUPABASE_DEMO_BRANCH_REF) => ({
    project_ref: projectRef,
    name,
    query,
  });

  it("applies the SQL as a named migration, which list_migrations then shows first", async () => {
    const client = new FakeSupabaseClient();
    const { facts, result } = await runAction(
      applyMigration,
      ctx(client),
      migrate("create table public.invoices (id bigint primary key, total_cents integer)", "create_invoices"),
    );
    expect(facts).toMatchObject({
      project_ref: SUPABASE_DEMO_BRANCH_REF,
      is_branch: true,
      statement_types: ["ddl"],
      tables: ["public.invoices"],
      risk_tier: "DESTRUCTIVE",
    });
    expect(facts).not.toHaveProperty("row_limit");
    expect(result).toEqual({
      project_ref: SUPABASE_DEMO_BRANCH_REF,
      name: "create_invoices",
      statement_types: ["ddl"],
      tables: ["public.invoices"],
    });
    expect(client.migrationsApplied).toEqual([
      expect.objectContaining({ projectRef: SUPABASE_DEMO_BRANCH_REF, name: "create_invoices" }),
    ]);
    // A migration goes through the migrations endpoint, not run_query's.
    expect(client.queries).toEqual([]);
    const listed = await runAction(listMigrations, ctx(client), { project_ref: SUPABASE_DEMO_BRANCH_REF });
    expect((listed.result as { migrations: { name: string }[] }).migrations[0]).toMatchObject({
      name: "create_invoices",
    });
  });

  it("knows production from Supabase's branch list", async () => {
    const facts = await deriveFacts(
      applyMigration,
      migrationArgsSchema.parse(
        migrate("alter table public.orders add column notes text", "notes", SUPABASE_DEMO_PROD_REF),
      ),
      ctx(),
    );
    expect(facts).toMatchObject({ project_ref: SUPABASE_DEMO_PROD_REF, is_branch: false });
  });

  it("starts as Ask for every migration, with a DELETE of every row blocked", () => {
    expect(defaultEffectFor(applyMigration)).toBe("ASK");
    expect(defaultConditionsFor(applyMigration)).toEqual(APPLY_MIGRATION_DEFAULT_CONDITIONS);
    expect(APPLY_MIGRATION_DEFAULT_CONDITIONS).toEqual([
      { field: "derived.deletes_without_where", operator: "equals", value: true, effect: "BLOCK" },
    ]);
    // Reads stay Allow.
    for (const action of [
      getProject,
      listMigrations,
      listExtensions,
      listStorageBuckets,
      generateTypescriptTypes,
      getAdvisors,
      listEdgeFunctions,
    ]) {
      expect(defaultEffectFor(action), action.id).toBe("ALLOW");
    }
  });

  it("NEGATIVE: a DROP TABLE has facts no default row matches, so the cell's Ask holds it", async () => {
    const facts = await deriveFacts(
      applyMigration,
      migrationArgsSchema.parse(migrate("drop table public.orders")),
      ctx(),
    );
    expect(facts).toMatchObject({
      statement_types: ["ddl"],
      tables: ["public.orders"],
      deletes_without_where: false,
      risk_tier: "DESTRUCTIVE",
    });
    expect(applyMigration.wording?.flags?.(facts).map((flag) => flag.code)).toEqual(["schema_change"]);
  });

  it("NEGATIVE: a DELETE with no WHERE inside a migration matches the Block row", async () => {
    const facts = await deriveFacts(
      applyMigration,
      migrationArgsSchema.parse(migrate("alter table public.orders add column notes text; delete from public.orders")),
      ctx(),
    );
    expect(facts).toMatchObject({ deletes_without_where: true, statement_types: ["ddl", "delete"] });
  });

  it("NEGATIVE: a migration touching auth is seen by the Never these schemas preset", async () => {
    const facts = await deriveFacts(
      applyMigration,
      migrationArgsSchema.parse(
        migrate(
          "create trigger on_signup after insert on auth.users for each row execute function public.handle_new_user()",
        ),
      ),
      ctx(),
    );
    expect(facts.schemas).toEqual(expect.arrayContaining(["auth"]));
    const preset = presetFor(applyMigration, {
      field: "derived.schemas",
      operator: "contains_any",
      value: ["auth", "vault"],
      effect: "BLOCK",
    });
    expect(preset?.id).toBe("never_schemas");
  });

  it("NEGATIVE: refuses unparseable SQL and a bad name before anything is sent", async () => {
    const client = new FakeSupabaseClient();
    const parsed = applyMigration.args.safeParse(migrate("CREATE TABEL x ()"));
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toMatch(/not valid PostgreSQL/);
    expect(applyMigration.args.safeParse(migrate("select 1", "Drop Everything!")).success).toBe(false);
    await expect(runAction(applyMigration, ctx(client), migrate("CREATE TABEL x ()"))).rejects.toThrow();
    expect(client.migrationsApplied).toEqual([]);
  });

  it("offers run_query's presets that fit a migration", () => {
    expect(applyMigration.presets?.map((preset) => preset.id)).toEqual([
      "ask_production",
      "never_statement_kinds",
      "never_tables",
      "never_schemas",
      "only_projects",
    ]);
  });

  it("words the approval with the migration's name and SQL", () => {
    const args = migrate("drop table public.orders", "drop_orders", SUPABASE_DEMO_PROD_REF);
    expect(applyMigration.wording?.summary?.(args, null)).toBe(
      `Apply migration drop_orders to project ${SUPABASE_DEMO_PROD_REF}: "drop table public.orders"`,
    );
    expect(
      applyMigration.wording?.preview?.({
        project_ref: SUPABASE_DEMO_PROD_REF,
        statement_types: ["ddl"],
        tables: ["public.orders"],
      }),
    ).toBe(`Migrate with ddl on ${SUPABASE_DEMO_PROD_REF} touching public.orders`);
  });
});

describe("capText", () => {
  it("keeps whole lines within the byte limit", () => {
    expect(capText("a\nb\n", 10)).toEqual({ text: "a\nb\n", truncated: false });
    expect(capText("aaa\nbbb\nccc", 9)).toEqual({ text: "aaa\nbbb\n", truncated: true });
    expect(capText("no newline at all", 5)).toEqual({ text: "", truncated: true });
  });
});
