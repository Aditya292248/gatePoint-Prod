// The HubSpot REST client against a local stand-in for api.hubapi.com: the requests it sends (paths,
// bodies, the bearer token) and how it reads answers and errors. No real network.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { apiErrorKind, runAction } from "../types.js";
import { getRecord } from "./actions.js";
import { createHubSpotClient, HUBSPOT_NOTE_ASSOCIATION_TYPES, HubSpotApiError } from "./client.js";

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: unknown;
}

let recorded: Recorded[] = [];
let reply: (req: Recorded) => { status: number; body?: unknown; raw?: string; delayMs?: number } = () => ({
  status: 200,
  body: {},
});

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const entry: Recorded = {
      method: req.method ?? "",
      url: req.url ?? "",
      headers: req.headers,
      body: text ? JSON.parse(text) : undefined,
    };
    recorded.push(entry);
    const answer = reply(entry);
    if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
    if (answer.status === 204) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(answer.status, { "Content-Type": "application/json" });
    res.end(answer.raw ?? JSON.stringify(answer.body ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  recorded = [];
});

const client = (timeoutMs?: number) =>
  createHubSpotClient({ getAccessToken: () => "token-1", baseUrl, ...(timeoutMs ? { timeoutMs } : {}) });

const record = (id: string, properties: Record<string, string | null>) => ({
  id,
  properties,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  archived: false,
});

describe("requests", () => {
  it("searches with the query, an EQ filter group, the properties, a limit and the page cursor", async () => {
    reply = () => ({
      status: 200,
      body: { total: 3, results: [record("9001", { dealname: "Globex" })], paging: { next: { after: "1" } } },
    });
    const found = await client().search("deals", {
      query: "globex",
      filters: [{ propertyName: "pipeline", operator: "EQ", value: "default" }],
      properties: ["dealname", "pipeline"],
      limit: 1,
      after: "0",
    });
    expect(found).toMatchObject({ total: 3, nextAfter: "1", results: [{ id: "9001" }] });
    expect(recorded[0]).toMatchObject({
      method: "POST",
      url: "/crm/v3/objects/deals/search",
      body: {
        query: "globex",
        filterGroups: [{ filters: [{ propertyName: "pipeline", operator: "EQ", value: "default" }] }],
        properties: ["dealname", "pipeline"],
        limit: 1,
        after: "0",
      },
    });
    expect(recorded[0].headers.authorization).toBe("Bearer token-1");
  });

  it("leaves out an empty query and sends no filter group without filters", async () => {
    reply = () => ({ status: 200, body: { total: 0, results: [] } });
    const found = await client().search("contacts", { query: "", filters: [], properties: ["email"], limit: 10 });
    expect(found).toEqual({ total: 0, results: [] });
    expect(recorded[0].body).not.toHaveProperty("query");
    expect(recorded[0].body).toMatchObject({ filterGroups: [] });
  });

  it("reads one record with the properties asked for, skipping archived ones", async () => {
    reply = () => ({ status: 200, body: record("101", { email: "priya@acme.com" }) });
    await client().get("contacts", "101", ["email", "firstname"]);
    expect(recorded[0].method).toBe("GET");
    const url = new URL(recorded[0].url, baseUrl);
    expect(url.pathname).toBe("/crm/v3/objects/contacts/101");
    expect(url.searchParams.get("properties")).toBe("email,firstname");
    expect(url.searchParams.get("archived")).toBe("false");
  });

  it("creates with { properties } and patches, sending a cleared property as an empty string", async () => {
    reply = () => ({ status: 201, body: record("20000", { email: "sam@globex.example" }) });
    await client().create("contacts", { email: "sam@globex.example" });
    reply = () => ({ status: 200, body: record("9001", { dealstage: "contractsent" }) });
    await client().update("deals", "9001", { dealstage: "contractsent", amount: null });
    expect(recorded.map((entry) => [entry.method, entry.url, entry.body])).toEqual([
      ["POST", "/crm/v3/objects/contacts", { properties: { email: "sam@globex.example" } }],
      ["PATCH", "/crm/v3/objects/deals/9001", { properties: { dealstage: "contractsent", amount: "" } }],
    ]);
  });

  it("archives with a DELETE that answers 204", async () => {
    reply = () => ({ status: 204 });
    await expect(client().archive("companies", "502")).resolves.toBeUndefined();
    expect(recorded[0]).toMatchObject({ method: "DELETE", url: "/crm/v3/objects/companies/502" });
  });

  it.each(Object.entries(HUBSPOT_NOTE_ASSOCIATION_TYPES))(
    "creates a note associated with a %s record (type %i)",
    async (objectType, typeId) => {
      reply = () => ({ status: 201, body: { id: "77" } });
      const note = await client().createNote({
        body: "Called.",
        timestamp: "2026-12-07T10:00:00.000Z",
        objectType: objectType as keyof typeof HUBSPOT_NOTE_ASSOCIATION_TYPES,
        recordId: "42",
      });
      expect(note).toEqual({ id: "77" });
      expect(recorded[0]).toMatchObject({
        method: "POST",
        url: "/crm/v3/objects/notes",
        body: {
          properties: { hs_note_body: "Called.", hs_timestamp: "2026-12-07T10:00:00.000Z" },
          associations: [
            { to: { id: "42" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: typeId }] },
          ],
        },
      });
    },
  );

  it("reads deal pipelines, with a stage's string isClosed metadata as a boolean", async () => {
    reply = () => ({
      status: 200,
      body: {
        results: [
          {
            id: "default",
            label: "Sales Pipeline",
            archived: false,
            stages: [
              { id: "contractsent", label: "Contract sent", archived: false, metadata: { isClosed: "false" } },
              { id: "closedwon", label: "Closed won", archived: false, metadata: { isClosed: "true" } },
            ],
          },
        ],
      },
    });
    expect(await client().dealPipelines()).toEqual([
      {
        id: "default",
        label: "Sales Pipeline",
        archived: false,
        stages: [
          { id: "contractsent", label: "Contract sent", archived: false, isClosed: false },
          { id: "closedwon", label: "Closed won", archived: false, isClosed: true },
        ],
      },
    ]);
    expect(recorded[0]).toMatchObject({ method: "GET", url: "/crm/v3/pipelines/deals" });
  });

  it("returns only the type's properties, each cut to 2,000 characters", async () => {
    reply = () => ({
      status: 200,
      body: record("101", { email: "priya@acme.com", jobtitle: "j".repeat(5_000), hs_internal_secret: "x" }),
    });
    const { result } = await runAction(
      getRecord,
      { client: client(), tenantVerifiedDomains: ["acme.com"] },
      { objectType: "contacts", recordId: "101" },
    );
    const { properties } = result as { properties: Record<string, string | null> };
    expect(properties.jobtitle).toHaveLength(2_000);
    expect(properties).not.toHaveProperty("hs_internal_secret");
    // A property HubSpot left out reads as null, not as missing.
    expect(properties.phone).toBeNull();
  });

  it("escapes ids in paths", async () => {
    reply = () => ({ status: 200, body: record("1", {}) });
    await client().get("deals", "1/../../x", []);
    expect(recorded[0].url.startsWith("/crm/v3/objects/deals/1%2F..%2F..%2Fx?")).toBe(true);
  });
});

describe("errors", () => {
  const kind = apiErrorKind(HubSpotApiError);

  it("reads HubSpot's message and keeps the status", async () => {
    reply = () => ({
      status: 404,
      body: { status: "error", message: "Object not found", category: "OBJECT_NOT_FOUND", correlationId: "c" },
    });
    const error = await client()
      .get("deals", "1", [])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HubSpotApiError);
    expect(error).toMatchObject({ status: 404, message: "Object not found", kind: "http" });
  });

  it("maps 401 to unauthorized, so the gateway refreshes the token and retries once", async () => {
    reply = () => ({ status: 401, body: { status: "error", message: "expired", category: "EXPIRED_AUTHENTICATION" } });
    const error = await client()
      .get("deals", "1", [])
      .catch((e: unknown) => e);
    expect(kind(error)).toBe("unauthorized");
  });

  it("maps 429 to rate_limited", async () => {
    reply = () => ({
      status: 429,
      body: { status: "error", message: "You have reached your secondly limit.", errorType: "RATE_LIMIT" },
    });
    const error = await client()
      .dealPipelines()
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 429, kind: "rate_limited" });
    expect(kind(error)).toBe("rate_limited");
  });

  it.each([
    [403, "MISSING_SCOPES"],
    [409, "CONFLICT"],
    [500, "INTERNAL_ERROR"],
    [503, "SERVICE_UNAVAILABLE"],
  ])("keeps a %i (%s) as that status and kind http, never as a 401", async (status, category) => {
    reply = () => ({ status, body: { status: "error", message: "refused", category } });
    const error = await client()
      .create("contacts", { email: "a@b.example" })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status, kind: "http", message: "refused" });
    expect(kind(error)).toBe("http");
  });

  it("maps a daily-limit 429 to rate_limited too", async () => {
    reply = () => ({
      status: 429,
      body: {
        status: "error",
        message: "You have reached your daily limit.",
        errorType: "RATE_LIMIT",
        policyName: "DAILY",
      },
    });
    const error = await client()
      .get("deals", "1", [])
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 429, kind: "rate_limited", message: expect.stringContaining("daily limit") });
  });

  it("caps a long error message, falls back to the status text, and never shows the token", async () => {
    reply = () => ({ status: 400, body: { status: "error", message: "m".repeat(1_000) } });
    const long = (await client()
      .get("deals", "1", [])
      .catch((e: unknown) => e)) as Error;
    expect(long.message).toHaveLength(300);
    expect(long.message).not.toContain("token-1");
    reply = () => ({ status: 502, raw: "<html>Bad gateway</html>" });
    await expect(client().get("deals", "1", [])).rejects.toMatchObject({ status: 502, message: "Bad Gateway" });
  });

  it("treats a body that is not JSON, or of the wrong shape, as a network error", async () => {
    reply = () => ({ status: 200, raw: "<html>" });
    await expect(client().get("deals", "1", [])).rejects.toMatchObject({ kind: "network", status: 502 });
    reply = () => ({ status: 200, body: { results: "nope" } });
    await expect(client().dealPipelines()).rejects.toMatchObject({ kind: "network", status: 502 });
  });

  it("gives up after the timeout", async () => {
    reply = () => ({ status: 200, body: record("1", {}), delayMs: 300 });
    await expect(client(50).get("deals", "1", [])).rejects.toMatchObject({ kind: "timeout", status: 504 });
  });

  it("reports an unreachable host as a network error", async () => {
    const unreachable = createHubSpotClient({ getAccessToken: () => "t", baseUrl: "http://127.0.0.1:1" });
    await expect(unreachable.get("deals", "1", [])).rejects.toMatchObject({ kind: "network" });
  });

  it("is not the error kind of other errors", () => {
    expect(kind(new Error("x"))).toBeUndefined();
  });
});
