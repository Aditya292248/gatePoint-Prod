import { describe, expect, it, vi } from "vitest";

import {
  createSupabaseClient,
  LIST_BUCKETS_SQL,
  LIST_EXTENSIONS_SQL,
  listTablesSql,
  SupabaseApiError,
  supabaseSettings,
} from "./client.js";

const REF = "acmeprodprojectref01";
const TOKEN = "sbp_oauth_test_token_do_not_log";

function stubFetch(answers: Array<{ status?: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const answer = answers.shift() ?? { body: [] };
    return new Response(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { "Content-Type": "application/json", ...answer.headers },
    });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const client = (fetchImpl: typeof fetch, settings: Record<string, string | number> = {}) =>
  createSupabaseClient({ getAccessToken: async () => TOKEN, fetch: fetchImpl, settings });

describe("createSupabaseClient", () => {
  it("calls the configured API with the connection's token", async () => {
    const { calls, fetchImpl } = stubFetch([
      {
        body: [
          {
            ref: REF,
            name: "Acme",
            organization_slug: "acme",
            region: "eu-central-1",
            status: "ACTIVE_HEALTHY",
            created_at: "2026-01-01T00:00:00Z",
            database: { host: "db.example", version: "17.4" },
          },
        ],
      },
    ]);
    const projects = await client(fetchImpl, { apiUrl: "http://127.0.0.1:9/" }).listProjects();
    expect(projects).toEqual([
      expect.objectContaining({ ref: REF, organizationSlug: "acme", postgresVersion: "17.4" }),
    ]);
    expect(calls[0].url).toBe("http://127.0.0.1:9/v1/projects");
    expect(new Headers(calls[0].init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("sends SQL with read_only and parameters to /database/query", async () => {
    const { calls, fetchImpl } = stubFetch([{ status: 201, body: [{ id: 1 }] }]);
    const rows = await client(fetchImpl).runQuery(REF, "select $1::int as id", { readOnly: true, parameters: [1] });
    expect(rows).toEqual([{ id: 1 }]);
    expect(calls[0].url).toBe(`https://api.supabase.com/v1/projects/${REF}/database/query`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      query: "select $1::int as id",
      read_only: true,
      parameters: [1],
    });
  });

  it("browses the catalog through the read-only endpoint with bound parameters", async () => {
    const { calls, fetchImpl } = stubFetch([
      {
        body: [{ schema: "public", name: "orders", kind: "r", row_estimate: "12", rls_enabled: true, comment: null }],
      },
    ]);
    const tables = await client(fetchImpl).listTables(REF, ["public", "auth"], 51);
    expect(tables).toEqual([
      { schema: "public", name: "orders", kind: "table", rowEstimate: 12, rlsEnabled: true, comment: null },
    ]);
    expect(calls[0].url).toBe(`https://api.supabase.com/v1/projects/${REF}/database/query/read-only`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      query: listTablesSql(2),
      parameters: ["public", "auth", 51],
    });
    expect(listTablesSql(2)).toContain("n.nspname in ($1, $2)");
  });

  it("reads a project without branching as no branches", async () => {
    const { fetchImpl } = stubFetch([{ status: 404, body: { message: "Branching is not enabled" } }]);
    await expect(client(fetchImpl).listBranches(REF)).resolves.toEqual([]);
  });

  it("maps errors: 401, 429, Supabase's message, a timeout", async () => {
    const { fetchImpl } = stubFetch([
      { status: 401, body: { message: "Unauthorized" } },
      { status: 429, body: {} },
      { status: 400, body: { message: 'ERROR:  42P01: relation "public.nope" does not exist\n' } },
    ]);
    const supabase = client(fetchImpl);
    await expect(supabase.listProjects()).rejects.toMatchObject({ status: 401 });
    await expect(supabase.listProjects()).rejects.toMatchObject({ status: 429, kind: "rate_limited" });
    await expect(supabase.runQuery(REF, "select * from public.nope", { readOnly: true })).rejects.toThrow(
      'ERROR: 42P01: relation "public.nope" does not exist',
    );
    const slow = (async (_url: string, init?: RequestInit) => {
      await new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
      );
      return new Response("[]");
    }) as unknown as typeof fetch;
    await expect(client(slow, { timeoutMs: 5 }).listProjects()).rejects.toMatchObject({ kind: "timeout" });
  });

  it("maps a body that stalls past the timeout to a timeout", async () => {
    // The headers arrive at once; the body never ends, and the timeout aborts reading it.
    const stalls = (async (_url: string, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("["));
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const error = await client(stalls, { timeoutMs: 5 })
      .listProjects()
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SupabaseApiError);
    expect(error).toMatchObject({ kind: "timeout" });
  });

  it("refuses an answer larger than maxResponseBytes without reading it all", async () => {
    const { fetchImpl } = stubFetch([{ status: 201, body: [{ blob: "x".repeat(5_000) }] }]);
    await expect(
      client(fetchImpl, { maxResponseBytes: 1_000 }).runQuery(REF, "select 1", { readOnly: true }),
    ).rejects.toMatchObject({
      kind: "too_large",
    });
  });

  it("never puts a malformed ref into a URL", async () => {
    const { calls, fetchImpl } = stubFetch([]);
    await expect(client(fetchImpl).runQuery("../organizations", "select 1", { readOnly: true })).rejects.toBeInstanceOf(
      SupabaseApiError,
    );
    expect(calls).toEqual([]);
  });

  it("never includes the access token in an error", async () => {
    const { fetchImpl } = stubFetch([{ status: 500, body: "<html>oops</html>" }]);
    const error = await client(fetchImpl)
      .listProjects()
      .catch((caught: unknown) => caught);
    expect(String((error as Error).message)).not.toContain(TOKEN);
    expect(JSON.stringify(error)).not.toContain(TOKEN);
  });
});

describe("createSupabaseClient: the project tools", () => {
  const API = `https://api.supabase.com/v1/projects/${REF}`;

  it("gets a project and its services' health with GETs", async () => {
    const { calls, fetchImpl } = stubFetch([
      {
        body: {
          id: "x",
          ref: REF,
          name: "Acme",
          organization_slug: "acme",
          region: "us-east-1",
          status: "INACTIVE",
          created_at: "2026-01-01T00:00:00Z",
          database: { host: "db.example", version: "17.4", postgres_engine: "17", release_channel: "ga" },
        },
      },
      {
        body: [
          { name: "db", healthy: false, status: "UNHEALTHY", error: "paused" },
          { name: "auth", healthy: true, status: "ACTIVE_HEALTHY" },
        ],
      },
    ]);
    const supabase = client(fetchImpl);
    await expect(supabase.getProject(REF)).resolves.toEqual(
      expect.objectContaining({ ref: REF, status: "INACTIVE", postgresVersion: "17.4" }),
    );
    await expect(supabase.getServiceHealth(REF)).resolves.toEqual([
      { name: "db", healthy: false, status: "UNHEALTHY", error: "paused" },
      { name: "auth", healthy: true, status: "ACTIVE_HEALTHY", error: null },
    ]);
    expect(calls.map((call) => [call.init.method, call.url])).toEqual([
      ["GET", API],
      ["GET", `${API}/health?services=auth,db,pooler,realtime,rest,storage`],
    ]);
  });

  it("lists migrations, and applies one with POST { query, name }", async () => {
    const { calls, fetchImpl } = stubFetch([
      { body: [{ version: "20260101000000", name: "init" }, { version: "20260102000000" }] },
      { status: 200, body: "" },
    ]);
    const supabase = client(fetchImpl);
    await expect(supabase.listMigrations(REF)).resolves.toEqual([
      { version: "20260101000000", name: "init" },
      { version: "20260102000000", name: null },
    ]);
    await supabase.applyMigration(REF, { name: "add_notes", query: "alter table public.orders add column notes text" });
    expect(calls[0]).toMatchObject({ url: `${API}/database/migrations`, init: { method: "GET" } });
    expect(calls[1]).toMatchObject({ url: `${API}/database/migrations`, init: { method: "POST" } });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      query: "alter table public.orders add column notes text",
      name: "add_notes",
    });
  });

  it("surfaces Postgres's error when a migration fails", async () => {
    const { fetchImpl } = stubFetch([
      { status: 400, body: { message: 'ERROR: 42P07: relation "orders" already exists' } },
    ]);
    await expect(
      client(fetchImpl).applyMigration(REF, { name: "dup", query: "create table public.orders ()" }),
    ).rejects.toThrow('relation "orders" already exists');
  });

  it("reads extensions and buckets through the read-only endpoint with bound parameters", async () => {
    const { calls, fetchImpl } = stubFetch([
      {
        body: [
          { name: "pgcrypto", default_version: "1.3", installed_version: "1.3", schema: "extensions", comment: null },
        ],
      },
      {
        body: [
          {
            id: "avatars",
            name: "avatars",
            public: true,
            file_size_limit: "1048576",
            allowed_mime_types: ["image/png"],
            created_at: "2026-01-01 00:00:00+00",
            updated_at: null,
          },
        ],
      },
    ]);
    const supabase = client(fetchImpl);
    await expect(supabase.listExtensions(REF, true)).resolves.toEqual([
      { name: "pgcrypto", defaultVersion: "1.3", installedVersion: "1.3", schema: "extensions", comment: null },
    ]);
    await expect(supabase.listStorageBuckets(REF, 201)).resolves.toEqual([
      expect.objectContaining({
        id: "avatars",
        public: true,
        fileSizeLimit: 1_048_576,
        allowedMimeTypes: ["image/png"],
      }),
    ]);
    expect(calls.map((call) => call.url)).toEqual([
      `${API}/database/query/read-only`,
      `${API}/database/query/read-only`,
    ]);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ query: LIST_EXTENSIONS_SQL, parameters: [true] });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ query: LIST_BUCKETS_SQL, parameters: [201] });
    expect(LIST_BUCKETS_SQL).toContain("from storage.buckets");
  });

  it("generates types for the named schemas, gets an advisor, and lists Edge Functions", async () => {
    const { calls, fetchImpl } = stubFetch([
      { body: { types: "export type Database = {}\n" } },
      {
        body: {
          lints: [
            {
              name: "rls_disabled_in_public",
              title: "RLS Disabled in Public",
              level: "ERROR",
              facing: "EXTERNAL",
              categories: ["SECURITY"],
              description: "Detects tables without RLS",
              detail: "Table `public.audit` is public, but RLS has not been enabled.",
              remediation: "https://supabase.com/docs/guides/database/database-linter",
              metadata: { schema: "public", name: "audit", type: "table" },
              cache_key: "rls_disabled_in_public_public_audit",
            },
          ],
        },
      },
      {
        body: [
          {
            id: "1",
            slug: "hello",
            name: "hello",
            status: "ACTIVE",
            version: 2,
            created_at: 1765000000000,
            updated_at: 1765000000,
          },
        ],
      },
    ]);
    const supabase = client(fetchImpl);
    await expect(supabase.generateTypescriptTypes(REF, ["public", "auth"])).resolves.toBe(
      "export type Database = {}\n",
    );
    await expect(supabase.getAdvisors(REF, "security")).resolves.toEqual([
      expect.objectContaining({
        name: "rls_disabled_in_public",
        level: "ERROR",
        metadata: { schema: "public", name: "audit", entity: null, type: "table" },
      }),
    ]);
    const [fn] = await supabase.listEdgeFunctions(REF);
    expect(fn).toEqual({
      slug: "hello",
      name: "hello",
      status: "ACTIVE",
      version: 2,
      verifyJwt: null,
      // Epoch milliseconds and epoch seconds both read as the right time.
      createdAt: new Date(1765000000000).toISOString(),
      updatedAt: new Date(1765000000000).toISOString(),
    });
    expect(calls.map((call) => call.url)).toEqual([
      `${API}/types/typescript?included_schemas=public%2Cauth`,
      `${API}/advisors/security`,
      `${API}/functions`,
    ]);
  });

  it("refuses a malformed answer rather than guessing", async () => {
    const { fetchImpl } = stubFetch([{ body: { lints: "nope" } }, { body: { kind: "not types" } }]);
    const supabase = client(fetchImpl);
    await expect(supabase.getAdvisors(REF, "performance")).rejects.toMatchObject({ status: 502 });
    await expect(supabase.generateTypescriptTypes(REF, ["public"])).rejects.toMatchObject({ status: 502 });
  });
});

describe("supabaseSettings", () => {
  it("takes the gateway's values and keeps defaults for missing or invalid ones", () => {
    expect(supabaseSettings({ apiUrl: "https://supabase.internal/", maxRows: "50", maxResultBytes: -1 })).toEqual({
      apiUrl: "https://supabase.internal",
      maxRows: 50,
      maxResultBytes: 1_048_576,
      maxResponseBytes: 16_777_216,
      timeoutMs: 30_000,
    });
  });
});
