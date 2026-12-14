// The Supabase actions. The schema browsers (list_projects, list_tables, describe_table) are reads.
// run_query sends the agent's SQL to the project, and what it may do is decided by the facts the
// gateway reads from the SQL's PostgreSQL parse tree (sql.ts) and from Supabase (is the project a
// preview branch?), never by anything the agent says about its query. SQL that does not parse is
// refused with the parser's reason before anything is sent or recorded as a decision.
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
  SUPABASE_PROJECT_REF_PATTERN,
  SUPABASE_SCOPES,
  SUPABASE_TABLE_KINDS,
  SupabaseApiError,
  type SupabaseClient,
} from "./client.js";
import { SUPABASE_DEMO_PROD_REF } from "./seed.js";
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

export const queryArgsSchema = z
  .object({
    project_ref: projectRefSchema,
    query: z
      .string()
      .min(1)
      .max(MAX_QUERY_LENGTH)
      .superRefine((query, ctx) => {
        // Fail closed: SQL the PostgreSQL parser refuses has no facts, so it is never sent.
        const parsed = analyzeSql(query);
        if (!parsed.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: parsed.reason });
      })
      .describe(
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

// What run_query's lookup read: which granted project the ref is, and the gateway's row limit.
const queryUpstreamSchema = z.object({
  projectRef: z.string().regex(SUPABASE_PROJECT_REF_PATTERN),
  isBranch: z.boolean(),
  maxRows: z.number().int().positive(),
});
type QueryUpstream = z.infer<typeof queryUpstreamSchema>;

function parseUpstream(ctx: DeriveContext): QueryUpstream {
  const parsed = queryUpstreamSchema.safeParse(ctx.upstream);
  if (!parsed.success) {
    throw new Error("supabase.run_query: derive needs the project looked up first (use deriveFacts or runAction)");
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

const RUN_QUERY_WORDING: ActionWording = {
  phrase: "run SQL on Supabase",
  noun: "Supabase query",
  // The reviewer reads the SQL itself (shown in full in the call's details); the sentence quotes its start.
  summary: (args) => `Run SQL on project ${displayText(args.project_ref)}: ${quotedText(args.query, 200)}`,
  preview: (derived) => {
    const types = list(derived.statement_types).join(", ") || "SQL";
    const tables = list(derived.tables);
    const on = derived.project_ref ? ` on ${displayText(derived.project_ref)}` : "";
    return `Run ${types}${on}${tables.length ? ` touching ${displayText(tables.join(", "), 120)}` : ""}`;
  },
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
export function capRows(
  rows: readonly Record<string, unknown>[],
  maxRows: number,
  maxBytes: number,
): { rows: Record<string, unknown>[]; truncated: boolean; reason: (typeof TRUNCATION_REASONS)[number] | null } {
  const kept: Record<string, unknown>[] = [];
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
    return {
      projects: projects.map((project) => ({
        ref: project.ref,
        name: project.name,
        organization_slug: project.organizationSlug,
        region: project.region,
        status: project.status,
        created_at: project.createdAt,
        postgres_version: project.postgresVersion,
      })),
    };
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

const schemasOf = (args: z.output<typeof listTablesArgs>) =>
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
  presets: [
    ONLY_PROJECTS_PRESET,
    {
      id: "never_schemas",
      label: "Never these schemas",
      description: "Refuses listing any of these schemas.",
      field: "derived.schemas",
      operator: "contains_any",
      effect: "BLOCK",
      entryLabel: "Schemas",
      sentences: {
        BLOCK: "Can't list the {values} schemas",
        ASK: "Will ask you before listing the {values} schemas",
        ALLOW: "Won't ask before listing the {values} schemas",
      },
    },
  ],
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
    const upstream = parseUpstream(ctx);
    const analysis = analysisOf(args.query);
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
