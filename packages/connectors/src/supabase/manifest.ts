import { type ConnectorManifest } from "../types.js";
import { describeTable, listProjects, listTables, runQuery } from "./actions.js";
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
  actions: [listProjects, listTables, describeTable, runQuery],
  description:
    "Agents can list projects and tables and run SQL on your Supabase projects. The gateway reads each query itself: reads run, writes ask first, and schema changes or deleting every row are blocked, until you change the rules.",
  verbLabels: { read: "Read the schema", update: "Run SQL" },
  connect: { provider: "supabase", path: "/v1/connections/supabase/start" },
  icon: "database",
  untrustedContent: "query results and table comments",
  // Listed in the dashboard and runnable, but not yet tested against the real service.
  status: "beta",
  fake: (settings) => new FakeSupabaseClient(demoSupabase(), settings),
  client: {
    create: ({ getAccessToken, settings }) =>
      createSupabaseClient({ getAccessToken: () => getAccessToken(), ...(settings ? { settings } : {}) }),
    errorKind: supabaseErrorKind,
  },
};
