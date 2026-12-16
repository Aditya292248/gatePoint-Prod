// The Supabase actions. The browsers (list_projects, get_project, list_tables, describe_table,
// list_migrations, list_extensions, list_storage_buckets, generate_typescript_types, get_advisors,
// list_edge_functions) are reads. run_query and apply_migration send the agent's SQL to the project,
// and what it may do is decided by the facts the gateway reads from the SQL's PostgreSQL parse tree
// (sql.ts) and from Supabase (is the project a preview branch?), never by anything the agent says
// about its query. SQL that does not parse is refused with the parser's reason before anything is
// sent or recorded as a decision. No action returns a project's API keys or other secrets.
//
// Rows come back as JSON objects, capped at the gateway's row and size limits (SUPABASE_MAX_ROWS,
// SUPABASE_MAX_RESULT_BYTES), with `truncated` set when anything was left out.
import { Buffer } from "node:buffer";

import type { GridCondition } from "@gatepoint/policy";
import { z } from "zod";

import {
  defineAction,
  type ActionDefinition,
  type ActionWording,
  type ApprovalFlag,
  type ConditionPreset,
  type DeriveContext,
  type DerivedFacts,
  type FactDeclaration,
  type UpstreamFacts,
} from "../types.js";
import { displayText, quotedText } from "../wording.js";
import {
  SUPABASE_ADVISOR_TYPES,
  SUPABASE_PROJECT_REF_PATTERN,
  SUPABASE_SCOPES,
  SUPABASE_TABLE_KINDS,
  SupabaseApiError,
  type SupabaseClient,
  type SupabaseProject,
} from "./client.js";
import { SUPABASE_DEMO_BRANCH_REF, SUPABASE_DEMO_PROD_REF } from "./seed.js";
import { analyzeSql, SQL_STATEMENT_TYPES, withRowLimit, type SqlAnalysis } from "./sql.js";

const CONNECTOR_ID = "supabase";

function defineSupabaseAction<TArgs extends z.ZodTypeAny, TResult extends z.ZodTypeAny>(
  action: ActionDefinition<TArgs, TResult, SupabaseClient>,
): ActionDefinition<TArgs, TResult, SupabaseClient> {
  return defineAction(action);
}

// ---- Argument schemas --------------------------------------------------------------------------

export const projectRefSchema = z
  .string()
  .regex(SUPABASE_PROJECT_REF_PATTERN, "Expected a project ref: 20 lower-case letters or digits")
  .describe("The project's ref (the 20-letter id in its dashboard URL), as list_projects returns it");

// A schema or table name as Postgres stores it (unquoted names are lower case).
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const identifierSchema = z.string().regex(IDENTIFIER_PATTERN, "Expected a schema or table name");

const MAX_QUERY_LENGTH = 100_000;
const MAX_SCHEMAS = 10;
const DEFAULT_TABLE_LIMIT = 200;
const MAX_TABLE_LIMIT = 1_000;
// Projects whose branches run_query reads to find a preview branch named by ref.
export const MAX_PROJECTS_SCANNED_FOR_BRANCH = 10;

const sqlTextSchema = z
  .string()
  .min(1)
  .max(MAX_QUERY_LENGTH)
  .superRefine((query, ctx) => {
    // Fail closed: SQL the PostgreSQL parser refuses has no facts, so it is never sent.
    const parsed = analyzeSql(query);
    if (!parsed.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: parsed.reason });
  });

export const queryArgsSchema = z
  .object({
    project_ref: projectRefSchema,
    query: sqlTextSchema.describe(
      "PostgreSQL to run. Schema-qualify table names (public.orders). Several statements separated by ; are allowed, but each kind of statement may need approval.",
    ),
    parameters: z
      .array(z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()]))
      .max(100)
      .optional()
      .describe("Values for $1, $2, ... placeholders in the query"),
    max_rows: z
      .number()
      .int()
      .min(1)
      .max(100_000)
      .optional()
      .describe("Return at most this many rows (the gateway's own limit applies when lower)"),
  })
  .strict();

// A migration's name as the Supabase CLI writes it: snake_case.
const MIGRATION_NAME_PATTERN = /^[a-z0-9][a-z0-9_]{0,99}$/;

export const migrationArgsSchema = z
  .object({
    project_ref: projectRefSchema,
    name: z
      .string()
      .regex(MIGRATION_NAME_PATTERN, "Expected a snake_case name: lower-case letters, digits and _")
      .describe("A short snake_case name for the migration, e.g. create_invoices"),
    query: sqlTextSchema.describe(
      "The migration's PostgreSQL (CREATE TABLE, ALTER TABLE, CREATE POLICY...). Schema-qualify names (public.invoices). It runs once and is recorded in the project's migration history.",
    ),
  })
  .strict();

// ---- Facts ---------------------------------------------------------------------------------------

const PROJECT_FACT = {
  project_ref: { kind: "text", label: "Project (ref)", format: "lower_case" },
} as const satisfies Record<string, FactDeclaration>;

const QUERY_FACTS = {
  ...PROJECT_FACT,
  is_branch: {
    kind: "boolean",
    label: "The project is a preview branch",
    falseLabel: "The project is not a preview branch (production, or a project without branching)",
    askReason: "when it runs on a production project",
  },
  statement_types: {
    kind: "text",
    label: "Kinds of statement (select, insert, update, delete, ddl or other)",
    format: "lower_case",
    askReason: "when the SQL writes data or changes the schema",
  },
  risk_tier: { kind: "text", label: "Risk (READ, WRITE or DESTRUCTIVE)", format: "upper_case" },
  statement_count: { kind: "number", label: "Number of statements" },
  is_multi_statement: {
    kind: "boolean",
    label: "It holds more than one statement",
    falseLabel: "It is a single statement",
    askReason: "when the SQL holds more than one statement",
  },
  is_read_only: {
    kind: "boolean",
    label: "It only reads (SELECT statements, no function with side effects)",
    falseLabel: "It does more than read",
  },
  tables: { kind: "text", label: "Tables it names (schema.table)", format: "lower_case" },
  schemas: {
    kind: "text",
    label: "Schemas of the tables it names",
    format: "lower_case",
    askReason: "when it reads a sensitive schema",
  },
  has_where: {
    kind: "boolean",
    label: "Every UPDATE and DELETE has a WHERE clause",
    falseLabel: "An UPDATE or DELETE has no WHERE clause",
  },
  deletes_without_where: {
    kind: "boolean",
    label: "It deletes every row of a table (a DELETE with no WHERE)",
    falseLabel: "Every DELETE has a WHERE clause",
  },
  updates_without_where: {
    kind: "boolean",
    label: "It updates every row of a table (an UPDATE with no WHERE)",
    falseLabel: "Every UPDATE has a WHERE clause",
  },
  calls_side_effect_function: {
    kind: "boolean",
    label:
      "It calls a function with side effects (sleep, locks, sequences, outbound HTTP, server signals) or one that runs SQL given as text",
    falseLabel: "It calls no function with side effects",
    askReason: "when it calls a function with side effects",
  },
  row_limit: { kind: "number", label: "The most rows it returns" },
} as const satisfies Record<string, FactDeclaration>;

// A migration is judged on the same facts as a query, without a row limit: it returns no rows.
const { row_limit: _rowLimit, ...MIGRATION_FACTS } = QUERY_FACTS;

// What run_query's lookup read: which granted project the ref is, and the gateway's row limit.
const queryUpstreamSchema = z.object({
  projectRef: z.string().regex(SUPABASE_PROJECT_REF_PATTERN),
  isBranch: z.boolean(),
  maxRows: z.number().int().positive(),
});
type QueryUpstream = z.infer<typeof queryUpstreamSchema>;

function parseUpstream(ctx: DeriveContext, actionId: string): QueryUpstream {
  const parsed = queryUpstreamSchema.safeParse(ctx.upstream);
  if (!parsed.success) {
    throw new Error(`${actionId}: derive needs the project looked up first (use deriveFacts or runAction)`);
  }
  return parsed.data;
}

function analysisOf(query: string): SqlAnalysis {
  const parsed = analyzeSql(query);
  // Unreachable through the args schema, which refuses such SQL; thrown so no facts exist for it.
  if (!parsed.ok) throw new SupabaseApiError(400, parsed.reason);
  return parsed.analysis;
}

const rowLimitFor = (requested: number | undefined, maxRows: number) => Math.min(requested ?? maxRows, maxRows);

// The facts run_query and apply_migration share: the project, and what the SQL does.
function sqlFacts(upstream: QueryUpstream, analysis: SqlAnalysis): DerivedFacts {
  return {
    project_ref: upstream.projectRef,
    is_branch: upstream.isBranch,
    statement_types: analysis.statementTypes,
    risk_tier: analysis.riskTier,
    statement_count: analysis.statementCount,
    is_multi_statement: analysis.isMultiStatement,
    is_read_only: analysis.isReadOnly,
    tables: analysis.tables,
    schemas: analysis.schemas,
    has_where: analysis.hasWhere,
    deletes_without_where: analysis.deletesWithoutWhere,
    updates_without_where: analysis.updatesWithoutWhere,
    calls_side_effect_function: analysis.callsSideEffectFunction,
  };
}

// Whether a ref is a granted project, and whether Supabase lists it as a preview branch: the ref
// itself, or (for a branch, which /v1/projects may not list) one of the branches of a granted
// project. Only a branch Supabase marks as not the default one counts as a preview branch, so a
// project it cannot place is treated as production, the stricter case.
async function lookupProject(client: SupabaseClient, ref: string): Promise<{ isBranch: boolean }> {
  const projects = await client.listProjects();
  if (projects.some((project) => project.ref === ref)) {
    const branches = await client.listBranches(ref);
    const own = branches.find((branch) => branch.projectRef === ref);
    return { isBranch: own !== undefined && !own.isDefault };
  }
  for (const project of projects.slice(0, MAX_PROJECTS_SCANNED_FOR_BRANCH)) {
    const branch = (await client.listBranches(project.ref)).find((candidate) => candidate.projectRef === ref);
    if (branch) return { isBranch: !branch.isDefault };
  }
  throw new SupabaseApiError(404, `The connection has no project or branch with ref ${ref}.`);
}

// ---- Presets and defaults ------------------------------------------------------------------------

const ONLY_PROJECTS_PRESET: ConditionPreset = {
  id: "only_projects",
  label: "Only these projects",
  description: "Refuses any other project. You can change the condition to Ask once it is added.",
  field: "derived.project_ref",
  operator: "not_in",
  effect: "BLOCK",
  entryLabel: "Project refs",
  sentences: {
    BLOCK: "Can only use the projects {values}",
    ASK: "Will ask you before using a project other than {values}",
    ALLOW: "Won't ask before using a project other than {values}",
  },
};

const QUERY_PRESETS: readonly ConditionPreset[] = [
  {
    id: "read_only",
    label: "Read only",
    description: "Refuses any SQL that does more than read: writes, schema changes, other statements.",
    field: "derived.is_read_only",
    operator: "equals",
    value: false,
    effect: "BLOCK",
    sentences: {
      BLOCK: "Can only run SQL that reads",
      ASK: "Will ask you before running SQL that does more than read",
      ALLOW: "Won't ask before running SQL that does more than read",
    },
  },
  {
    id: "ask_production",
    label: "Ask before using production",
    description: "Holds SQL on any project that is not a preview branch until someone approves it.",
    field: "derived.is_branch",
    operator: "equals",
    value: false,
    effect: "ASK",
    sentences: {
      BLOCK: "Can only run SQL on preview branches",
      ASK: "Will ask you before running SQL on a production project",
      ALLOW: "Won't ask before running SQL on a production project",
    },
  },
  {
    id: "never_statement_kinds",
    label: "Never these kinds of statement",
    description: "Refuses SQL that holds any of these kinds: select, insert, update, delete, ddl or other.",
    field: "derived.statement_types",
    operator: "contains_any",
    effect: "BLOCK",
    entryLabel: "Kinds (select, insert, update, delete, ddl, other)",
    sentences: {
      BLOCK: "Can't run SQL with {values} statements",
      ASK: "Will ask you before running SQL with {values} statements",
      ALLOW: "Won't ask before running SQL with {values} statements",
    },
  },
  {
    id: "never_tables",
    label: "Never these tables",
    description: "Refuses SQL that names any of these tables (schema.table).",
    field: "derived.tables",
    operator: "contains_any",
    effect: "BLOCK",
    entryLabel: "Tables (schema.table)",
    sentences: {
      BLOCK: "Can't use the tables {values}",
      ASK: "Will ask you before using the tables {values}",
      ALLOW: "Won't ask before using the tables {values}",
    },
  },
  {
    id: "never_schemas",
    label: "Never these schemas",
    description: "Refuses SQL that names a table in any of these schemas (auth, vault, storage...).",
    field: "derived.schemas",
    operator: "contains_any",
    effect: "BLOCK",
    entryLabel: "Schemas",
    sentences: {
      BLOCK: "Can't use tables in the {values} schemas",
      ASK: "Will ask you before using tables in the {values} schemas",
      ALLOW: "Won't ask before using tables in the {values} schemas",
    },
  },
  {
    id: "ask_multi_statement",
    label: "Ask before several statements",
    description: "Holds SQL that holds more than one statement until someone approves it.",
    field: "derived.is_multi_statement",
    operator: "equals",
    value: true,
    effect: "ASK",
    sentences: {
      BLOCK: "Can only run one statement at a time",
      ASK: "Will ask you before running several statements at once",
      ALLOW: "Won't ask before running several statements at once",
    },
  },
  ONLY_PROJECTS_PRESET,
];

// A migration changes the schema by design, so "read only" and "several statements" make no sense
// for it; the rest of run_query's presets do.
const MIGRATION_PRESETS: readonly ConditionPreset[] = QUERY_PRESETS.filter(
  (preset) => preset.id !== "read_only" && preset.id !== "ask_multi_statement",
);

// For the actions that read named schemas (list_tables, generate_typescript_types).
const NEVER_LIST_SCHEMAS_PRESET: ConditionPreset = {
  id: "never_schemas",
  label: "Never these schemas",
  description: "Refuses reading any of these schemas.",
  field: "derived.schemas",
  operator: "contains_any",
  effect: "BLOCK",
  entryLabel: "Schemas",
  sentences: {
    BLOCK: "Can't read the {values} schemas",
    ASK: "Will ask you before reading the {values} schemas",
    ALLOW: "Won't ask before reading the {values} schemas",
  },
};

// Schemas whose tables hold credentials or secrets on every Supabase project: Supabase Auth's users
// and sessions, and Supabase Vault's decrypted secrets.
export const SUPABASE_SENSITIVE_SCHEMAS: readonly string[] = ["auth", "vault"];

const row = (
  field: string,
  operator: GridCondition["operator"],
  value: GridCondition["value"],
  effect: GridCondition["effect"],
) => ({ field, operator, value, effect }) as GridCondition;

// What every workspace starts with for run_query, before anyone sets a rule: a SELECT runs, a write
// asks first, and a schema change or a DELETE of every row is blocked. All of it is ordinary rows of
// the All agents cell, so an admin changes or removes any of them on the Permissions page.
export const RUN_QUERY_DEFAULT_CONDITIONS: readonly GridCondition[] = Object.freeze([
  row("derived.statement_types", "contains", "insert", "ASK"),
  row("derived.statement_types", "contains", "update", "ASK"),
  row("derived.statement_types", "contains", "delete", "ASK"),
  row("derived.statement_types", "contains", "other", "ASK"),
  row("derived.is_multi_statement", "equals", true, "ASK"),
  row("derived.calls_side_effect_function", "equals", true, "ASK"),
  row("derived.schemas", "contains_any", [...SUPABASE_SENSITIVE_SCHEMAS], "ASK"),
  row("derived.statement_types", "contains", "ddl", "BLOCK"),
  row("derived.deletes_without_where", "equals", true, "BLOCK"),
]);

// apply_migration asks first, whatever the SQL: a migration changes the schema and is kept in the
// project's history. A DELETE of every row inside one is blocked, as it is for run_query.
export const APPLY_MIGRATION_DEFAULT_CONDITIONS: readonly GridCondition[] = Object.freeze([
  row("derived.deletes_without_where", "equals", true, "BLOCK"),
]);

// ---- Wording ---------------------------------------------------------------------------------------

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

function queryFlags(derived: DerivedFacts): ApprovalFlag[] {
  const types = list(derived.statement_types);
  const flags: ApprovalFlag[] = [];
  if (derived.is_branch === false) flags.push({ code: "production_project", label: "Production project" });
  if (types.includes("ddl")) flags.push({ code: "schema_change", label: "Changes the schema" });
  if (derived.deletes_without_where === true) flags.push({ code: "deletes_all_rows", label: "Deletes every row" });
  if (derived.updates_without_where === true) flags.push({ code: "updates_all_rows", label: "Updates every row" });
  if (derived.is_multi_statement === true) flags.push({ code: "multi_statement", label: "Several statements" });
  if (derived.calls_side_effect_function === true) {
    flags.push({ code: "side_effect_function", label: "Calls a function with side effects" });
  }
  return flags;
}

function sqlPreview(verb: string, derived: DerivedFacts): string {
  const types = list(derived.statement_types).join(", ") || "SQL";
  const tables = list(derived.tables);
  const on = derived.project_ref ? ` on ${displayText(derived.project_ref)}` : "";
  return `${verb} ${types}${on}${tables.length ? ` touching ${displayText(tables.join(", "), 120)}` : ""}`;
}

const RUN_QUERY_WORDING: ActionWording = {
  phrase: "run SQL on Supabase",
  noun: "Supabase query",
  // The reviewer reads the SQL itself (shown in full in the call's details); the sentence quotes its start.
  summary: (args) => `Run SQL on project ${displayText(args.project_ref)}: ${quotedText(args.query, 200)}`,
  preview: (derived) => sqlPreview("Run", derived),
  flags: queryFlags,
};

const APPLY_MIGRATION_WORDING: ActionWording = {
  phrase: "apply a Supabase migration",
  noun: "Supabase migration",
  summary: (args) =>
    `Apply migration ${displayText(args.name)} to project ${displayText(args.project_ref)}: ${quotedText(args.query, 200)}`,
  preview: (derived) => sqlPreview("Migrate with", derived),
  flags: queryFlags,
};

// ---- Results ---------------------------------------------------------------------------------------

const projectResultSchema = z.object({
  ref: z.string(),
  name: z.string(),
  organization_slug: z.string(),
  region: z.string(),
  status: z.string(),
  created_at: z.string(),
  postgres_version: z.string().nullable(),
});

const tableResultSchema = z.object({
  schema: z.string(),
  name: z.string(),
  kind: z.enum(SUPABASE_TABLE_KINDS),
  row_estimate: z.number().nullable(),
  rls_enabled: z.boolean(),
  comment: z.string().nullable(),
});

const toProjectResult = (project: SupabaseProject) => ({
  ref: project.ref,
  name: project.name,
  organization_slug: project.organizationSlug,
  region: project.region,
  status: project.status,
  created_at: project.createdAt,
  postgres_version: project.postgresVersion,
});

const toTableResult = (table: Awaited<ReturnType<SupabaseClient["listTables"]>>[number]) => ({
  schema: table.schema,
  name: table.name,
  kind: table.kind,
  row_estimate: table.rowEstimate,
  rls_enabled: table.rlsEnabled,
  comment: table.comment,
});

export const TRUNCATION_REASONS = ["row_limit", "size_limit"] as const;

// The rows that fit both limits, in order.
export function capRows<T>(
  rows: readonly T[],
  maxRows: number,
  maxBytes: number,
): { rows: T[]; truncated: boolean; reason: (typeof TRUNCATION_REASONS)[number] | null } {
  const kept: T[] = [];
  let bytes = 2; // the enclosing [ ]
  for (const entry of rows) {
    if (kept.length >= maxRows) return { rows: kept, truncated: true, reason: "row_limit" };
    const size = Buffer.byteLength(JSON.stringify(entry) ?? "null", "utf8") + (kept.length ? 1 : 0);
    if (bytes + size > maxBytes) return { rows: kept, truncated: true, reason: "size_limit" };
    bytes += size;
    kept.push(entry);
  }
  return { rows: kept, truncated: false, reason: null };
}

// ---- Actions ---------------------------------------------------------------------------------------

export const listProjects = defineSupabaseAction({
  id: "supabase.list_projects",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "List Supabase projects",
  description:
    "Lists the Supabase projects this connection may use, with each project's ref, name, region and status. Call it first to find the project_ref the other Supabase tools take.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: z.object({}).strict(),
  result: z.object({ projects: z.array(projectResultSchema) }),
  scopes: [SUPABASE_SCOPES.projectsRead],
  derive: () => ({}),
  facts: {},
  conditionArgs: {},
  example: {},
  wording: { phrase: "list Supabase projects", noun: "Supabase project list" },
  async execute(ctx) {
    const projects = await ctx.client.listProjects();
    return { projects: projects.map(toProjectResult) };
  },
});

const listTablesArgs = z
  .object({
    project_ref: projectRefSchema,
    schemas: z
      .array(identifierSchema)
      .min(1)
      .max(MAX_SCHEMAS)
      .optional()
      .describe('Schemas to list (default ["public"])'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_TABLE_LIMIT)
      .optional()
      .describe(`At most this many tables (default ${DEFAULT_TABLE_LIMIT})`),
  })
  .strict();

const schemasOf = (args: { schemas?: readonly string[] }) =>
  [...new Set((args.schemas ?? ["public"]).map((schema) => schema.toLowerCase()))].sort();

export const listTables = defineSupabaseAction({
  id: "supabase.list_tables",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "List Supabase tables",
  description:
    "Lists the tables, views and materialized views in a project's schemas (public unless you name others), with whether Row Level Security is on and an estimated row count. Reads the catalog only, no table data.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: listTablesArgs,
  result: z.object({ tables: z.array(tableResultSchema), truncated: z.boolean() }),
  scopes: [SUPABASE_SCOPES.databaseRead],
  derive: (args) => ({ project_ref: args.project_ref, schemas: schemasOf(args) }),
  facts: {
    ...PROJECT_FACT,
    schemas: { kind: "text", label: "Schemas it lists", format: "lower_case" },
  },
  conditionArgs: {},
  presets: [ONLY_PROJECTS_PRESET, NEVER_LIST_SCHEMAS_PRESET],
  example: { project_ref: SUPABASE_DEMO_PROD_REF },
  wording: {
    phrase: "list Supabase tables",
    noun: "Supabase table list",
    summary: (args) => `List the tables of project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    const limit = args.limit ?? DEFAULT_TABLE_LIMIT;
    // One more than asked, to tell whether there are more.
    const tables = await ctx.client.listTables(args.project_ref, schemasOf(args), limit + 1);
    return { tables: tables.slice(0, limit).map(toTableResult), truncated: tables.length > limit };
  },
});

const describeTableArgs = z
  .object({
    project_ref: projectRefSchema,
    schema: identifierSchema.optional().describe('The table\'s schema (default "public")'),
    table: identifierSchema.describe("The table, view or materialized view name"),
  })
  .strict();

export const describeTable = defineSupabaseAction({
  id: "supabase.describe_table",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "Describe a Supabase table",
  description:
    "Shows one table's columns (name, type, nullable, default, primary key, comment) and whether Row Level Security is on. Reads the catalog only, no table data.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: describeTableArgs,
  result: z.object({
    table: tableResultSchema,
    columns: z.array(
      z.object({
        name: z.string(),
        data_type: z.string(),
        nullable: z.boolean(),
        default_value: z.string().nullable(),
        is_primary_key: z.boolean(),
        comment: z.string().nullable(),
      }),
    ),
  }),
  scopes: [SUPABASE_SCOPES.databaseRead],
  derive: (args) => {
    const schema = (args.schema ?? "public").toLowerCase();
    return { project_ref: args.project_ref, schema, table: `${schema}.${args.table.toLowerCase()}` };
  },
  facts: {
    ...PROJECT_FACT,
    schema: { kind: "text", label: "Schema", format: "lower_case" },
    table: { kind: "text", label: "Table (schema.table)", format: "lower_case" },
  },
  conditionArgs: {},
  presets: [ONLY_PROJECTS_PRESET],
  example: { project_ref: SUPABASE_DEMO_PROD_REF, table: "customers" },
  wording: {
    phrase: "describe a Supabase table",
    noun: "Supabase table description",
    summary: (args) =>
      `Describe ${displayText(args.schema ?? "public")}.${displayText(args.table)} on project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    const described = await ctx.client.describeTable(args.project_ref, args.schema ?? "public", args.table);
    if (!described) throw new SupabaseApiError(404, "No such table in this project.");
    return {
      table: toTableResult(described.table),
      columns: described.columns.map((column) => ({
        name: column.name,
        data_type: column.dataType,
        nullable: column.nullable,
        default_value: column.defaultValue,
        is_primary_key: column.isPrimaryKey,
        comment: column.comment,
      })),
    };
  },
});

export const runQuery = defineSupabaseAction({
  id: "supabase.run_query",
  connectorId: CONNECTOR_ID,
  verb: "update",
  // Its own risk is the facts' risk_tier; DESTRUCTIVE says what the tool can do at most, for MCP
  // clients. Its defaults are the rows below, not this tier's single effect.
  riskTier: "DESTRUCTIVE",
  title: "Run SQL on Supabase",
  description:
    "Runs PostgreSQL on a Supabase project and returns the rows as JSON. Reading (SELECT) runs at once; inserts, updates, deletes, several statements at once and other statements may wait for a person's approval, and schema changes or deleting every row of a table may be refused. The gateway reads the SQL itself to decide, so say exactly what you mean: schema-qualify tables and add WHERE clauses. Large results are cut off (truncated: true); add a LIMIT or narrow the query.",
  annotations: { readOnlyHint: false, destructiveHint: true },
  args: queryArgsSchema,
  result: z.object({
    project_ref: z.string(),
    statement_types: z.array(z.enum(SQL_STATEMENT_TYPES)),
    rows: z.array(z.record(z.unknown())),
    row_count: z.number().int(),
    truncated: z.boolean(),
    truncated_reason: z.enum(TRUNCATION_REASONS).nullable(),
  }),
  scopes: [SUPABASE_SCOPES.databaseWrite, SUPABASE_SCOPES.projectsRead, SUPABASE_SCOPES.environmentRead],
  async lookup(ctx, args): Promise<UpstreamFacts> {
    const { isBranch } = await lookupProject(ctx.client, args.project_ref);
    return { projectRef: args.project_ref, isBranch, maxRows: ctx.client.limits.maxRows };
  },
  derive(args, ctx) {
    const upstream = parseUpstream(ctx, "supabase.run_query");
    return {
      ...sqlFacts(upstream, analysisOf(args.query)),
      row_limit: rowLimitFor(args.max_rows, upstream.maxRows),
    };
  },
  facts: QUERY_FACTS,
  conditionArgs: {},
  presets: QUERY_PRESETS,
  defaultCell: { effect: "ALLOW", conditions: RUN_QUERY_DEFAULT_CONDITIONS },
  example: { project_ref: SUPABASE_DEMO_PROD_REF, query: "select * from public.customers limit 2" },
  wording: RUN_QUERY_WORDING,
  async execute(ctx, args) {
    const analysis = analysisOf(args.query);
    const { maxRows, maxResultBytes } = ctx.client.limits;
    const rowLimit = rowLimitFor(args.max_rows, maxRows);
    // Only SELECTs: run read-only, so Postgres itself refuses a write hidden in a function.
    const readOnly = analysis.statementTypes.every((type) => type === "select");
    // A single SELECT gets the limit put around it (one extra row tells whether there were more), so
    // the database never sends the whole table; anything else is capped here.
    const sql = withRowLimit(args.query, rowLimit + 1) ?? args.query;
    const rows = await ctx.client.runQuery(args.project_ref, sql, { readOnly, parameters: args.parameters });
    const capped = capRows(rows, rowLimit, maxResultBytes);
    return {
      project_ref: args.project_ref,
      statement_types: analysis.statementTypes,
      rows: capped.rows,
      row_count: capped.rows.length,
      truncated: capped.truncated,
      truncated_reason: capped.reason,
    };
  },
});

// ---- More project tools ----------------------------------------------------------------------------

const projectArgs = z.object({ project_ref: projectRefSchema }).strict();

// The read-only tools below act on one project and are judged on which one.
const projectOnly = {
  derive: (args: { project_ref: string }) => ({ project_ref: args.project_ref }),
  facts: PROJECT_FACT,
  conditionArgs: {},
  presets: [ONLY_PROJECTS_PRESET],
  example: { project_ref: SUPABASE_DEMO_PROD_REF },
} as const;

const serviceHealthSchema = z.object({
  name: z.string(),
  healthy: z.boolean(),
  status: z.string(),
  error: z.string().nullable(),
});

export const getProject = defineSupabaseAction({
  id: "supabase.get_project",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "Get a Supabase project",
  description:
    "Shows one project's status (ACTIVE_HEALTHY, INACTIVE when paused, COMING_UP...), region and Postgres version, and whether each of its services (database, auth, REST, storage, realtime, pooler) is healthy. Use it when a project seems unreachable.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: projectArgs,
  result: z.object({ project: projectResultSchema, services: z.array(serviceHealthSchema).nullable() }),
  scopes: [SUPABASE_SCOPES.projectsRead],
  ...projectOnly,
  wording: {
    phrase: "get a Supabase project",
    noun: "Supabase project",
    summary: (args) => `Get project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    const project = await ctx.client.getProject(args.project_ref);
    let services: z.infer<typeof serviceHealthSchema>[] | null;
    try {
      services = await ctx.client.getServiceHealth(args.project_ref);
    } catch (error) {
      // A paused or starting project may not answer for its services; its status above still says
      // why. Anything else is rethrown: a 401 so the gateway refreshes the token, and a rate limit,
      // timeout or oversized answer so it reads as what it is, not as a project with no services.
      if (!(error instanceof SupabaseApiError) || error.kind !== "http" || error.status === 401) throw error;
      services = null;
    }
    return { project: toProjectResult(project), services };
  },
});

export const listMigrations = defineSupabaseAction({
  id: "supabase.list_migrations",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "List Supabase migrations",
  description:
    "Lists the migrations applied to a project, newest first, with each one's version (a UTC timestamp) and name. Check it before apply_migration to see where the schema stands.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: projectArgs,
  result: z.object({
    migrations: z.array(z.object({ version: z.string(), name: z.string().nullable() })),
    truncated: z.boolean(),
  }),
  scopes: [SUPABASE_SCOPES.databaseRead],
  ...projectOnly,
  wording: {
    phrase: "list Supabase migrations",
    noun: "Supabase migration list",
    summary: (args) => `List the migrations of project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    const migrations = (await ctx.client.listMigrations(args.project_ref))
      .map((migration) => ({ version: migration.version, name: migration.name }))
      .sort((a, b) => b.version.localeCompare(a.version));
    const capped = capRows(migrations, ctx.client.limits.maxRows, ctx.client.limits.maxResultBytes);
    return { migrations: capped.rows, truncated: capped.truncated };
  },
});

export const applyMigration = defineSupabaseAction({
  id: "supabase.apply_migration",
  connectorId: CONNECTOR_ID,
  verb: "update",
  // Like run_query: DESTRUCTIVE says what it can do at most (a migration may DROP a table); its
  // default is the Ask cell below, not this tier's Block.
  riskTier: "DESTRUCTIVE",
  title: "Apply a Supabase migration",
  description:
    "Applies a schema change (CREATE TABLE, ALTER TABLE, CREATE POLICY...) to a project as a named migration, so it is recorded in the project's migration history. Use it instead of run_query for schema changes. It waits for a person's approval by default, and the gateway reads the SQL itself, as for run_query. Apply it to a preview branch first where you can.",
  annotations: { readOnlyHint: false, destructiveHint: true },
  args: migrationArgsSchema,
  result: z.object({
    project_ref: z.string(),
    name: z.string(),
    statement_types: z.array(z.enum(SQL_STATEMENT_TYPES)),
    tables: z.array(z.string()),
  }),
  scopes: [SUPABASE_SCOPES.databaseWrite, SUPABASE_SCOPES.projectsRead, SUPABASE_SCOPES.environmentRead],
  async lookup(ctx, args): Promise<UpstreamFacts> {
    const { isBranch } = await lookupProject(ctx.client, args.project_ref);
    return { projectRef: args.project_ref, isBranch, maxRows: ctx.client.limits.maxRows };
  },
  derive(args, ctx) {
    return sqlFacts(parseUpstream(ctx, "supabase.apply_migration"), analysisOf(args.query));
  },
  facts: MIGRATION_FACTS,
  conditionArgs: {},
  presets: MIGRATION_PRESETS,
  defaultCell: { effect: "ASK", conditions: APPLY_MIGRATION_DEFAULT_CONDITIONS },
  example: {
    project_ref: SUPABASE_DEMO_BRANCH_REF,
    name: "add_invoice_notes",
    query: "alter table public.orders add column notes text",
  },
  wording: APPLY_MIGRATION_WORDING,
  async execute(ctx, args) {
    const analysis = analysisOf(args.query);
    await ctx.client.applyMigration(args.project_ref, { name: args.name, query: args.query });
    return {
      project_ref: args.project_ref,
      name: args.name,
      statement_types: analysis.statementTypes,
      tables: analysis.tables,
    };
  },
});

export const listExtensions = defineSupabaseAction({
  id: "supabase.list_extensions",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "List Supabase extensions",
  description:
    "Lists the Postgres extensions a project offers (pgvector, pg_net, pgcrypto...), with the installed version and schema of those that are installed. Reads the catalog only.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: z
    .object({
      project_ref: projectRefSchema,
      installed_only: z.boolean().optional().describe("Only the installed extensions (default false)"),
    })
    .strict(),
  result: z.object({
    extensions: z.array(
      z.object({
        name: z.string(),
        installed: z.boolean(),
        default_version: z.string().nullable(),
        installed_version: z.string().nullable(),
        schema: z.string().nullable(),
        comment: z.string().nullable(),
      }),
    ),
    truncated: z.boolean(),
  }),
  scopes: [SUPABASE_SCOPES.databaseRead],
  ...projectOnly,
  wording: {
    phrase: "list Supabase extensions",
    noun: "Supabase extension list",
    summary: (args) => `List the extensions of project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    const extensions = await ctx.client.listExtensions(args.project_ref, args.installed_only ?? false);
    const capped = capRows(
      extensions.map((extension) => ({
        name: extension.name,
        installed: extension.installedVersion !== null,
        default_version: extension.defaultVersion,
        installed_version: extension.installedVersion,
        schema: extension.schema,
        comment: extension.comment,
      })),
      ctx.client.limits.maxRows,
      ctx.client.limits.maxResultBytes,
    );
    return { extensions: capped.rows, truncated: capped.truncated };
  },
});

export const listStorageBuckets = defineSupabaseAction({
  id: "supabase.list_storage_buckets",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "List Supabase Storage buckets",
  description:
    "Lists a project's Storage buckets with whether each is public, its file size limit and allowed MIME types. Reads the buckets' settings only, never the files in them.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: projectArgs,
  result: z.object({
    buckets: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        public: z.boolean(),
        file_size_limit: z.number().nullable(),
        allowed_mime_types: z.array(z.string()).nullable(),
        created_at: z.string().nullable(),
        updated_at: z.string().nullable(),
      }),
    ),
    truncated: z.boolean(),
  }),
  scopes: [SUPABASE_SCOPES.databaseRead],
  ...projectOnly,
  wording: {
    phrase: "list Supabase Storage buckets",
    noun: "Supabase bucket list",
    summary: (args) => `List the Storage buckets of project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    // One more than returned, to tell whether there are more.
    const buckets = await ctx.client.listStorageBuckets(args.project_ref, DEFAULT_TABLE_LIMIT + 1);
    return {
      buckets: buckets.slice(0, DEFAULT_TABLE_LIMIT).map((bucket) => ({
        id: bucket.id,
        name: bucket.name,
        public: bucket.public,
        file_size_limit: bucket.fileSizeLimit,
        allowed_mime_types: bucket.allowedMimeTypes,
        created_at: bucket.createdAt,
        updated_at: bucket.updatedAt,
      })),
      truncated: buckets.length > DEFAULT_TABLE_LIMIT,
    };
  },
});

const typesArgs = z
  .object({
    project_ref: projectRefSchema,
    schemas: z
      .array(identifierSchema)
      .min(1)
      .max(MAX_SCHEMAS)
      .optional()
      .describe('Schemas to generate types for (default ["public"])'),
  })
  .strict();

// The text up to the last whole line that fits in maxBytes.
export function capText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength <= maxBytes) return { text, truncated: false };
  const head = bytes.subarray(0, maxBytes).toString("utf8");
  const end = head.lastIndexOf("\n");
  return { text: end >= 0 ? head.slice(0, end + 1) : "", truncated: true };
}

export const generateTypescriptTypes = defineSupabaseAction({
  id: "supabase.generate_typescript_types",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "Generate Supabase TypeScript types",
  description:
    "Generates TypeScript types for a project's schemas (public unless you name others), as supabase gen types does, for typing a supabase-js client. Reads the catalog only. Very large output is cut off at a line (truncated: true); name fewer schemas then.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: typesArgs,
  result: z.object({ types: z.string(), truncated: z.boolean() }),
  scopes: [SUPABASE_SCOPES.databaseRead],
  derive: (args) => ({ project_ref: args.project_ref, schemas: schemasOf(args) }),
  facts: {
    ...PROJECT_FACT,
    schemas: { kind: "text", label: "Schemas it reads", format: "lower_case" },
  },
  conditionArgs: {},
  presets: [ONLY_PROJECTS_PRESET, NEVER_LIST_SCHEMAS_PRESET],
  example: { project_ref: SUPABASE_DEMO_PROD_REF },
  wording: {
    phrase: "generate Supabase TypeScript types",
    noun: "Supabase TypeScript types",
    summary: (args) => `Generate TypeScript types for project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    const types = await ctx.client.generateTypescriptTypes(args.project_ref, schemasOf(args));
    // The whole answer is already bounded by SUPABASE_MAX_RESPONSE_BYTES; the agent gets at most
    // SUPABASE_MAX_RESULT_BYTES of it.
    const capped = capText(types, ctx.client.limits.maxResultBytes);
    return { types: capped.text, truncated: capped.truncated };
  },
});

export const getAdvisors = defineSupabaseAction({
  id: "supabase.get_advisors",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "Get Supabase advisors",
  description:
    "Runs Supabase's security or performance advisor on a project and lists what it found: tables without Row Level Security, unindexed foreign keys, functions with a mutable search_path and the like, each with its level (ERROR, WARN, INFO) and how to fix it. Check the security advisor after a schema change.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: z
    .object({
      project_ref: projectRefSchema,
      type: z.enum(SUPABASE_ADVISOR_TYPES).describe("Which advisor: security or performance"),
    })
    .strict(),
  result: z.object({
    lints: z.array(
      z.object({
        name: z.string(),
        title: z.string(),
        level: z.string(),
        categories: z.array(z.string()),
        description: z.string(),
        detail: z.string(),
        remediation: z.string().nullable(),
        metadata: z
          .object({
            schema: z.string().nullable(),
            name: z.string().nullable(),
            entity: z.string().nullable(),
            type: z.string().nullable(),
          })
          .nullable(),
      }),
    ),
    truncated: z.boolean(),
  }),
  scopes: [SUPABASE_SCOPES.databaseRead],
  derive: (args) => ({ project_ref: args.project_ref, advisor_type: args.type }),
  facts: {
    ...PROJECT_FACT,
    advisor_type: { kind: "text", label: "Advisor (security or performance)", format: "lower_case" },
  },
  conditionArgs: {},
  presets: [ONLY_PROJECTS_PRESET],
  example: { project_ref: SUPABASE_DEMO_PROD_REF, type: "security" },
  wording: {
    phrase: "get Supabase advisors",
    noun: "Supabase advisor report",
    summary: (args) => `Get the ${displayText(args.type)} advisor for project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    const lints = await ctx.client.getAdvisors(args.project_ref, args.type);
    const capped = capRows(lints, ctx.client.limits.maxRows, ctx.client.limits.maxResultBytes);
    return { lints: capped.rows, truncated: capped.truncated };
  },
});

export const listEdgeFunctions = defineSupabaseAction({
  id: "supabase.list_edge_functions",
  connectorId: CONNECTOR_ID,
  verb: "read",
  riskTier: "READ",
  title: "List Supabase Edge Functions",
  description:
    "Lists a project's Edge Functions with each one's slug, status, version, whether it requires a JWT, and when it was created and last deployed. Lists them only: no source code and no secrets.",
  annotations: { readOnlyHint: true, destructiveHint: false },
  args: projectArgs,
  result: z.object({
    functions: z.array(
      z.object({
        slug: z.string(),
        name: z.string(),
        status: z.string(),
        version: z.number(),
        verify_jwt: z.boolean().nullable(),
        created_at: z.string().nullable(),
        updated_at: z.string().nullable(),
      }),
    ),
    truncated: z.boolean(),
  }),
  scopes: [SUPABASE_SCOPES.edgeFunctionsRead],
  ...projectOnly,
  wording: {
    phrase: "list Supabase Edge Functions",
    noun: "Supabase Edge Function list",
    summary: (args) => `List the Edge Functions of project ${displayText(args.project_ref)}`,
  },
  async execute(ctx, args) {
    const functions = await ctx.client.listEdgeFunctions(args.project_ref);
    const capped = capRows(
      functions.map((fn) => ({
        slug: fn.slug,
        name: fn.name,
        status: fn.status,
        version: fn.version,
        verify_jwt: fn.verifyJwt,
        created_at: fn.createdAt,
        updated_at: fn.updatedAt,
      })),
      ctx.client.limits.maxRows,
      ctx.client.limits.maxResultBytes,
    );
    return { functions: capped.rows, truncated: capped.truncated };
  },
});
