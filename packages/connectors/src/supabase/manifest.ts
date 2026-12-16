import { type ConnectorManifest } from "../types.js";
import {
  applyMigration,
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
  runQuery,
} from "./actions.js";
import { createSupabaseClient, SupabaseApiError, type SupabaseClient } from "./client.js";
import { FakeSupabaseClient } from "./fake.js";
import { demoSupabase } from "./seed.js";

// Errors of the Supabase client: a 401 refreshes the token once; a too-large answer is an upstream
// error like any other refusal.
function supabaseErrorKind(error: unknown) {
  if (!(error instanceof SupabaseApiError)) return undefined;
  if (error.status === 401) return "unauthorized" as const;
  return error.kind === "timeout" || error.kind === "rate_limited" || error.kind === "network" ? error.kind : "http";
}

export const supabaseConnector: ConnectorManifest<SupabaseClient> = {
  id: "supabase",
  name: "Supabase",
  actions: [
    listProjects,
    getProject,
    listTables,
    describeTable,
    listExtensions,
    listMigrations,
    listStorageBuckets,
    listEdgeFunctions,
    generateTypescriptTypes,
    getAdvisors,
    runQuery,
    applyMigration,
  ],
  description:
    "Agents can read your Supabase projects' schema, migrations and advisors, run SQL and apply migrations. The gateway reads the SQL itself: reads run, writes and migrations ask first, and schema changes outside a migration or deleting every row are blocked, until you change the rules.",
  verbLabels: { read: "Read projects and schema", update: "Run SQL and migrations" },
  connect: { provider: "supabase", path: "/v1/connections/supabase/start" },
  icon: "database",
  untrustedContent: "query results, table comments and advisor findings",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: (settings) => new FakeSupabaseClient(demoSupabase(), settings),
  client: {
    create: ({ getAccessToken, settings }) =>
      createSupabaseClient({ getAccessToken: () => getAccessToken(), ...(settings ? { settings } : {}) }),
    errorKind: supabaseErrorKind,
  },
};
