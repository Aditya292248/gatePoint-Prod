// Demo data for the fake Supabase client: one organization with a production project, a preview
// branch of it, and a few tables. Emails are on example.com; nothing here is a real person.
import type { SupabaseBranch, SupabaseColumn, SupabaseProject, SupabaseTable } from "./client.js";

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
  };
}
