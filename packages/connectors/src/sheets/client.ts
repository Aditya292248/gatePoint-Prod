// The slice of the Google Sheets API v4 the actions use, as the SheetsClient interface, and a
// fetch-based implementation of it. The gateway builds a SheetsRestClient from the user's Google
// access token; FakeSheetsClient (fake.ts) stands in for it in tests and the demo.
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH } from "../http.js";

// OAuth scopes, listed per action the way Gmail lists its own. Google classes both as "sensitive"
// (not "restricted", like Gmail's): the app needs verification but no extra security assessment.
// The narrower drive.file scope only reaches files the user picked or the app created, so it cannot
// open a spreadsheet the user names by id or link; it would need a Google Picker step first.
export const SHEETS_SCOPES = {
  // See all your spreadsheets.
  spreadsheetsReadonly: "https://www.googleapis.com/auth/spreadsheets.readonly",
  // See, edit, create and delete all your spreadsheets.
  spreadsheets: "https://www.googleapis.com/auth/spreadsheets",
} as const;

// What a cell holds when read: FORMATTED_VALUE gives strings; FORMULA gives the formula text for
// formula cells and raw numbers and booleans for the rest.
export type SheetsCellValue = string | number | boolean;
// What a write sends per cell: null leaves the cell as it is, "" empties it.
export type SheetsCellWrite = SheetsCellValue | null;

export type SheetsValueRender = "FORMATTED_VALUE" | "FORMULA";

export interface SheetsTab {
  sheetId: number;
  title: string;
  index: number;
  hidden: boolean;
  rowCount: number;
  columnCount: number;
}

// A block of one tab, 0-based with exclusive ends, as the API's GridRange has it. A missing index
// means the block is unbounded on that side.
export interface SheetsGridRange {
  sheetId: number;
  startRowIndex?: number;
  endRowIndex?: number;
  startColumnIndex?: number;
  endColumnIndex?: number;
}

export interface SheetsNamedRange {
  name: string;
  range: SheetsGridRange;
}

export interface SheetsSpreadsheet {
  spreadsheetId: string;
  title: string;
  url: string;
  sheets: SheetsTab[];
  // The spreadsheet's named ranges ("Salaries" -> a block of the Payroll tab).
  namedRanges: SheetsNamedRange[];
}

export interface SheetsValueRange {
  // The range read, as Google writes it ("Customers!A1:F20").
  range: string;
  // Row-major, starting at the range's top-left cell. Trailing empty rows and cells are left out.
  values: SheetsCellValue[][];
}

export interface SheetsUpdateResult {
  updatedRange: string;
  updatedRows: number;
  updatedColumns: number;
  updatedCells: number;
}

export interface SheetsClient {
  // spreadsheets.get: tab properties and named ranges, no cell data.
  getSpreadsheet(params: { spreadsheetId: string }): Promise<SheetsSpreadsheet>;
  // spreadsheets.values.get, row-major.
  getValues(params: { spreadsheetId: string; range: string; render: SheetsValueRender }): Promise<SheetsValueRange>;
  // spreadsheets.values.update with valueInputOption USER_ENTERED.
  updateValues(params: {
    spreadsheetId: string;
    range: string;
    values: SheetsCellWrite[][];
  }): Promise<SheetsUpdateResult>;
  // spreadsheets.values.append with USER_ENTERED and INSERT_ROWS: new rows go after the table found
  // in `range`, so nothing that is there is overwritten.
  appendValues(params: {
    spreadsheetId: string;
    range: string;
    values: SheetsCellWrite[][];
  }): Promise<SheetsUpdateResult>;
  // spreadsheets.values.clear: empties the values, keeps formatting.
  clearValues(params: { spreadsheetId: string; range: string }): Promise<{ clearedRange: string }>;
}

export type SheetsApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is Google's HTTP status (404 for an unknown spreadsheet, 400 for a
// range it cannot parse or one past the grid, 403 when the user cannot open or edit the file), 429 for
// a rate limit (Google sends 429, or 403 with a rate-limit reason), 504 for a timeout and 502 when
// Google could not be reached or answered with something that is not the API.
export class SheetsApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: SheetsApiErrorKind = "http",
  ) {
    super(message);
    this.name = "SheetsApiError";
  }
}

// ---- REST implementation ----------------------------------------------------------------------

export const SHEETS_API_BASE_URL = "https://sheets.googleapis.com/v4";
const RATE_LIMIT_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]);
const SPREADSHEET_FIELDS =
  "spreadsheetId,spreadsheetUrl,properties.title," +
  "sheets.properties(sheetId,title,index,hidden,gridProperties(rowCount,columnCount)),namedRanges(name,range)";

export interface SheetsRestClientOptions {
  // Returns the user's Google access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://sheets.googleapis.com/v4. A local test server in tests.
  baseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const cellJson = z.union([z.string(), z.number(), z.boolean()]);

const valueRangeJson = z.object({
  range: z.string(),
  values: z.array(z.array(cellJson)).optional(),
});

const updateJson = z.object({
  updatedRange: z.string(),
  updatedRows: z.number().optional(),
  updatedColumns: z.number().optional(),
  updatedCells: z.number().optional(),
});

const spreadsheetJson = z.object({
  spreadsheetId: z.string(),
  spreadsheetUrl: z.string().optional(),
  properties: z.object({ title: z.string() }),
  // Google leaves out a field at its default: the first tab can arrive with no sheetId or index.
  sheets: z
    .array(
      z.object({
        properties: z.object({
          sheetId: z.number().optional(),
          title: z.string(),
          index: z.number().optional(),
          hidden: z.boolean().optional(),
          gridProperties: z.object({ rowCount: z.number(), columnCount: z.number() }).partial().optional(),
        }),
      }),
    )
    .optional(),
  // Google leaves out a field at its default, so sheetId 0 and a start index of 0 arrive missing.
  namedRanges: z
    .array(
      z.object({
        name: z.string(),
        range: z
          .object({
            sheetId: z.number().optional(),
            startRowIndex: z.number().optional(),
            endRowIndex: z.number().optional(),
            startColumnIndex: z.number().optional(),
            endColumnIndex: z.number().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

function toUpdate(json: z.infer<typeof updateJson>): SheetsUpdateResult {
  return {
    updatedRange: json.updatedRange,
    updatedRows: json.updatedRows ?? 0,
    updatedColumns: json.updatedColumns ?? 0,
    updatedCells: json.updatedCells ?? 0,
  };
}

function valuesPath(spreadsheetId: string, range: string, suffix = ""): string {
  return `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}${suffix}`;
}

export class SheetsRestClient implements SheetsClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: SheetsRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? SHEETS_API_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // One API call: JSON in, parsed JSON out. Every failure becomes a SheetsApiError.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      text = await response.text();
    } catch (error) {
      if (signal.aborted) {
        throw new SheetsApiError(504, `Google Sheets did not answer within ${this.timeoutMs} ms`, "timeout");
      }
      throw new SheetsApiError(502, `Could not reach Google Sheets: ${(error as Error).message}`, "network");
    }

    if (!response.ok) throw errorFromResponse(response, text);

    let json: unknown = null;
    if (text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new SheetsApiError(502, `Google Sheets answered ${method} with a body that is not JSON`, "network");
      }
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new SheetsApiError(502, `Google Sheets answered ${method} in an unexpected shape`, "network");
    }
    return parsed.data;
  }

  async getSpreadsheet(params: { spreadsheetId: string }) {
    const query = new URLSearchParams({ fields: SPREADSHEET_FIELDS });
    const json = await this.request(
      "GET",
      `/spreadsheets/${encodeURIComponent(params.spreadsheetId)}?${query}`,
      spreadsheetJson,
    );
    return {
      spreadsheetId: json.spreadsheetId,
      title: json.properties.title,
      url: json.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${json.spreadsheetId}/edit`,
      sheets: (json.sheets ?? []).map(({ properties }) => ({
        sheetId: properties.sheetId ?? 0,
        title: properties.title,
        index: properties.index ?? 0,
        hidden: properties.hidden ?? false,
        rowCount: properties.gridProperties?.rowCount ?? 0,
        columnCount: properties.gridProperties?.columnCount ?? 0,
      })),
      namedRanges: (json.namedRanges ?? []).map(({ name, range }) => ({
        name,
        range: { ...range, sheetId: range?.sheetId ?? 0 },
      })),
    };
  }

  async getValues(params: { spreadsheetId: string; range: string; render: SheetsValueRender }) {
    const query = new URLSearchParams({ majorDimension: "ROWS", valueRenderOption: params.render });
    const json = await this.request(
      "GET",
      `${valuesPath(params.spreadsheetId, params.range)}?${query}`,
      valueRangeJson,
    );
    return { range: json.range, values: json.values ?? [] };
  }

  async updateValues(params: { spreadsheetId: string; range: string; values: SheetsCellWrite[][] }) {
    const query = new URLSearchParams({ valueInputOption: "USER_ENTERED" });
    const json = await this.request("PUT", `${valuesPath(params.spreadsheetId, params.range)}?${query}`, updateJson, {
      range: params.range,
      majorDimension: "ROWS",
      values: params.values,
    });
    return toUpdate(json);
  }

  async appendValues(params: { spreadsheetId: string; range: string; values: SheetsCellWrite[][] }) {
    const query = new URLSearchParams({ valueInputOption: "USER_ENTERED", insertDataOption: "INSERT_ROWS" });
    const json = await this.request(
      "POST",
      `${valuesPath(params.spreadsheetId, params.range, ":append")}?${query}`,
      z.object({ updates: updateJson }),
      { majorDimension: "ROWS", values: params.values },
    );
    return toUpdate(json.updates);
  }

  async clearValues(params: { spreadsheetId: string; range: string }) {
    const json = await this.request(
      "POST",
      valuesPath(params.spreadsheetId, params.range, ":clear"),
      z.object({ clearedRange: z.string() }),
      {},
    );
    return { clearedRange: json.clearedRange };
  }
}

// Google's error body is { error: { code, message, status, errors?: [{ reason }] } }. The message is
// kept short and the token never appears in it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): SheetsApiError {
  let message = "";
  let reasons: string[] = [];
  try {
    const json = JSON.parse(text) as { error?: { message?: unknown; errors?: { reason?: unknown }[] } };
    if (typeof json.error?.message === "string") message = json.error.message;
    if (Array.isArray(json.error?.errors)) {
      reasons = json.error.errors.map((e) => e?.reason).filter((r): r is string => typeof r === "string");
    }
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "Google Sheets request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
  const rateLimited =
    response.status === 429 || (response.status === 403 && reasons.some((r) => RATE_LIMIT_REASONS.has(r)));
  if (rateLimited) return new SheetsApiError(429, `Google Sheets rate limit: ${message}`, "rate_limited");
  return new SheetsApiError(response.status, message);
}

// The REST client the gateway registers for the sheets connector.
export function createSheetsClient(options: SheetsRestClientOptions): SheetsClient {
  return new SheetsRestClient(options);
}
