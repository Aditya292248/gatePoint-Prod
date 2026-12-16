export { supabaseConnector } from "./manifest.js";
export {
  APPLY_MIGRATION_DEFAULT_CONDITIONS as SUPABASE_APPLY_MIGRATION_DEFAULT_CONDITIONS,
  applyMigration as supabaseApplyMigration,
  capRows as capSupabaseRows,
  describeTable as supabaseDescribeTable,
  generateTypescriptTypes as supabaseGenerateTypescriptTypes,
  getAdvisors as supabaseGetAdvisors,
  getProject as supabaseGetProject,
  listEdgeFunctions as supabaseListEdgeFunctions,
  listExtensions as supabaseListExtensions,
  listMigrations as supabaseListMigrations,
  listProjects as supabaseListProjects,
  listStorageBuckets as supabaseListStorageBuckets,
  listTables as supabaseListTables,
  MAX_PROJECTS_SCANNED_FOR_BRANCH,
  migrationArgsSchema as supabaseMigrationArgsSchema,
  projectRefSchema as supabaseProjectRefSchema,
  queryArgsSchema as supabaseQueryArgsSchema,
  RUN_QUERY_DEFAULT_CONDITIONS as SUPABASE_RUN_QUERY_DEFAULT_CONDITIONS,
  runQuery as supabaseRunQuery,
  SUPABASE_SENSITIVE_SCHEMAS,
} from "./actions.js";
export * from "./client.js";
export { FakeSupabaseClient, type FakeSupabaseMigration, type FakeSupabaseQuery } from "./fake.js";
export {
  demoSupabase,
  SUPABASE_DEMO_BRANCH_REF,
  SUPABASE_DEMO_ORGANIZATION,
  SUPABASE_DEMO_PROD_REF,
  type SeedSupabaseTable,
  type SupabaseSeed,
} from "./seed.js";
export {
  analyzeSql,
  DEFAULT_SQL_SCHEMA,
  SIDE_EFFECT_FUNCTIONS,
  SQL_STATEMENT_TYPES,
  withRowLimit,
  type SqlAnalysis,
  type SqlAnalysisResult,
  type SqlRiskTier,
  type SqlStatementType,
} from "./sql.js";
