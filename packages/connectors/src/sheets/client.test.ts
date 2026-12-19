// SheetsRestClient against a local stand-in for the Sheets API: headers, paths, bodies, response
// mapping, error mapping and the timeout. Nothing here reaches the real Google.
import type { Server, ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAction } from "../types.js";
import { json, startUpstream, stopUpstream, type RecordedRequest, type UpstreamHandler } from "../testServer.js";
import { updateRange } from "./actions.js";
import { createSheetsClient, SHEETS_API_BASE_URL, SheetsApiError, SheetsRestClient } from "./client.js";

let server: Server;
let baseUrl: string;
let requests: RecordedRequest[];
let handler: UpstreamHandler;

const ID = "1AcmeCustomersDemo4kJx9QpLw2Vn7Rt5Ys8Zb3Hd0";

function googleError(res: ServerResponse, status: number, message: string, reason?: string) {
  json(res, status, { error: { code: status, message, status: "X", ...(reason ? { errors: [{ reason }] } : {}) } });
}

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => googleError(res, 404, "Requested entity was not found.");
  const upstream = await startUpstream((req, res) => {
    requests.push(req);
    handler(req, res);
  });
  server = upstream.server;
  baseUrl = `${upstream.origin}/v4`;
});

afterEach(() => stopUpstream(server));

function client(options: { timeoutMs?: number; token?: () => string | Promise<string> } = {}) {
  return new SheetsRestClient({
    baseUrl: `${baseUrl}/`,
    getAccessToken: options.token ?? (() => "ya29.test_token"),
    timeoutMs: options.timeoutMs ?? 2_000,
  });
}

describe("requests", () => {
  it("defaults to the Google endpoint", () => {
    expect(SHEETS_API_BASE_URL).toBe("https://sheets.googleapis.com/v4");
    expect(createSheetsClient({ getAccessToken: () => "t" })).toBeInstanceOf(SheetsRestClient);
  });

  it("sends the bearer token, fetching it per request", async () => {
    handler = (_req, res) => json(res, 200, { range: "Customers!A1", values: [["Email"]] });
    let n = 0;
    const sheets = client({ token: async () => `ya29.token_${++n}` });
    await sheets.getValues({ spreadsheetId: ID, range: "Customers!A1", render: "FORMATTED_VALUE" });
    await sheets.getValues({ spreadsheetId: ID, range: "Customers!A1", render: "FORMATTED_VALUE" });
    expect(requests.map((r) => r.headers.authorization)).toEqual(["Bearer ya29.token_1", "Bearer ya29.token_2"]);
    expect(requests[0]!.headers.accept).toBe("application/json");
    expect(requests[0]!.headers["content-type"]).toBeUndefined();
  });

  it("getSpreadsheet asks for properties and named ranges only, and maps them", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        spreadsheetId: ID,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
        properties: { title: "Acme customers" },
        sheets: [
          {
            properties: {
              sheetId: 0,
              title: "Customers",
              index: 0,
              gridProperties: { rowCount: 1000, columnCount: 26 },
            },
          },
          { properties: { sheetId: 7, title: "Old", index: 1, hidden: true } },
        ],
        // Google leaves out sheetId 0 and a start index of 0.
        namedRanges: [
          { namedRangeId: "n1", name: "Emails", range: { startRowIndex: 1, endRowIndex: 50, endColumnIndex: 1 } },
          { namedRangeId: "n2", name: "OldTab", range: { sheetId: 7 } },
        ],
      });
    expect(await client().getSpreadsheet({ spreadsheetId: ID })).toEqual({
      spreadsheetId: ID,
      title: "Acme customers",
      url: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
      sheets: [
        { sheetId: 0, title: "Customers", index: 0, hidden: false, rowCount: 1000, columnCount: 26 },
        { sheetId: 7, title: "Old", index: 1, hidden: true, rowCount: 0, columnCount: 0 },
      ],
      namedRanges: [
        { name: "Emails", range: { sheetId: 0, startRowIndex: 1, endRowIndex: 50, endColumnIndex: 1 } },
        { name: "OldTab", range: { sheetId: 7 } },
      ],
    });
    const url = new URL(requests[0]!.url, "http://x");
    expect(requests[0]!.method).toBe("GET");
    expect(url.pathname).toBe(`/v4/spreadsheets/${ID}`);
    expect(url.searchParams.get("fields")).toContain("sheets.properties(");
    expect(url.searchParams.get("fields")).toContain("namedRanges(name,range)");
    expect(url.searchParams.get("fields")).not.toContain("data");
  });

  it("getValues encodes the range and passes the render option", async () => {
    handler = (_req, res) => json(res, 200, { range: "'Q4 plan'!A1:B2", majorDimension: "ROWS" });
    expect(await client().getValues({ spreadsheetId: ID, range: "'Q4 plan'!A1:B2", render: "FORMULA" })).toEqual({
      range: "'Q4 plan'!A1:B2",
      values: [],
    });
    const url = requests[0]!.url;
    expect(url.startsWith(`/v4/spreadsheets/${ID}/values/'Q4%20plan'!A1%3AB2?`)).toBe(true);
    const params = new URL(url, "http://x").searchParams;
    expect(params.get("valueRenderOption")).toBe("FORMULA");
    expect(params.get("majorDimension")).toBe("ROWS");
  });

  it("updateValues PUTs USER_ENTERED rows, nulls included", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        spreadsheetId: ID,
        updatedRange: "Customers!G1:H1",
        updatedRows: 1,
        updatedColumns: 2,
        updatedCells: 2,
      });
    const result = await client().updateValues({
      spreadsheetId: ID,
      range: "Customers!G1:H1",
      values: [["=A1", null]],
    });
    expect(result).toEqual({ updatedRange: "Customers!G1:H1", updatedRows: 1, updatedColumns: 2, updatedCells: 2 });
    const req = requests[0]!;
    expect(req.method).toBe("PUT");
    expect(new URL(req.url, "http://x").searchParams.get("valueInputOption")).toBe("USER_ENTERED");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(req.body)).toEqual({ range: "Customers!G1:H1", majorDimension: "ROWS", values: [["=A1", null]] });
  });

  it("appendValues POSTs to :append with INSERT_ROWS and reads the nested updates", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        spreadsheetId: ID,
        tableRange: "Customers!A1:F8",
        updates: { updatedRange: "Customers!A9:B9", updatedRows: 1, updatedColumns: 2, updatedCells: 2 },
      });
    const result = await client().appendValues({ spreadsheetId: ID, range: "Customers", values: [["a", 1]] });
    expect(result).toEqual({ updatedRange: "Customers!A9:B9", updatedRows: 1, updatedColumns: 2, updatedCells: 2 });
    const req = requests[0]!;
    const url = new URL(req.url, "http://x");
    expect(req.method).toBe("POST");
    expect(url.pathname).toBe(`/v4/spreadsheets/${ID}/values/Customers:append`);
    expect(url.searchParams.get("valueInputOption")).toBe("USER_ENTERED");
    expect(url.searchParams.get("insertDataOption")).toBe("INSERT_ROWS");
    expect(JSON.parse(req.body)).toEqual({ majorDimension: "ROWS", values: [["a", 1]] });
  });

  it("clearValues POSTs to :clear", async () => {
    handler = (_req, res) => json(res, 200, { spreadsheetId: ID, clearedRange: "Customers!G1:G50" });
    expect(await client().clearValues({ spreadsheetId: ID, range: "Customers!G1:G50" })).toEqual({
      clearedRange: "Customers!G1:G50",
    });
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.url).toBe(`/v4/spreadsheets/${ID}/values/Customers!G1%3AG50:clear`);
    expect(JSON.parse(requests[0]!.body)).toEqual({});
  });

  it("update_range runs end to end: lookup resolves the tab and reads the block, then the write goes there", async () => {
    handler = (req, res) => {
      if (req.method === "GET" && !req.url.includes("/values/")) {
        return json(res, 200, {
          spreadsheetId: ID,
          properties: { title: "Acme customers" },
          sheets: [
            { properties: { title: "Customers", index: 0, gridProperties: { rowCount: 1000, columnCount: 26 } } },
          ],
        });
      }
      if (req.method === "GET") return json(res, 200, { range: "Customers!G2:G3", values: [[], ["old"]] });
      json(res, 200, { updatedRange: "Customers!G2:G3", updatedRows: 2, updatedColumns: 1, updatedCells: 2 });
    };
    const { facts, result } = await runAction(
      updateRange,
      { client: client(), tenantVerifiedDomains: [] },
      {
        spreadsheetId: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
        // The agent's spelling; the write goes to the tab as Sheets names it.
        range: "'customers'!g2",
        values: [["a"], ["b"]],
      },
    );
    expect(facts).toMatchObject({
      spreadsheet_id: ID,
      sheet_title: "Customers",
      overwrites_nonempty: true,
      cells_written: 2,
    });
    expect(result).toEqual({ spreadsheetId: ID, updatedRange: "Customers!G2:G3", updatedCells: 2 });
    expect(requests.map((r) => [r.method, decodeURIComponent(new URL(r.url, "http://x").pathname)])).toEqual([
      ["GET", `/v4/spreadsheets/${ID}`],
      ["GET", `/v4/spreadsheets/${ID}/values/Customers!G2:G3`],
      ["PUT", `/v4/spreadsheets/${ID}/values/Customers!G2:G3`],
    ]);
  });

  // A stand-in spreadsheet with one tab: the tab list, then `values` for every read, then a write's answer.
  function oneTab(title: string, values: unknown): UpstreamHandler {
    return (req, res) => {
      if (req.method === "GET" && !req.url.includes("/values/")) {
        return json(res, 200, {
          spreadsheetId: ID,
          properties: { title: "Acme" },
          sheets: [{ properties: { title, gridProperties: { rowCount: 100, columnCount: 10 } } }],
        });
      }
      if (req.method === "GET") return json(res, 200, { range: "x", values });
      json(res, 200, { updatedRange: "x", updatedRows: 1, updatedColumns: 1, updatedCells: 1 });
    };
  }

  it("a tab named with &, #, /, ? and unicode stays one path segment, so the write lands on that tab", async () => {
    const title = "R&D #2/Q? – Größe";
    handler = oneTab(title, []);
    await runAction(
      updateRange,
      { client: client(), tenantVerifiedDomains: [] },
      { spreadsheetId: ID, range: "'r&d #2/q? – größe'!B2", values: [["x"]] },
    );
    const put = requests[2]!;
    const url = new URL(put.url, "http://x");
    expect(put.method).toBe("PUT");
    expect(put.url).not.toContain("#");
    expect(decodeURIComponent(url.pathname)).toBe(`/v4/spreadsheets/${ID}/values/'${title}'!B2`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ valueInputOption: "USER_ENTERED" });
    expect(JSON.parse(put.body).range).toBe(`'${title}'!B2`);
  });

  it("a cell holding 0 or FALSE is data: writing over it overwrites", async () => {
    handler = oneTab("Customers", [[0], [false]]);
    const { facts } = await runAction(
      updateRange,
      { client: client(), tenantVerifiedDomains: [] },
      { spreadsheetId: ID, range: "Customers!A1", values: [[null], ["x"]] },
    );
    expect(facts).toMatchObject({ overwrites_nonempty: true });
  });

  it("a lookup read in an unexpected shape fails the call before anything is written", async () => {
    handler = oneTab("Customers", [[null]]);
    await expect(
      runAction(
        updateRange,
        { client: client(), tenantVerifiedDomains: [] },
        { spreadsheetId: ID, range: "Customers!A1", values: [["x"]] },
      ),
    ).rejects.toMatchObject({ status: 502, kind: "network" });
    expect(requests.map((r) => r.method)).toEqual(["GET", "GET"]);
  });
});

describe("errors", () => {
  it("maps Google's error body to a SheetsApiError with its status and message", async () => {
    handler = (_req, res) => googleError(res, 400, "Unable to parse range: Nope!A1");
    const error = await client()
      .getValues({ spreadsheetId: ID, range: "Nope!A1", render: "FORMULA" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SheetsApiError);
    expect(error).toMatchObject({ status: 400, kind: "http", message: "Unable to parse range: Nope!A1" });
  });

  it("treats 429, and 403 with a rate-limit reason, as a rate limit; other 403s stay 403", async () => {
    handler = (_req, res) => googleError(res, 429, "Quota exceeded");
    await expect(client().getSpreadsheet({ spreadsheetId: ID })).rejects.toMatchObject({
      status: 429,
      kind: "rate_limited",
    });
    handler = (_req, res) => googleError(res, 403, "Rate Limit Exceeded", "userRateLimitExceeded");
    await expect(client().getSpreadsheet({ spreadsheetId: ID })).rejects.toMatchObject({
      status: 429,
      kind: "rate_limited",
    });
    handler = (_req, res) => googleError(res, 403, "The caller does not have permission", "forbidden");
    await expect(client().getSpreadsheet({ spreadsheetId: ID })).rejects.toMatchObject({ status: 403, kind: "http" });
  });

  it("rateLimitExceeded and quotaExceeded 403s are rate limits; 401, 409 and 503 keep their status", async () => {
    for (const reason of ["rateLimitExceeded", "quotaExceeded"]) {
      handler = (_req, res) => googleError(res, 403, "Slow down", reason);
      await expect(client().getSpreadsheet({ spreadsheetId: ID }), reason).rejects.toMatchObject({
        status: 429,
        kind: "rate_limited",
      });
    }
    for (const status of [401, 409, 503]) {
      handler = (_req, res) => googleError(res, status, `Sheets said ${status}`);
      await expect(client().getSpreadsheet({ spreadsheetId: ID }), String(status)).rejects.toMatchObject({
        status,
        kind: "http",
        message: `Sheets said ${status}`,
      });
    }
  });

  it("falls back to the status text for a body that is not JSON, and keeps messages short", async () => {
    handler = (_req, res) => {
      res.writeHead(500, "Internal Server Error", { "Content-Type": "text/html" });
      res.end("<html>oops</html>");
    };
    await expect(client().getSpreadsheet({ spreadsheetId: ID })).rejects.toMatchObject({
      status: 500,
      message: "Internal Server Error",
    });
    handler = (_req, res) => googleError(res, 400, "x".repeat(1_000));
    const error = (await client()
      .getSpreadsheet({ spreadsheetId: ID })
      .catch((e: unknown) => e)) as SheetsApiError;
    expect(error.message).toHaveLength(300);
  });

  it("never puts the token in an error", async () => {
    handler = (_req, res) => googleError(res, 401, "Request had invalid authentication credentials.");
    const error = (await client({ token: () => "ya29.secret_value" })
      .getSpreadsheet({ spreadsheetId: ID })
      .catch((e: unknown) => e)) as SheetsApiError;
    expect(error.status).toBe(401);
    expect(JSON.stringify({ message: error.message, stack: error.stack })).not.toContain("secret_value");
  });

  it("a 200 that is not JSON or not the expected shape is a 502", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("not json");
    };
    await expect(client().getSpreadsheet({ spreadsheetId: ID })).rejects.toMatchObject({
      status: 502,
      kind: "network",
    });
    handler = (_req, res) => json(res, 200, { values: "nope" });
    await expect(client().getValues({ spreadsheetId: ID, range: "A1", render: "FORMULA" })).rejects.toMatchObject({
      status: 502,
      kind: "network",
    });
  });

  it("times out as a 504", async () => {
    handler = () => {
      // Never answers.
    };
    await expect(client({ timeoutMs: 50 }).getSpreadsheet({ spreadsheetId: ID })).rejects.toMatchObject({
      status: 504,
      kind: "timeout",
    });
  });

  it("an unreachable host is a 502", async () => {
    const sheets = new SheetsRestClient({ baseUrl: "http://127.0.0.1:1", getAccessToken: () => "t", timeoutMs: 2_000 });
    await expect(sheets.getSpreadsheet({ spreadsheetId: ID })).rejects.toMatchObject({ status: 502, kind: "network" });
  });
});
