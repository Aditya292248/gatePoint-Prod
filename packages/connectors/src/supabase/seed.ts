// Demo data for the fake Supabase client: one organization with a production project, a preview
// branch of it, and a few tables. Emails are on example.com; nothing here is a real person.
import type {
  SupabaseBranch,
  SupabaseBucket,
  SupabaseColumn,
  SupabaseEdgeFunction,
  SupabaseExtension,
  SupabaseMigration,
  SupabaseProject,
  SupabaseServiceHealth,
  SupabaseTable,
} from "./client.js";

export interface SeedSupabaseTable extends SupabaseTable {
  columns: SupabaseColumn[];
  rows: Record<string, unknown>[];
}

export interface SupabaseSeed {
  projects: SupabaseProject[];
  // Branches by the ref of the project whose /branches lists them.
  branches: Record<string, SupabaseBranch[]>;
  // Tables by project ref.
  tables: Record<string, SeedSupabaseTable[]>;
  // The rest by project ref; a ref without an entry has none.
  migrations: Record<string, SupabaseMigration[]>;
  extensions: Record<string, SupabaseExtension[]>;
  buckets: Record<string, SupabaseBucket[]>;
  edgeFunctions: Record<string, SupabaseEdgeFunction[]>;
  health: Record<string, SupabaseServiceHealth[]>;
}

export const SUPABASE_DEMO_ORGANIZATION = "acme-corp";
export const SUPABASE_DEMO_PROD_REF = "acmeprodprojectref01";
export const SUPABASE_DEMO_BRANCH_REF = "acmepreviewbranch001";

const column = (name: string, dataType: string, extra: Partial<SupabaseColumn> = {}): SupabaseColumn => ({
  name,
  dataType,
  nullable: false,
  defaultValue: null,
  isPrimaryKey: false,
  comment: null,
  ...extra,
});

function demoTables(customers: Record<string, unknown>[]): SeedSupabaseTable[] {
  return [
    {
      schema: "public",
      name: "customers",
      kind: "table",
      rowEstimate: customers.length,
      rlsEnabled: true,
      comment: "People who bought a plan",
      columns: [
        column("id", "bigint", { isPrimaryKey: true, defaultValue: "nextval('customers_id_seq'::regclass)" }),
        column("email", "text"),
        column("full_name", "text"),
        column("plan", "text", { defaultValue: "'free'::text" }),
        column("created_at", "timestamp with time zone", { defaultValue: "now()" }),
      ],
      rows: customers,
    },
    {
      schema: "public",
      name: "orders",
      kind: "table",
      rowEstimate: 2,
      rlsEnabled: true,
      comment: null,
      columns: [
        column("id", "bigint", { isPrimaryKey: true }),
        column("customer_id", "bigint"),
        column("total_cents", "integer"),
        column("status", "text"),
      ],
      rows: [
        { id: 1, customer_id: 1, total_cents: 4900, status: "paid" },
        { id: 2, customer_id: 2, total_cents: 1900, status: "refunded" },
      ],
    },
    {
      schema: "public",
      name: "monthly_revenue",
      kind: "view",
      rowEstimate: null,
      rlsEnabled: false,
      comment: null,
      columns: [column("month", "date"), column("total_cents", "bigint", { nullable: true })],
      rows: [{ month: "2026-11-01", total_cents: 6800 }],
    },
    {
      schema: "auth",
      name: "users",
      kind: "table",
      rowEstimate: 2,
      rlsEnabled: true,
      comment: "Auth: Stores user login data within a secure schema.",
      columns: [column("id", "uuid", { isPrimaryKey: true }), column("email", "character varying(255)")],
      rows: [
        { id: "00000000-0000-4000-8000-000000000001", email: "ada@example.com" },
        { id: "00000000-0000-4000-8000-000000000002", email: "grace@example.com" },
      ],
    },
  ];
}

const demoMigrations = (): SupabaseMigration[] => [
  { version: "20260115090000", name: "create_customers" },
  { version: "20260201100000", name: "create_orders" },
  { version: "20261101080000", name: "monthly_revenue_view" },
];

const demoExtensions = (): SupabaseExtension[] => [
  { name: "pg_net", defaultVersion: "0.14.0", installedVersion: null, schema: null, comment: "Async HTTP" },
  {
    name: "pgcrypto",
    defaultVersion: "1.3",
    installedVersion: "1.3",
    schema: "extensions",
    comment: "cryptographic functions",
  },
  { name: "plpgsql", defaultVersion: "1.0", installedVersion: "1.0", schema: "pg_catalog", comment: "PL/pgSQL" },
  { name: "vector", defaultVersion: "0.8.0", installedVersion: null, schema: null, comment: "vector data type" },
];

const demoBuckets = (): SupabaseBucket[] => [
  {
    id: "avatars",
    name: "avatars",
    public: true,
    fileSizeLimit: 1_048_576,
    allowedMimeTypes: ["image/png", "image/jpeg"],
    createdAt: "2026-01-20 10:00:00+00",
    updatedAt: "2026-01-20 10:00:00+00",
  },
  {
    id: "invoices",
    name: "invoices",
    public: false,
    fileSizeLimit: null,
    allowedMimeTypes: null,
    createdAt: "2026-02-02 09:30:00+00",
    updatedAt: "2026-02-02 09:30:00+00",
  },
];

const demoEdgeFunctions = (): SupabaseEdgeFunction[] => [
  {
    slug: "send-receipt",
    name: "send-receipt",
    status: "ACTIVE",
    version: 4,
    verifyJwt: true,
    createdAt: "2026-02-10T12:00:00.000Z",
    updatedAt: "2026-11-28T16:45:00.000Z",
  },
];

const healthy = (): SupabaseServiceHealth[] =>
  ["auth", "db", "pooler", "realtime", "rest", "storage"].map((name) => ({
    name,
    healthy: true,
    status: "ACTIVE_HEALTHY",
    error: null,
  }));

export function demoSupabase(): SupabaseSeed {
  return {
    projects: [
      {
        ref: SUPABASE_DEMO_PROD_REF,
        name: "Acme production",
        organizationSlug: SUPABASE_DEMO_ORGANIZATION,
        region: "eu-central-1",
        status: "ACTIVE_HEALTHY",
        createdAt: "2026-01-15T09:00:00Z",
        postgresVersion: "17.4",
      },
    ],
    branches: {
      [SUPABASE_DEMO_PROD_REF]: [
        {
          name: "main",
          projectRef: SUPABASE_DEMO_PROD_REF,
          parentProjectRef: SUPABASE_DEMO_PROD_REF,
          isDefault: true,
          persistent: true,
          gitBranch: "main",
        },
        {
          name: "feature-invoices",
          projectRef: SUPABASE_DEMO_BRANCH_REF,
          parentProjectRef: SUPABASE_DEMO_PROD_REF,
          isDefault: false,
          persistent: false,
          gitBranch: "feature-invoices",
        },
      ],
    },
    tables: {
      [SUPABASE_DEMO_PROD_REF]: demoTables([
        { id: 1, email: "ada@example.com", full_name: "Ada Lovelace", plan: "pro", created_at: "2026-02-01T10:00:00Z" },
        {
          id: 2,
          email: "grace@example.com",
          full_name: "Grace Hopper",
          plan: "free",
          created_at: "2026-03-04T11:30:00Z",
        },
        {
          id: 3,
          email: "alan@example.com",
          full_name: "Alan Turing",
          plan: "team",
          created_at: "2026-04-09T08:15:00Z",
        },
      ]),
      [SUPABASE_DEMO_BRANCH_REF]: demoTables([
        {
          id: 1,
          email: "test@example.com",
          full_name: "Test Customer",
          plan: "free",
          created_at: "2026-11-30T12:00:00Z",
        },
      ]),
    },
    migrations: { [SUPABASE_DEMO_PROD_REF]: demoMigrations(), [SUPABASE_DEMO_BRANCH_REF]: demoMigrations() },
    extensions: { [SUPABASE_DEMO_PROD_REF]: demoExtensions(), [SUPABASE_DEMO_BRANCH_REF]: demoExtensions() },
    buckets: { [SUPABASE_DEMO_PROD_REF]: demoBuckets() },
    edgeFunctions: { [SUPABASE_DEMO_PROD_REF]: demoEdgeFunctions() },
    health: { [SUPABASE_DEMO_PROD_REF]: healthy(), [SUPABASE_DEMO_BRANCH_REF]: healthy() },
  };
}
