import { describe, expect, it } from "vitest";

import { analyzeSql, unwrapRowLimit, withRowLimit, type SqlAnalysis } from "./sql.js";

function facts(query: string): SqlAnalysis {
  const result = analyzeSql(query);
  if (!result.ok) throw new Error(`expected ${query} to parse: ${result.reason}`);
  return result.analysis;
}

describe("analyzeSql: the fact table", () => {
  it.each<[string, Partial<SqlAnalysis>]>([
    [
      "select * from public.customers where id = 1",
      { statementTypes: ["select"], tables: ["public.customers"], isReadOnly: true, riskTier: "READ", hasWhere: true },
    ],
    ["values (1), (2)", { statementTypes: ["select"], isReadOnly: true }],
    ["insert into orders select * from public.archive", { statementTypes: ["insert", "select"] }],
    ["SELECT 1", { statementTypes: ["select"], tables: [], isMultiStatement: false, statementCount: 1 }],
    [
      "insert into orders (id) values (3)",
      { statementTypes: ["insert"], tables: ["public.orders"], isReadOnly: false, riskTier: "WRITE" },
    ],
    [
      "update public.orders set status = 'paid' where id = 2",
      { statementTypes: ["update"], hasWhere: true, updatesWithoutWhere: false, riskTier: "WRITE" },
    ],
    [
      "update orders set status = 'void'",
      { statementTypes: ["update"], hasWhere: false, updatesWithoutWhere: true, deletesWithoutWhere: false },
    ],
    [
      "delete from public.orders where id = 2",
      { statementTypes: ["delete"], hasWhere: true, deletesWithoutWhere: false, riskTier: "DESTRUCTIVE" },
    ],
    [
      "create table public.notes (id int)",
      { statementTypes: ["ddl"], tables: ["public.notes"], riskTier: "DESTRUCTIVE" },
    ],
    ["alter table customers add column age int", { statementTypes: ["ddl"], tables: ["public.customers"] }],
    ["truncate public.orders", { statementTypes: ["ddl"], tables: ["public.orders"] }],
    ["grant select on public.orders to anon", { statementTypes: ["ddl"], tables: ["public.orders"] }],
    ["create role agent login", { statementTypes: ["ddl"] }],
    ["select * into public.copy from public.orders", { statementTypes: ["ddl"], isReadOnly: false }],
    ["set search_path = auth", { statementTypes: ["other"], riskTier: "WRITE" }],
    ["begin", { statementTypes: ["other"] }],
    ["do $$ begin perform 1; end $$", { statementTypes: ["other"] }],
    ["call public.rebuild()", { statementTypes: ["other"] }],
    ["copy public.orders from stdin", { statementTypes: ["other", "insert"] }],
  ])("%s", (query, expected) => {
    expect(facts(query)).toMatchObject(expected);
  });

  it("NEGATIVE: DELETE FROM users with no WHERE deletes every row", () => {
    expect(facts("DELETE FROM users")).toMatchObject({
      statementTypes: ["delete"],
      tables: ["public.users"],
      hasWhere: false,
      deletesWithoutWhere: true,
      riskTier: "DESTRUCTIVE",
    });
  });

  it("NEGATIVE: SELECT 1; DROP TABLE x is several statements, one of them DDL", () => {
    expect(facts("SELECT 1; DROP TABLE x")).toMatchObject({
      statementTypes: ["select", "ddl"],
      statementCount: 2,
      isMultiStatement: true,
      tables: ["public.x"],
      isReadOnly: false,
      riskTier: "DESTRUCTIVE",
    });
  });

  it("finds a DELETE hidden in a WITH clause of a SELECT", () => {
    expect(facts("with gone as (delete from public.orders returning *) select * from gone")).toMatchObject({
      statementTypes: ["select", "delete"],
      tables: ["public.orders"],
      deletesWithoutWhere: true,
      isReadOnly: false,
    });
  });

  it("classifies EXPLAIN ANALYZE by the statement it runs", () => {
    expect(facts("explain analyze delete from public.orders")).toMatchObject({
      statementTypes: ["delete"],
      deletesWithoutWhere: true,
    });
  });

  it("classifies a PREPAREd statement by what it would run", () => {
    expect(facts("prepare wipe as delete from orders").statementTypes).toEqual(["other", "delete"]);
  });

  it("does not count names a WITH clause defines as tables, but always counts a write's target", () => {
    expect(facts("with recent as (select * from public.orders) select * from recent").tables).toEqual([
      "public.orders",
    ]);
    expect(facts("with users as (select 1) delete from users").tables).toEqual(["public.users"]);
  });

  it("lower-cases names, keeps schemas, and lists the schemas", () => {
    const analysis = facts('select * from auth.users u join "Public"."Orders" o on true join customers c on true');
    expect(analysis.tables).toEqual(["auth.users", "public.customers", "public.orders"]);
    expect(analysis.schemas).toEqual(["auth", "public"]);
  });

  it("counts a MERGE's update and delete as unfiltered", () => {
    expect(
      facts(
        "merge into public.orders o using public.customers c on o.customer_id = c.id when matched then delete when not matched then do nothing",
      ),
    ).toMatchObject({ statementTypes: ["delete"], deletesWithoutWhere: true, hasWhere: false });
  });

  it("flags functions with side effects, even in a SELECT", () => {
    for (const query of [
      "select pg_terminate_backend(123)",
      "select pg_catalog.pg_sleep(10)",
      "select net.http_post('https://example.com', '{}'::jsonb)",
      "select nextval('orders_id_seq')",
      "select pg_advisory_lock(1)",
      // Called through a schema: Supabase installs http and dblink in `extensions`.
      "select extensions.http_get('http://example.com')",
      `select "extensions"."http_post"('http://example.com', '', 'text/plain')`,
      "select public.nextval('orders_id_seq')",
      "select extensions.dblink_exec('dbname=x', 'delete from t')",
      "select postgres.net.http_get('https://example.com')",
      // SQL handed over as text, which the parser cannot see into.
      "select query_to_xml('select * from auth.users', true, false, '')",
      "select table_to_xml('auth.users', true, false, '')",
      "select * from ts_stat('select body from public.notes')",
    ]) {
      const analysis = facts(query);
      expect(analysis.callsSideEffectFunction, query).toBe(true);
      expect(analysis.isReadOnly, query).toBe(false);
      expect(analysis.riskTier, query).toBe("WRITE");
      expect(analysis.statementTypes, query).toEqual(["select"]);
    }
    expect(facts("select lower(email), count(*) from public.customers group by 1")).toMatchObject({
      callsSideEffectFunction: false,
      functions: ["count", "lower"],
      isReadOnly: true,
    });
  });
});

describe("analyzeSql: fails closed", () => {
  it.each([
    ["SELEC 1", /not valid PostgreSQL: syntax error at or near "SELEC"/],
    ["select * from", /not valid PostgreSQL/],
    ["delete from orders where", /not valid PostgreSQL/],
    ["", /not valid PostgreSQL|no SQL statement/],
    [";;", /no SQL statement/],
    ["-- only a comment", /no SQL statement/],
  ])("refuses %j", (query, reason) => {
    const result = analyzeSql(query);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(reason);
  });
});

describe("withRowLimit", () => {
  it("puts a limit around one plain SELECT, and the fake reads it back", () => {
    const wrapped = withRowLimit("select * from public.customers -- all of them\n;", 11);
    expect(wrapped).toBe(
      "SELECT * FROM (\nselect * from public.customers -- all of them\n) AS gatepoint_result LIMIT 11",
    );
    expect(analyzeSql(wrapped!)).toMatchObject({ ok: true, analysis: { statementTypes: ["select"] } });
    expect(unwrapRowLimit(wrapped!)).toEqual({ inner: "select * from public.customers -- all of them", limit: 11 });
  });

  it("keeps multi-byte text intact (the parser counts UTF-8 bytes)", () => {
    expect(withRowLimit("select 'héllo ✓' as greeting", 2)).toContain("select 'héllo ✓' as greeting");
  });

  it("leaves anything else alone", () => {
    for (const query of [
      "select 1; select 2",
      "delete from orders where id = 1",
      "explain select 1",
      "with gone as (delete from orders returning *) select * from gone",
      "select * into t2 from t",
    ]) {
      expect(withRowLimit(query, 10), query).toBeNull();
    }
  });

  it("gives each caller its own copy of a repeated analysis", () => {
    const query = "select id from public.orders where id = 1";
    const first = facts(query);
    first.tables.push("auth.users");
    first.isReadOnly = false;
    expect(facts(query)).toMatchObject({ tables: ["public.orders"], isReadOnly: true });
  });
});
