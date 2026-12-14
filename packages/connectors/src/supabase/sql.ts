// What a SQL text does, read from PostgreSQL's own parse tree: the facts the Supabase run_query action
// is permissioned on. Nothing here trusts what the agent says about its query.
//
// The parser is libpg-query: PostgreSQL's own parser (the libpg_query extraction of the server's
// grammar, PostgreSQL 18), compiled to WebAssembly. A hand-written grammar (pgsql-ast-parser, say)
// can read a statement differently from the server that runs it, and that difference is exactly what
// an agent probing a permission rule would look for; with the server's own grammar, what is classified
// is what Postgres executes. It needs no native build, and it is actively released (18.3, November 2026).
//
// Fail closed: text the parser refuses, or that holds no statement, has no facts at all (analyzeSql
// returns ok: false with the parser's reason), and the action refuses it before anything is sent.
import { Buffer } from "node:buffer";

import { loadModule, parseSync } from "libpg-query";

// The WebAssembly module loads once, when this module is first imported; parseSync needs it.
await loadModule();

export const SQL_STATEMENT_TYPES = ["select", "insert", "update", "delete", "ddl", "other"] as const;
export type SqlStatementType = (typeof SQL_STATEMENT_TYPES)[number];

// Schema of a table named without one. Supabase projects resolve unqualified names through
// search_path "$user", public, extensions; tables live in public unless a query sets search_path,
// which is a SET statement ("other", so the call asks first by default).
export const DEFAULT_SQL_SCHEMA = "public";

// Utility statements that change no schema, privilege or server setting: transaction control,
// SET/SHOW, cursors, COPY, LISTEN/NOTIFY, maintenance, and the two that run code someone already
// wrote (DO blocks and CALL), which is why "other" asks first by default. Every statement kind not
// listed here or handled as select/insert/update/delete is DDL: a node type a later PostgreSQL adds
// is blocked by default until it is classified.
const OTHER_STATEMENTS = new Set([
  "TransactionStmt",
  "VariableSetStmt",
  "VariableShowStmt",
  "DoStmt",
  "CallStmt",
  "PrepareStmt",
  "ExecuteStmt",
  "DeallocateStmt",
  "CopyStmt",
  "LockStmt",
  "ListenStmt",
  "UnlistenStmt",
  "NotifyStmt",
  "VacuumStmt",
  "CheckPointStmt",
  "DiscardStmt",
  "DeclareCursorStmt",
  "FetchStmt",
  "ClosePortalStmt",
  "ClusterStmt",
  "ReindexStmt",
  "RefreshMatViewStmt",
  "ConstraintsSetStmt",
]);

// Functions that do something besides compute a value, so a query calling them is not a plain read
// even though it is a SELECT: signalling or reconfiguring the server, sleeping, advisory locks,
// sequences, large objects and server files, outbound connections (dblink; Supabase's pg_net and
// http extensions, which can send data out), WAL and replication. Compared without a pg_catalog.
// prefix; every function in the net schema counts.
export const SIDE_EFFECT_FUNCTIONS: ReadonlySet<string> = new Set([
  "pg_terminate_backend",
  "pg_cancel_backend",
  "pg_reload_conf",
  "pg_rotate_logfile",
  "pg_sleep",
  "pg_sleep_for",
  "pg_sleep_until",
  "set_config",
  "nextval",
  "setval",
  "lo_import",
  "lo_export",
  "lo_unlink",
  "lo_create",
  "lo_from_bytea",
  "lo_put",
  "pg_read_file",
  "pg_read_binary_file",
  "pg_ls_dir",
  "pg_stat_file",
  "pg_notify",
  "pg_switch_wal",
  "pg_create_restore_point",
  "pg_promote",
  "pg_logical_emit_message",
  "pg_create_logical_replication_slot",
  "pg_create_physical_replication_slot",
  "pg_drop_replication_slot",
  "http",
  "http_get",
  "http_post",
  "http_put",
  "http_patch",
  "http_delete",
  "http_head",
  // These run SQL handed to them as text, which the parser cannot see into: what they read or
  // write is hidden from the facts.
  "query_to_xml",
  "query_to_xmlschema",
  "query_to_xml_and_xmlschema",
  "cursor_to_xml",
  "cursor_to_xmlschema",
  "table_to_xml",
  "table_to_xmlschema",
  "table_to_xml_and_xmlschema",
  "schema_to_xml",
  "schema_to_xmlschema",
  "schema_to_xml_and_xmlschema",
  "database_to_xml",
  "database_to_xmlschema",
  "database_to_xml_and_xmlschema",
  "ts_stat",
]);
// Matched against the function's own name, so any dblink_* and the advisory locks count.
const SIDE_EFFECT_PREFIXES = ["pg_advisory", "pg_try_advisory", "dblink"];
// Every function in these schemas has side effects (pg_net's outbound HTTP).
const SIDE_EFFECT_SCHEMAS: ReadonlySet<string> = new Set(["net"]);

// Judged by the function's own name, whatever schema it is called through: Supabase installs
// extensions such as http and dblink in `extensions`, and a call may name any schema.
function isSideEffectFunction(name: string): boolean {
  const parts = name.split(".");
  const bare = parts[parts.length - 1] ?? "";
  const schema = parts.length > 1 ? parts[parts.length - 2] : undefined;
  return (
    SIDE_EFFECT_FUNCTIONS.has(bare) ||
    SIDE_EFFECT_PREFIXES.some((prefix) => bare.startsWith(prefix)) ||
    (schema !== undefined && SIDE_EFFECT_SCHEMAS.has(schema))
  );
}

// The risk tier a query's statements add up to: reads only, writes, or something destructive (a
// DELETE or DDL).
export type SqlRiskTier = "READ" | "WRITE" | "DESTRUCTIVE";

export interface SqlAnalysis {
  // Every kind of statement in the text, nested ones included (a DELETE in a WITH clause, the query
  // EXPLAIN ANALYZE runs), each once, in the order first seen.
  statementTypes: SqlStatementType[];
  // Top-level statements.
  statementCount: number;
  isMultiStatement: boolean;
  // Tables, views and sequences it names, as "schema.name" in lower case (an unqualified name is
  // DEFAULT_SQL_SCHEMA's), sorted, without repeats. Names a WITH clause defines are not tables.
  tables: string[];
  // The schemas of `tables`.
  schemas: string[];
  // Functions it calls, as written ("lower" or "net.http_post"), in lower case, sorted.
  functions: string[];
  // Every UPDATE and DELETE has a WHERE clause (true when there are none). MERGE has none.
  hasWhere: boolean;
  deletesWithoutWhere: boolean;
  updatesWithoutWhere: boolean;
  callsSideEffectFunction: boolean;
  // Only SELECT statements and no side-effect function: a plain read.
  isReadOnly: boolean;
  riskTier: SqlRiskTier;
  // The one SELECT statement's own text, for a single plain SELECT (so a row limit can be put
  // around it); null otherwise.
  singleSelectText: string | null;
}

export type SqlAnalysisResult = { ok: true; analysis: SqlAnalysis } | { ok: false; reason: string };

type Node = Record<string, unknown>;

const isObject = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function stringValue(node: unknown): string | undefined {
  if (!isObject(node)) return undefined;
  const inner = isObject(node.String) ? node.String : node;
  return typeof inner.sval === "string" ? inner.sval : undefined;
}

function qualifiedName(parts: unknown): string | undefined {
  if (!Array.isArray(parts)) return undefined;
  const names = parts.map(stringValue);
  if (names.length === 0 || names.some((name) => name === undefined)) return undefined;
  return (names as string[]).join(".").toLowerCase();
}

// Relation name parts: [name], [schema, name] or [catalog, schema, name].
function relationName(schema: string | undefined, name: string): string {
  return `${(schema ?? DEFAULT_SQL_SCHEMA).toLowerCase()}.${name.toLowerCase()}`;
}

// DROP of these names relations, so their names count as tables.
const RELATION_DROP_TYPES = new Set([
  "OBJECT_TABLE",
  "OBJECT_VIEW",
  "OBJECT_MATVIEW",
  "OBJECT_FOREIGN_TABLE",
  "OBJECT_SEQUENCE",
  "OBJECT_INDEX",
]);

const WRITE_STATEMENTS = new Set(["InsertStmt", "UpdateStmt", "DeleteStmt", "MergeStmt"]);

class Collector {
  readonly types: SqlStatementType[] = [];
  readonly tables = new Set<string>();
  readonly functions = new Set<string>();
  deletesWithoutWhere = false;
  updatesWithoutWhere = false;

  addType(type: SqlStatementType): void {
    if (!this.types.includes(type)) this.types.push(type);
  }

  // A statement node, top-level or nested: its own kind, then everything inside it.
  statement(kind: string, body: Node, scope: ReadonlySet<string>, nested = true): void {
    // The table a write targets is always a real one, even when a WITH clause defines the same name.
    if (WRITE_STATEMENTS.has(kind) && isObject(body.relation) && typeof body.relation.relname === "string") {
      const schema = typeof body.relation.schemaname === "string" ? body.relation.schemaname : undefined;
      this.tables.add(relationName(schema, body.relation.relname));
    }
    switch (kind) {
      case "SelectStmt":
        // A VALUES list inside another statement (INSERT ... VALUES) reads nothing.
        if (nested && body.valuesLists && !body.targetList) break;
        this.addType(body.intoClause ? "ddl" : "select");
        break;
      case "InsertStmt":
        this.addType("insert");
        break;
      case "UpdateStmt":
        this.addType("update");
        if (!body.whereClause) this.updatesWithoutWhere = true;
        break;
      case "DeleteStmt":
        this.addType("delete");
        if (!body.whereClause) this.deletesWithoutWhere = true;
        break;
      case "MergeStmt":
        this.merge(body);
        break;
      case "ExplainStmt":
        // EXPLAIN ANALYZE runs its query, so the query's kind is what counts.
        break;
      case "DropStmt":
        this.addType("ddl");
        this.dropped(body);
        break;
      case "CopyStmt":
        // COPY ... FROM loads rows into a table.
        this.addType("other");
        if (body.is_from) this.addType("insert");
        break;
      default:
        this.addType(OTHER_STATEMENTS.has(kind) ? "other" : "ddl");
    }
    this.walk(body, scope);
  }

  // MERGE: each WHEN clause's action; it has no WHERE clause, so its updates and deletes count as
  // unfiltered.
  private merge(body: Node): void {
    const clauses = Array.isArray(body.mergeWhenClauses) ? body.mergeWhenClauses : [];
    if (clauses.length === 0) this.addType("update");
    for (const clause of clauses) {
      const when = isObject(clause) && isObject(clause.MergeWhenClause) ? clause.MergeWhenClause : {};
      if (when.commandType === "CMD_INSERT") this.addType("insert");
      else if (when.commandType === "CMD_UPDATE") {
        this.addType("update");
        this.updatesWithoutWhere = true;
      } else if (when.commandType === "CMD_DELETE") {
        this.addType("delete");
        this.deletesWithoutWhere = true;
      } else if (when.commandType !== "CMD_NOTHING") this.addType("update");
    }
  }

  private dropped(body: Node): void {
    if (typeof body.removeType !== "string" || !RELATION_DROP_TYPES.has(body.removeType)) return;
    const objects = Array.isArray(body.objects) ? body.objects : [];
    for (const object of objects) {
      const items = isObject(object) && isObject(object.List) ? object.List.items : undefined;
      const parts = Array.isArray(items) ? items.map(stringValue) : [];
      if (parts.length === 0 || parts.some((part) => part === undefined)) continue;
      const names = parts as string[];
      this.tables.add(relationName(names.length > 1 ? names[names.length - 2] : undefined, names[names.length - 1]));
    }
  }

  // Everything under a node: nested statements, relations and function calls. `scope` holds the
  // names WITH clauses around this point define, which are not tables.
  walk(value: unknown, scope: ReadonlySet<string>): void {
    if (Array.isArray(value)) {
      for (const item of value) this.walk(item, scope);
      return;
    }
    if (!isObject(value)) return;

    let inner = scope;
    const ctes = isObject(value.withClause) ? value.withClause.ctes : undefined;
    if (Array.isArray(ctes)) {
      const names = ctes.flatMap((cte) =>
        isObject(cte) && isObject(cte.CommonTableExpr) && typeof cte.CommonTableExpr.ctename === "string"
          ? [cte.CommonTableExpr.ctename.toLowerCase()]
          : [],
      );
      inner = new Set([...scope, ...names]);
    }

    // A relation (RangeVar), wrapped or not.
    if (typeof value.relname === "string") {
      const schema = typeof value.schemaname === "string" ? value.schemaname : undefined;
      if (schema !== undefined || !inner.has(value.relname.toLowerCase())) {
        this.tables.add(relationName(schema, value.relname));
      }
    }

    for (const [key, child] of Object.entries(value)) {
      if (key === "FuncCall" && isObject(child)) {
        const name = qualifiedName(child.funcname);
        if (name) this.functions.add(name);
      }
      // Node types are capitalized (SelectStmt); a field holding one is not (InsertStmt.selectStmt).
      if (/^[A-Z][A-Za-z]*Stmt$/.test(key) && isObject(child)) {
        this.statement(key, child, inner);
      } else {
        this.walk(child, inner);
      }
    }
  }
}

// A statement's own text, from the parser's byte offsets (UTF-8, not UTF-16).
function statementText(query: string, raw: Node): string {
  const bytes = Buffer.from(query, "utf8");
  const start = typeof raw.stmt_location === "number" ? raw.stmt_location : 0;
  const length = typeof raw.stmt_len === "number" && raw.stmt_len > 0 ? raw.stmt_len : bytes.length - start;
  return bytes
    .subarray(start, start + length)
    .toString("utf8")
    .trim();
}

function riskTierOf(types: readonly SqlStatementType[], sideEffects: boolean): SqlRiskTier {
  if (types.includes("ddl") || types.includes("delete")) return "DESTRUCTIVE";
  if (types.some((type) => type !== "select") || sideEffects) return "WRITE";
  return "READ";
}

function parseError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const details = (error as { sqlDetails?: { cursorPosition?: number } } | null)?.sqlDetails;
  const at = typeof details?.cursorPosition === "number" ? ` (at character ${details.cursorPosition + 1})` : "";
  return `The query is not valid PostgreSQL: ${message}${at}.`;
}

// The facts of a SQL text, or why there are none.
// A run_query call analyses the same text several times (validating its arguments, deriving its
// facts, running it), and the parser is synchronous: recent answers are kept so it parses once.
const RECENT_ANALYSES_KEPT = 32;
const recentAnalyses = new Map<string, SqlAnalysisResult>();

export function analyzeSql(query: string): SqlAnalysisResult {
  const kept = recentAnalyses.get(query);
  if (kept) return structuredClone(kept);
  const result = analyzeUncached(query);
  if (recentAnalyses.size >= RECENT_ANALYSES_KEPT) {
    recentAnalyses.delete(recentAnalyses.keys().next().value!);
  }
  recentAnalyses.set(query, result);
  return structuredClone(result);
}

function analyzeUncached(query: string): SqlAnalysisResult {
  let tree: { stmts?: unknown };
  try {
    tree = parseSync(query) as { stmts?: unknown };
  } catch (error) {
    return { ok: false, reason: parseError(error) };
  }
  const statements = Array.isArray(tree.stmts) ? tree.stmts.filter(isObject) : [];
  if (statements.length === 0) return { ok: false, reason: "The query holds no SQL statement." };

  const collector = new Collector();
  for (const raw of statements) {
    const stmt = isObject(raw.stmt) ? raw.stmt : {};
    const kinds = Object.keys(stmt);
    if (kinds.length !== 1 || !isObject(stmt[kinds[0]])) {
      return { ok: false, reason: "The query has a statement the gateway cannot read." };
    }
    collector.statement(kinds[0], stmt[kinds[0]] as Node, new Set(), false);
  }

  const tables = [...collector.tables].sort();
  const functions = [...collector.functions].sort();
  const callsSideEffectFunction = functions.some(isSideEffectFunction);
  const statementTypes = collector.types;
  const onlySelect = statementTypes.every((type) => type === "select");
  const only = statements.length === 1 ? (statements[0].stmt as Node) : undefined;
  const singleSelect = only !== undefined && isObject(only.SelectStmt) && !only.SelectStmt.intoClause && onlySelect;

  return {
    ok: true,
    analysis: {
      statementTypes,
      statementCount: statements.length,
      isMultiStatement: statements.length > 1,
      tables,
      schemas: [...new Set(tables.map((table) => table.slice(0, table.indexOf("."))))].sort(),
      functions,
      hasWhere: !collector.deletesWithoutWhere && !collector.updatesWithoutWhere,
      deletesWithoutWhere: collector.deletesWithoutWhere,
      updatesWithoutWhere: collector.updatesWithoutWhere,
      callsSideEffectFunction,
      isReadOnly: onlySelect && !callsSideEffectFunction,
      riskTier: riskTierOf(statementTypes, callsSideEffectFunction),
      singleSelectText: singleSelect ? statementText(query, statements[0]) : null,
    },
  };
}

// Name of the subquery a row limit is put around.
export const ROW_LIMIT_ALIAS = "gatepoint_result";

// A single plain SELECT with a row limit around it, so the database returns at most `limit` rows:
// SELECT * FROM (<statement>) AS gatepoint_result LIMIT <limit>. Null when the text is anything else
// (several statements, a write, EXPLAIN), or when the wrapped text would not parse as one SELECT;
// the caller then runs the text as it is and caps the rows it gets back.
export function withRowLimit(query: string, limit: number): string | null {
  if (!Number.isInteger(limit) || limit < 1) return null;
  const parsed = analyzeSql(query);
  if (!parsed.ok || parsed.analysis.singleSelectText === null) return null;
  const wrapped = `SELECT * FROM (\n${parsed.analysis.singleSelectText}\n) AS ${ROW_LIMIT_ALIAS} LIMIT ${limit}`;
  const check = analyzeSql(wrapped);
  if (!check.ok || check.analysis.statementCount !== 1 || check.analysis.singleSelectText === null) return null;
  return wrapped;
}

// The SELECT inside withRowLimit's wrapper and its limit, or null for text it did not write. For the
// fake client, which reads what the real database would run.
export function unwrapRowLimit(query: string): { inner: string; limit: number } | null {
  const match = new RegExp(`^SELECT \\* FROM \\(\\n([\\s\\S]*)\\n\\) AS ${ROW_LIMIT_ALIAS} LIMIT (\\d+)$`).exec(query);
  return match ? { inner: match[1], limit: Number(match[2]) } : null;
}
