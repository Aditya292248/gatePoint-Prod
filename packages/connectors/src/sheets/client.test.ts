// SheetsRestClient against a local stand-in for the Sheets API: headers, paths, bodies, response
// mapping, error mapping and the timeout. Nothing here reaches the real Google.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAction } from "../types.js";
import { updateRange } from "./actions.js";
import { createSheetsClient, SHEETS_API_BASE_URL, SheetsApiError, SheetsRestClient } from "./client.js";

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

type Handler = (req: Recorded, res: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let requests: Recorded[];
let handler: Handler;

const ID = "1AcmeCustomersDemo4kJx9QpLw2Vn7Rt5Ys8Zb3Hd0";

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function googleError(res: ServerResponse, status: number, message: string, reason?: string) {
  json(res, status, { error: { code: status, message, status: "X", ...(reason ? { errors: [{ reason }] } : {}) } });
}

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => googleError(res, 404, "Requested entity was not found.");
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const recorded = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      requests.push(recorded);
      handler(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v4`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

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
