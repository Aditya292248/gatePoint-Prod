// The Supabase Management API, through the OAuth access token of one connection (an OAuth app
// authorized on one organization). Endpoints, from the API's OpenAPI document (api.supabase.com/api/v1-json,
// read December 2026):
// - GET  /v1/projects                                   projects:read
// - GET  /v1/projects/{ref}                             projects:read
// - GET  /v1/projects/{ref}/health                      projects:read
// - GET  /v1/projects/{ref}/branches                    environment:read
// - POST /v1/projects/{ref}/database/query/read-only    database:read; runs as supabase_read_only_user,
//                                                        and every name must be schema qualified
// - POST /v1/projects/{ref}/database/query              database:write; { query, parameters, read_only }
// - GET  /v1/projects/{ref}/database/migrations         database:read
// - POST /v1/projects/{ref}/database/migrations         database:write; { query, name }
// - GET  /v1/projects/{ref}/types/typescript            database:read
// - GET  /v1/projects/{ref}/advisors/{security|performance}  database:read
// - GET  /v1/projects/{ref}/functions                   edge_functions:read
//
// The schema browsers (list_tables, describe_table, list_extensions, list_storage_buckets) use the
// read-only endpoint with catalog queries the gateway wrote. run_query sends the agent's SQL to
// /database/query, with read_only true when it holds only SELECT statements, so the database itself
// refuses a write hidden in a function. No call here reads a project's API keys or secrets.
//
// Nothing here is hard-coded that a deployment may need to change: the API's address and the limits
// come in as settings (the gateway's SUPABASE_* variables); these defaults apply only without them.
import { Buffer } from "node:buffer";

import { z } from "zod";

export const DEFAULT_SUPABASE_API_URL = "https://api.supabase.com";

// The OAuth scopes the actions need (Supabase calls them scopes; an OAuth app is given them in the
// organization's settings, and the token response lists what was granted).
export const SUPABASE_SCOPES = Object.freeze({
  projectsRead: "projects:read",
  databaseRead: "database:read",
  databaseWrite: "database:write",
  environmentRead: "environment:read",
  // Only list_edge_functions needs it; a grant without it simply has no such tool.
  edgeFunctionsRead: "edge_functions:read",
});

export interface SupabaseLimits {
  // The most rows run_query returns.
  maxRows: number;
  // The most bytes of rows (as JSON) run_query returns.
  maxResultBytes: number;
}

export interface SupabaseClientSettings extends SupabaseLimits {
  apiUrl: string;
  // The most bytes read from one API answer; a larger one is refused rather than read.
  maxResponseBytes: number;
  // How long one API request may take.
  timeoutMs: number;
}

export const DEFAULT_SUPABASE_SETTINGS: Readonly<SupabaseClientSettings> = Object.freeze({
  apiUrl: DEFAULT_SUPABASE_API_URL,
  maxRows: 1_000,
  maxResultBytes: 1_048_576,
  maxResponseBytes: 16_777_216,
  timeoutMs: 30_000,
});

// Settings as the gateway passes them (strings or numbers by name); anything missing or out of
// range keeps its default.
export function supabaseSettings(raw: Readonly<Record<string, string | number>> = {}): SupabaseClientSettings {
  const positive = (name: keyof SupabaseClientSettings, fallback: number): number => {
    const value = Number(raw[name]);
    return Number.isInteger(value) && value > 0 ? value : fallback;
  };
  const apiUrl = typeof raw.apiUrl === "string" && raw.apiUrl.trim() ? raw.apiUrl.trim() : DEFAULT_SUPABASE_API_URL;
  return {
    apiUrl: apiUrl.replace(/\/+$/, ""),
    maxRows: positive("maxRows", DEFAULT_SUPABASE_SETTINGS.maxRows),
    maxResultBytes: positive("maxResultBytes", DEFAULT_SUPABASE_SETTINGS.maxResultBytes),
    maxResponseBytes: positive("maxResponseBytes", DEFAULT_SUPABASE_SETTINGS.maxResponseBytes),
    timeoutMs: positive("timeoutMs", DEFAULT_SUPABASE_SETTINGS.timeoutMs),
  };
}

// A project ref (also a branch's): 20 lower-case letters in every project Supabase creates. Checked
// before it goes into a URL path.
export const SUPABASE_PROJECT_REF_PATTERN = /^[a-z0-9]{20}$/;

export interface SupabaseProject {
  ref: string;
  name: string;
  organizationSlug: string;
  region: string;
  status: string;
  createdAt: string;
  postgresVersion: string | null;
}

export interface SupabaseBranch {
  name: string;
  projectRef: string;
  parentProjectRef: string;
  isDefault: boolean;
  persistent: boolean;
  gitBranch: string | null;
}

export const SUPABASE_TABLE_KINDS = [
  "table",
  "partitioned_table",
  "view",
  "materialized_view",
  "foreign_table",
] as const;
export type SupabaseTableKind = (typeof SUPABASE_TABLE_KINDS)[number];

export interface SupabaseTable {
  schema: string;
  name: string;
  kind: SupabaseTableKind;
  // Postgres's planner estimate (pg_class.reltuples); null when the table was never analyzed.
  rowEstimate: number | null;
  rlsEnabled: boolean;
  comment: string | null;
}

export interface SupabaseColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  comment: string | null;
}

export interface SupabaseServiceHealth {
  name: string;
  healthy: boolean;
  status: string;
  error: string | null;
}

export interface SupabaseMigration {
  // Supabase's version, a UTC timestamp such as 20261216093000.
  version: string;
  name: string | null;
}

export interface SupabaseExtension {
  name: string;
  defaultVersion: string | null;
  // null when the extension is available but not installed.
  installedVersion: string | null;
  schema: string | null;
  comment: string | null;
}

export interface SupabaseBucket {
  id: string;
  name: string;
  public: boolean;
  fileSizeLimit: number | null;
  allowedMimeTypes: string[] | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export const SUPABASE_ADVISOR_TYPES = ["security", "performance"] as const;
export type SupabaseAdvisorType = (typeof SUPABASE_ADVISOR_TYPES)[number];

export interface SupabaseAdvisorLint {
  // Supabase's lint name, such as rls_disabled_in_public.
  name: string;
  title: string;
  level: string;
  categories: string[];
  description: string;
  detail: string;
  remediation: string | null;
  // What the finding is about: a schema, a table or function name, an entity.
  metadata: { schema: string | null; name: string | null; entity: string | null; type: string | null } | null;
}

export interface SupabaseEdgeFunction {
  slug: string;
  name: string;
  status: string;
  version: number;
  verifyJwt: boolean | null;
  createdAt: string | null;
  updatedAt: string | null;
}

// The services get_project asks Supabase about.
export const SUPABASE_HEALTH_SERVICES = ["auth", "db", "pooler", "realtime", "rest", "storage"] as const;

export type SqlParameter = string | number | boolean | null;

export interface SupabaseClient {
  readonly limits: SupabaseLimits;
  // The projects the connection was granted.
  listProjects(): Promise<SupabaseProject[]>;
  getProject(projectRef: string): Promise<SupabaseProject>;
  // The state of the project's services (auth, db, rest...).
  getServiceHealth(projectRef: string): Promise<SupabaseServiceHealth[]>;
  // A project's branches; [] when branching is not enabled on it.
  listBranches(projectRef: string): Promise<SupabaseBranch[]>;
  listTables(projectRef: string, schemas: readonly string[], limit: number): Promise<SupabaseTable[]>;
  // The table and its columns; null when there is no such table.
  describeTable(
    projectRef: string,
    schema: string,
    table: string,
  ): Promise<{ table: SupabaseTable; columns: SupabaseColumn[] } | null>;
  // Runs SQL and returns the rows of its last statement.
  runQuery(
    projectRef: string,
    query: string,
    options: { readOnly: boolean; parameters?: readonly SqlParameter[] },
  ): Promise<Record<string, unknown>[]>;
  // The migrations Supabase has recorded as applied, as it lists them.
  listMigrations(projectRef: string): Promise<SupabaseMigration[]>;
  // Runs the SQL as a migration and records it in the project's migration history.
  applyMigration(projectRef: string, migration: { name: string; query: string }): Promise<void>;
  listExtensions(projectRef: string, installedOnly: boolean): Promise<SupabaseExtension[]>;
  listStorageBuckets(projectRef: string, limit: number): Promise<SupabaseBucket[]>;
  // TypeScript types for the named schemas, as Supabase generates them.
  generateTypescriptTypes(projectRef: string, schemas: readonly string[]): Promise<string>;
  getAdvisors(projectRef: string, type: SupabaseAdvisorType): Promise<SupabaseAdvisorLint[]>;
  listEdgeFunctions(projectRef: string): Promise<SupabaseEdgeFunction[]>;
}

export type SupabaseErrorKind = "http" | "timeout" | "rate_limited" | "network" | "too_large";

export class SupabaseApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: SupabaseErrorKind = "http",
  ) {
    super(message);
    this.name = "SupabaseApiError";
  }
}

// ---- Catalog queries for the schema browsers ---------------------------------------------------
// Schema qualified (the read-only endpoint requires it) and parameterized: the schema and table
// names an agent gives are bound as parameters, never written into the SQL.

const RELKINDS: Readonly<Record<string, SupabaseTableKind>> = {
  r: "table",
  p: "partitioned_table",
  v: "view",
  m: "materialized_view",
  f: "foreign_table",
};

const TABLE_COLUMNS = `n.nspname as schema, c.relname as name, c.relkind::text as kind,
  case when c.reltuples < 0 then null else c.reltuples::bigint end as row_estimate,
  c.relrowsecurity as rls_enabled, pg_catalog.obj_description(c.oid, 'pg_class') as comment
from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p', 'v', 'm', 'f')`;

export function listTablesSql(schemaCount: number): string {
  const placeholders = Array.from({ length: schemaCount }, (_, index) => `$${index + 1}`).join(", ");
  return `select ${TABLE_COLUMNS} and n.nspname in (${placeholders})
order by n.nspname, c.relname limit $${schemaCount + 1}`;
}

export const DESCRIBE_TABLE_SQL = `select ${TABLE_COLUMNS} and n.nspname = $1 and c.relname = $2`;

export const DESCRIBE_COLUMNS_SQL = `select a.attname as name,
  pg_catalog.format_type(a.atttypid, a.atttypmod) as data_type,
  not a.attnotnull as nullable,
  pg_catalog.pg_get_expr(d.adbin, d.adrelid) as default_value,
  exists (select 1 from pg_catalog.pg_index i where i.indrelid = c.oid and i.indisprimary and a.attnum = any(i.indkey)) as is_primary_key,
  pg_catalog.col_description(c.oid, a.attnum) as comment
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
left join pg_catalog.pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
where n.nspname = $1 and c.relname = $2
order by a.attnum`;

// Installed extensions first come from pg_extension; every available one from pg_available_extensions.
export const LIST_EXTENSIONS_SQL = `select e.name, e.default_version, x.extversion as installed_version,
  n.nspname as schema, e.comment
from pg_catalog.pg_available_extensions e
left join pg_catalog.pg_extension x on x.extname = e.name
left join pg_catalog.pg_namespace n on n.oid = x.extnamespace
where ($1::boolean = false or x.extname is not null)
order by e.name`;

// Supabase Storage keeps its buckets in storage.buckets: their settings, never the files.
export const LIST_BUCKETS_SQL = `select b.id, b.name, b.public, b.file_size_limit, b.allowed_mime_types,
  b.created_at::text as created_at, b.updated_at::text as updated_at
from storage.buckets b
order by b.name limit $1`;

const numberish = z.union([
  z.number(),
  z
    .string()
    .regex(/^-?\d+$/)
    .transform(Number),
]);

const tableRowSchema = z.object({
  schema: z.string(),
  name: z.string(),
  kind: z.string(),
  row_estimate: numberish.nullable(),
  rls_enabled: z.boolean(),
  comment: z.string().nullable(),
});

const columnRowSchema = z.object({
  name: z.string(),
  data_type: z.string(),
  nullable: z.boolean(),
  default_value: z.string().nullable(),
  is_primary_key: z.boolean(),
  comment: z.string().nullable(),
});

const extensionRowSchema = z.object({
  name: z.string(),
  default_version: z.string().nullable(),
  installed_version: z.string().nullable(),
  schema: z.string().nullable(),
  comment: z.string().nullable(),
});

const bucketRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  public: z.boolean().nullable(),
  file_size_limit: numberish.nullable(),
  allowed_mime_types: z.array(z.string()).nullable(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
});

function toTable(row: z.infer<typeof tableRowSchema>): SupabaseTable {
  return {
    schema: row.schema,
    name: row.name,
    kind: RELKINDS[row.kind] ?? "table",
    rowEstimate: row.row_estimate,
    rlsEnabled: row.rls_enabled,
    comment: row.comment,
  };
}

function toColumn(row: z.infer<typeof columnRowSchema>): SupabaseColumn {
  return {
    name: row.name,
    dataType: row.data_type,
    nullable: row.nullable,
    defaultValue: row.default_value,
    isPrimaryKey: row.is_primary_key,
    comment: row.comment,
  };
}

// ---- API answers ---------------------------------------------------------------------------------

const projectSchema = z.object({
  ref: z.string().regex(SUPABASE_PROJECT_REF_PATTERN),
  name: z.string(),
  organization_slug: z.string().nullish(),
  region: z.string().nullish(),
  status: z.string().nullish(),
  created_at: z.string().nullish(),
  database: z.object({ version: z.string().nullish() }).partial().nullish(),
});

const branchSchema = z.object({
  name: z.string(),
  project_ref: z.string(),
  parent_project_ref: z.string(),
  is_default: z.boolean(),
  persistent: z.boolean().optional(),
  git_branch: z.string().nullish(),
});

const rowsSchema = z.array(z.record(z.unknown()));

const healthSchema = z.object({
  name: z.string(),
  healthy: z.boolean(),
  status: z.string(),
  error: z.string().nullish(),
});

const migrationSchema = z.object({ version: z.string(), name: z.string().nullish() });

const lintSchema = z.object({
  name: z.string(),
  title: z.string(),
  level: z.string(),
  categories: z.array(z.string()).nullish(),
  description: z.string().nullish(),
  detail: z.string().nullish(),
  remediation: z.string().nullish(),
  metadata: z
    .object({
      schema: z.string().nullish(),
      name: z.string().nullish(),
      entity: z.string().nullish(),
      type: z.string().nullish(),
    })
    .nullish(),
});

const edgeFunctionSchema = z.object({
  slug: z.string(),
  name: z.string(),
  status: z.string(),
  version: z.number(),
  verify_jwt: z.boolean().nullish(),
  created_at: z.number().nullish(),
  updated_at: z.number().nullish(),
});

// Supabase gives an Edge Function's times as epoch numbers; milliseconds in practice, seconds read as such.
function epochToIso(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const date = new Date(value < 1e11 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toProject(project: z.infer<typeof projectSchema>): SupabaseProject {
  return {
    ref: project.ref,
    name: project.name,
    organizationSlug: project.organization_slug ?? "",
    region: project.region ?? "",
    status: project.status ?? "",
    createdAt: project.created_at ?? "",
    postgresVersion: project.database?.version ?? null,
  };
}

function errorMessage(body: unknown, status: number): string {
  const message =
    typeof body === "object" && body !== null && typeof (body as { message?: unknown }).message === "string"
      ? (body as { message: string }).message
      : `Supabase answered HTTP ${status}.`;
  // Supabase's own error text (a Postgres error for SQL), one line, bounded.
  return message.replace(/\s+/g, " ").slice(0, 500);
}

// The body of an answer, refusing to read past `maxBytes`.
async function readBounded(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new SupabaseApiError(response.status, "Supabase's answer is larger than this gateway accepts.", "too_large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new SupabaseApiError(
        response.status,
        "Supabase's answer is larger than this gateway accepts.",
        "too_large",
      );
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export interface SupabaseClientOptions {
  getAccessToken(): Promise<string>;
  settings?: Readonly<Record<string, string | number>>;
  fetch?: typeof fetch;
}

export function createSupabaseClient(options: SupabaseClientOptions): SupabaseClient {
  const settings = supabaseSettings(options.settings);
  const doFetch = options.fetch ?? fetch;

  async function request(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const token = await options.getAccessToken();
    let response: Response;
    let text: string;
    try {
      response = await doFetch(`${settings.apiUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(settings.timeoutMs),
      });
      // The timeout covers reading the body too: a slow body aborts here as well.
      text = await readBounded(response, settings.maxResponseBytes);
    } catch (error) {
      if (error instanceof SupabaseApiError) throw error;
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new SupabaseApiError(
        0,
        timedOut ? "Supabase did not answer in time." : "Could not reach Supabase.",
        timedOut ? "timeout" : "network",
      );
    }
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      throw new SupabaseApiError(
        response.status,
        errorMessage(parsed, response.status),
        response.status === 429 ? "rate_limited" : "http",
      );
    }
    return parsed;
  }

  const projectPath = (ref: string) => {
    if (!SUPABASE_PROJECT_REF_PATTERN.test(ref)) throw new SupabaseApiError(400, "Invalid project ref.");
    return `/v1/projects/${ref}`;
  };

  async function readOnlyRows(ref: string, query: string, parameters: readonly SqlParameter[]) {
    const rows = rowsSchema.safeParse(
      await request("POST", `${projectPath(ref)}/database/query/read-only`, {
        query,
        parameters,
      }),
    );
    if (!rows.success) throw new SupabaseApiError(502, "Supabase's answer to a catalog query is malformed.");
    return rows.data;
  }

  return {
    limits: { maxRows: settings.maxRows, maxResultBytes: settings.maxResultBytes },

    async listProjects() {
      const parsed = z.array(projectSchema).safeParse(await request("GET", "/v1/projects"));
      if (!parsed.success) throw new SupabaseApiError(502, "Supabase's project list is malformed.");
      return parsed.data.map(toProject);
    },

    async getProject(ref) {
      const parsed = projectSchema.safeParse(await request("GET", projectPath(ref)));
      if (!parsed.success) throw new SupabaseApiError(502, "Supabase's project answer is malformed.");
      return toProject(parsed.data);
    },

    async getServiceHealth(ref) {
      const services = SUPABASE_HEALTH_SERVICES.join(",");
      const parsed = z
        .array(healthSchema)
        .safeParse(await request("GET", `${projectPath(ref)}/health?services=${services}`));
      if (!parsed.success) throw new SupabaseApiError(502, "Supabase's health answer is malformed.");
      return parsed.data.map((service) => ({
        name: service.name,
        healthy: service.healthy,
        status: service.status,
        error: service.error ?? null,
      }));
    },

    async listBranches(ref) {
      let body: unknown;
      try {
        body = await request("GET", `${projectPath(ref)}/branches`);
      } catch (error) {
        // Supabase answers 404 for a project without branching.
        if (error instanceof SupabaseApiError && error.status === 404) return [];
        throw error;
      }
      const parsed = z.array(branchSchema).safeParse(body ?? []);
      if (!parsed.success) throw new SupabaseApiError(502, "Supabase's branch list is malformed.");
      return parsed.data.map((branch) => ({
        name: branch.name,
        projectRef: branch.project_ref,
        parentProjectRef: branch.parent_project_ref,
        isDefault: branch.is_default,
        persistent: branch.persistent ?? false,
        gitBranch: branch.git_branch ?? null,
      }));
    },

    async listTables(ref, schemas, limit) {
      const rows = await readOnlyRows(ref, listTablesSql(schemas.length), [...schemas, limit]);
      return rows.map((row) => toTable(tableRowSchema.parse(row)));
    },

    async describeTable(ref, schema, table) {
      const [tableRow] = await readOnlyRows(ref, DESCRIBE_TABLE_SQL, [schema, table]);
      if (!tableRow) return null;
      const columns = await readOnlyRows(ref, DESCRIBE_COLUMNS_SQL, [schema, table]);
      return {
        table: toTable(tableRowSchema.parse(tableRow)),
        columns: columns.map((row) => toColumn(columnRowSchema.parse(row))),
      };
    },

    async runQuery(ref, query, { readOnly, parameters }) {
      const body = await request("POST", `${projectPath(ref)}/database/query`, {
        query,
        read_only: readOnly,
        ...(parameters?.length ? { parameters } : {}),
      });
      if (body === undefined) return [];
      const rows = rowsSchema.safeParse(body);
      if (!rows.success) throw new SupabaseApiError(502, "Supabase's query answer is not a list of rows.");
      return rows.data;
    },

    async listMigrations(ref) {
      const parsed = z
        .array(migrationSchema)
        .safeParse((await request("GET", `${projectPath(ref)}/database/migrations`)) ?? []);
      if (!parsed.success) throw new SupabaseApiError(502, "Supabase's migration list is malformed.");
      return parsed.data.map((migration) => ({ version: migration.version, name: migration.name ?? null }));
    },

    async applyMigration(ref, { name, query }) {
      await request("POST", `${projectPath(ref)}/database/migrations`, { query, name });
    },

    async listExtensions(ref, installedOnly) {
      const rows = await readOnlyRows(ref, LIST_EXTENSIONS_SQL, [installedOnly]);
      return rows.map((row) => {
        const extension = extensionRowSchema.parse(row);
        return {
          name: extension.name,
          defaultVersion: extension.default_version,
          installedVersion: extension.installed_version,
          schema: extension.schema,
          comment: extension.comment,
        };
      });
    },

    async listStorageBuckets(ref, limit) {
      const rows = await readOnlyRows(ref, LIST_BUCKETS_SQL, [limit]);
      return rows.map((row) => {
        const bucket = bucketRowSchema.parse(row);
        return {
          id: bucket.id,
          name: bucket.name,
          public: bucket.public ?? false,
          fileSizeLimit: bucket.file_size_limit,
          allowedMimeTypes: bucket.allowed_mime_types,
          createdAt: bucket.created_at,
          updatedAt: bucket.updated_at,
        };
      });
    },

    async generateTypescriptTypes(ref, schemas) {
      const included = encodeURIComponent(schemas.join(","));
      const parsed = z
        .object({ types: z.string() })
        .safeParse(await request("GET", `${projectPath(ref)}/types/typescript?included_schemas=${included}`));
      if (!parsed.success) throw new SupabaseApiError(502, "Supabase's TypeScript types answer is malformed.");
      return parsed.data.types;
    },

    async getAdvisors(ref, type) {
      const parsed = z
        .object({ lints: z.array(lintSchema) })
        .safeParse(await request("GET", `${projectPath(ref)}/advisors/${type}`));
      if (!parsed.success) throw new SupabaseApiError(502, "Supabase's advisor answer is malformed.");
      return parsed.data.lints.map((lint) => ({
        name: lint.name,
        title: lint.title,
        level: lint.level,
        categories: lint.categories ?? [],
        description: lint.description ?? "",
        detail: lint.detail ?? "",
        remediation: lint.remediation ?? null,
        metadata: lint.metadata
          ? {
              schema: lint.metadata.schema ?? null,
              name: lint.metadata.name ?? null,
              entity: lint.metadata.entity ?? null,
              type: lint.metadata.type ?? null,
            }
          : null,
      }));
    },

    async listEdgeFunctions(ref) {
      const parsed = z
        .array(edgeFunctionSchema)
        .safeParse((await request("GET", `${projectPath(ref)}/functions`)) ?? []);
      if (!parsed.success) throw new SupabaseApiError(502, "Supabase's Edge Function list is malformed.");
      return parsed.data.map((fn) => ({
        slug: fn.slug,
        name: fn.name,
        status: fn.status,
        version: fn.version,
        verifyJwt: fn.verify_jwt ?? null,
        createdAt: epochToIso(fn.created_at),
        updatedAt: epochToIso(fn.updated_at),
      }));
    },
  };
}
