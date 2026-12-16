// An in-process stand-in for the Supabase Management API, seeded with demo projects and tables
// (seed.ts): CONNECTOR_MODE=fake, tests and the conformance suite. It reads SQL with the same parser
// the facts come from, and answers the small part of it that demos and tests use: a SELECT of one
// table (with a LIMIT, and the row limit the action puts around it), and INSERT, UPDATE and DELETE,
// which it records (a DELETE with no WHERE empties the table). Like the real database it refuses a
// write sent read-only, and an unknown table or project. A migration is recorded in the project's
// migration history (its SQL is checked to parse, not run). Advisors and TypeScript types are worked
// out from the seeded tables.
import { parseSync } from "libpg-query";

import {
  DEFAULT_SUPABASE_SETTINGS,
  SupabaseApiError,
  supabaseSettings,
  type SqlParameter,
  type SupabaseAdvisorLint,
  type SupabaseAdvisorType,
  type SupabaseBranch,
  type SupabaseClient,
  type SupabaseLimits,
  type SupabaseMigration,
  type SupabaseProject,
} from "./client.js";
import { analyzeSql, DEFAULT_SQL_SCHEMA, unwrapRowLimit } from "./sql.js";
import { demoSupabase, type SeedSupabaseTable, type SupabaseSeed } from "./seed.js";

export interface FakeSupabaseQuery {
  projectRef: string;
  query: string;
  readOnly: boolean;
  parameters: readonly SqlParameter[];
}

export interface FakeSupabaseMigration {
  projectRef: string;
  name: string;
  query: string;
}

type Node = Record<string, unknown>;
const isObject = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class FakeSupabaseClient implements SupabaseClient {
  readonly limits: SupabaseLimits;
  // Every runQuery call, in order (tests read what reached the "database").
  readonly queries: FakeSupabaseQuery[] = [];
  // runQuery calls that wrote.
  readonly writes: FakeSupabaseQuery[] = [];
  // Every applyMigration call, in order.
  readonly migrationsApplied: FakeSupabaseMigration[] = [];
  private readonly seed: SupabaseSeed;

  constructor(seed: SupabaseSeed = demoSupabase(), settings?: Readonly<Record<string, string | number>>) {
    this.seed = structuredClone(seed);
    const parsed = settings ? supabaseSettings(settings) : DEFAULT_SUPABASE_SETTINGS;
    this.limits = { maxRows: parsed.maxRows, maxResultBytes: parsed.maxResultBytes };
  }

  private knownRef(ref: string): boolean {
    return (
      this.seed.projects.some((project) => project.ref === ref) ||
      Object.values(this.seed.branches).some((branches) => branches.some((branch) => branch.projectRef === ref))
    );
  }

  private checkRef(ref: string): void {
    if (!this.knownRef(ref)) throw new SupabaseApiError(404, "Project not found or not granted.");
  }

  private tablesOf(ref: string): SeedSupabaseTable[] {
    this.checkRef(ref);
    return (this.seed.tables[ref] ??= []);
  }

  // Makes a branch the default (production) one, or a preview again: what Supabase's branch list
  // says changes, as when someone merges or resets branches.
  setBranchDefault(ref: string, isDefault: boolean): void {
    for (const branches of Object.values(this.seed.branches)) {
      for (const branch of branches) if (branch.projectRef === ref) branch.isDefault = isDefault;
    }
  }

  async listProjects(): Promise<SupabaseProject[]> {
    return structuredClone(this.seed.projects);
  }

  async getProject(ref: string): Promise<SupabaseProject> {
    this.checkRef(ref);
    const project = this.seed.projects.find((candidate) => candidate.ref === ref);
    if (project) return structuredClone(project);
    // A preview branch is a project of its own, in its parent's organization and region.
    const branch = Object.values(this.seed.branches)
      .flat()
      .find((candidate) => candidate.projectRef === ref)!;
    const parent = this.seed.projects.find((candidate) => candidate.ref === branch.parentProjectRef);
    return { ...structuredClone(parent ?? this.seed.projects[0]!), ref, name: branch.name };
  }

  async getServiceHealth(ref: string) {
    this.checkRef(ref);
    return structuredClone(this.seed.health[ref] ?? []);
  }

  async listMigrations(ref: string): Promise<SupabaseMigration[]> {
    this.checkRef(ref);
    return structuredClone(this.seed.migrations[ref] ?? []);
  }

  async applyMigration(ref: string, migration: { name: string; query: string }): Promise<void> {
    this.checkRef(ref);
    const analysis = analyzeSql(migration.query);
    if (!analysis.ok) throw new SupabaseApiError(400, analysis.reason);
    this.migrationsApplied.push({ projectRef: ref, ...migration });
    const history = (this.seed.migrations[ref] ??= []);
    // Supabase's version is the UTC time it was applied (YYYYMMDDHHMMSS), always after the last one.
    const now = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const last = history.reduce((max, entry) => (entry.version > max ? entry.version : max), "");
    const version = now > last ? now : String(BigInt(last) + 1n);
    history.push({ version, name: migration.name });
  }

  async listExtensions(ref: string, installedOnly: boolean) {
    this.checkRef(ref);
    return structuredClone(this.seed.extensions[ref] ?? [])
      .filter((extension) => !installedOnly || extension.installedVersion !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listStorageBuckets(ref: string, limit: number) {
    this.checkRef(ref);
    return structuredClone(this.seed.buckets[ref] ?? [])
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit);
  }

  async listEdgeFunctions(ref: string) {
    this.checkRef(ref);
    return structuredClone(this.seed.edgeFunctions[ref] ?? []);
  }

  // Security: a public table without Row Level Security. Performance: a table without a primary key.
  async getAdvisors(ref: string, type: SupabaseAdvisorType): Promise<SupabaseAdvisorLint[]> {
    const tables = this.tablesOf(ref).filter((table) => table.kind === "table");
    const lint = (table: SeedSupabaseTable, name: string, title: string, level: string): SupabaseAdvisorLint => ({
      name,
      title,
      level,
      categories: [type.toUpperCase()],
      description: title,
      detail: `Table \`${table.schema}.${table.name}\`: ${title.toLowerCase()}.`,
      remediation: null,
      metadata: { schema: table.schema, name: table.name, entity: `${table.schema}.${table.name}`, type: "table" },
    });
    if (type === "security") {
      return tables
        .filter((table) => table.schema === DEFAULT_SQL_SCHEMA && !table.rlsEnabled)
        .map((table) => lint(table, "rls_disabled_in_public", "RLS Disabled in Public", "ERROR"));
    }
    return tables
      .filter((table) => !table.columns.some((column) => column.isPrimaryKey))
      .map((table) => lint(table, "no_primary_key", "No Primary Key", "INFO"));
  }

  // A small version of what Supabase generates: each table's and view's Row type.
  async generateTypescriptTypes(ref: string, schemas: readonly string[]): Promise<string> {
    const tables = this.tablesOf(ref);
    const tsType = (dataType: string) =>
      /^(smallint|integer|bigint|real|double precision|numeric)/.test(dataType)
        ? "number"
        : dataType === "boolean"
          ? "boolean"
          : /^jsonb?$/.test(dataType)
            ? "Json"
            : "string";
    const block = (schema: string, views: boolean) =>
      tables
        .filter(
          (table) => table.schema === schema && (table.kind === "view" || table.kind === "materialized_view") === views,
        )
        .map((table) => {
          const columns = table.columns
            .map((column) => `          ${column.name}: ${tsType(column.dataType)}${column.nullable ? " | null" : ""}`)
            .join("\n");
          return `      ${table.name}: {\n        Row: {\n${columns}\n        }\n      }`;
        })
        .join("\n");
    const body = schemas
      .map(
        (schema) =>
          `  ${schema}: {\n    Tables: {\n${block(schema, false)}\n    }\n    Views: {\n${block(schema, true)}\n    }\n  }`,
      )
      .join("\n");
    return `export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]\n\nexport type Database = {\n${body}\n}\n`;
  }

  async listBranches(ref: string): Promise<SupabaseBranch[]> {
    if (!this.knownRef(ref)) throw new SupabaseApiError(404, "Project not found or not granted.");
    return structuredClone(this.seed.branches[ref] ?? []);
  }

  async listTables(ref: string, schemas: readonly string[], limit: number) {
    return this.tablesOf(ref)
      .filter((table) => schemas.includes(table.schema))
      .sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`))
      .slice(0, limit)
      .map(({ columns: _columns, rows: _rows, ...table }) => ({ ...table }));
  }

  async describeTable(ref: string, schema: string, name: string) {
    const found = this.tablesOf(ref).find((table) => table.schema === schema && table.name === name);
    if (!found) return null;
    const { columns, rows: _rows, ...table } = found;
    return { table: { ...table }, columns: structuredClone(columns) };
  }

  async runQuery(
    ref: string,
    query: string,
    options: { readOnly: boolean; parameters?: readonly SqlParameter[] },
  ): Promise<Record<string, unknown>[]> {
    const tables = this.tablesOf(ref);
    const call = { projectRef: ref, query, readOnly: options.readOnly, parameters: options.parameters ?? [] };
    this.queries.push(call);

    const wrapped = unwrapRowLimit(query);
    const text = wrapped?.inner ?? query;
    const analysis = analyzeSql(text);
    if (!analysis.ok) throw new SupabaseApiError(400, analysis.reason);
    const writes = analysis.analysis.statementTypes.some((type) => type !== "select");
    if (writes && options.readOnly) {
      throw new SupabaseApiError(400, "ERROR: 25006: cannot execute this statement in a read-only transaction");
    }

    const find = (name: string) => {
      const table = tables.find((candidate) => `${candidate.schema}.${candidate.name}` === name);
      if (!table) throw new SupabaseApiError(400, `ERROR: 42P01: relation "${name}" does not exist`);
      return table;
    };
    for (const name of analysis.analysis.tables) find(name);
    if (writes) this.writes.push(call);

    const statements = (parseSync(text) as { stmts: { stmt: Node }[] }).stmts;
    let rows: Record<string, unknown>[] = [];
    for (const { stmt } of statements) {
      rows = [];
      if (isObject(stmt.SelectStmt)) {
        rows = this.select(stmt.SelectStmt, find);
      } else if (isObject(stmt.DeleteStmt) && !stmt.DeleteStmt.whereClause) {
        const relation = stmt.DeleteStmt.relation as Node;
        find(relationName(relation)).rows.length = 0;
      }
    }
    return wrapped ? rows.slice(0, wrapped.limit) : rows;
  }

  // SELECT * (or columns) FROM one table [LIMIT n]; any other SELECT returns one row of nothing.
  private select(select: Node, find: (name: string) => SeedSupabaseTable): Record<string, unknown>[] {
    const from = Array.isArray(select.fromClause) ? select.fromClause : [];
    const relation = from.length === 1 && isObject(from[0]) && isObject(from[0].RangeVar) ? from[0].RangeVar : null;
    if (!relation) return [{}];
    let rows = structuredClone(find(relationName(relation)).rows);
    const limit = isObject(select.limitCount) && isObject(select.limitCount.A_Const) ? select.limitCount.A_Const : null;
    // The parse tree leaves out a zero (LIMIT 0 has an empty ival).
    const count =
      limit && isObject(limit.ival) ? (typeof limit.ival.ival === "number" ? limit.ival.ival : 0) : undefined;
    if (count !== undefined) rows = rows.slice(0, count);
    return rows;
  }
}

function relationName(relation: Node): string {
  const schema = typeof relation.schemaname === "string" ? relation.schemaname : DEFAULT_SQL_SCHEMA;
  return `${schema}.${String(relation.relname)}`.toLowerCase();
}
