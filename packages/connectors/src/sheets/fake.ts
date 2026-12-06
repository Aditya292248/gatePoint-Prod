// An in-memory Google Sheets for tests, CI and the offline demo. FakeSheetsClient implements
// SheetsClient over seeded spreadsheets and records every write; FakeSheetsExecutor runs the Sheets
// actions against it. It answers the way Sheets does where the actions depend on it: 404 for an
// unknown spreadsheet, 400 for a range it cannot resolve or one past the grid. It does not evaluate
// formulas (a formula cell reads back as its formula text in both renders), resolve named ranges or
// convert typed text to numbers and dates.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import { formatSheetsRange, parseSheetsRange, quoteSheetName } from "./a1.js";
import {
  SheetsApiError,
  type SheetsCellValue,
  type SheetsCellWrite,
  type SheetsClient,
  type SheetsSpreadsheet,
  type SheetsUpdateResult,
  type SheetsValueRender,
} from "./client.js";
import { sheetsConnector } from "./manifest.js";
import { demoSheets } from "./seed.js";

export interface SeedSheet {
  title: string;
  // Row-major from A1.
  rows: SheetsCellValue[][];
  hidden?: boolean;
  // Grid size; defaults to 1000 x 26, a new Google sheet's.
  rowCount?: number;
  columnCount?: number;
}

export interface SeedNamedRange {
  name: string;
  // A block on one tab, with the tab named: "Payroll!B2:B20".
  range: string;
}

export interface SeedSpreadsheet {
  spreadsheetId: string;
  title: string;
  sheets: SeedSheet[];
  namedRanges?: SeedNamedRange[];
}

// A write the fake received, for assertions.
export interface FakeSheetsWrite {
  kind: "update" | "append" | "clear";
  spreadsheetId: string;
  // The cells written or cleared, sheet-qualified ("Customers!G1").
  range: string;
  values?: SheetsCellWrite[][];
}

interface FakeTab {
  sheetId: number;
  title: string;
  index: number;
  hidden: boolean;
  rowCount: number;
  columnCount: number;
  // Sparse, row-major; a missing or "" cell is empty.
  cells: SheetsCellValue[][];
}

interface FakeSpreadsheet {
  spreadsheetId: string;
  title: string;
  tabs: FakeTab[];
  namedRanges: SeedNamedRange[];
}

interface Bounds {
  tab: FakeTab;
  startColumn: number;
  startRow: number;
  endColumn: number;
  endRow: number;
  // Whether the range named its end, so a write must fit inside it.
  boundedColumns: boolean;
  boundedRows: boolean;
}

function isEmpty(cell: SheetsCellValue | undefined): boolean {
  return cell === undefined || cell === "";
}

function formatted(cell: SheetsCellValue): string {
  if (typeof cell === "boolean") return cell ? "TRUE" : "FALSE";
  return String(cell);
}

export class FakeSheetsClient implements SheetsClient {
  private readonly spreadsheets = new Map<string, FakeSpreadsheet>();
  private readonly writeLog: FakeSheetsWrite[] = [];
  private nextSheetId = 0;

  constructor(options: { spreadsheets?: SeedSpreadsheet[] } = {}) {
    if (options.spreadsheets) this.seed(options.spreadsheets);
  }

  seed(spreadsheets: readonly SeedSpreadsheet[]): void {
    for (const seed of spreadsheets) {
      if (this.spreadsheets.has(seed.spreadsheetId)) {
        throw new Error(`Duplicate seed spreadsheet: ${seed.spreadsheetId}`);
      }
      if (seed.sheets.length === 0) throw new Error(`Seed spreadsheet ${seed.spreadsheetId} has no tabs`);
      for (const named of seed.namedRanges ?? []) {
        const parsed = parseSheetsRange(named.range);
        if (!parsed?.sheet || parsed.startColumn === null || parsed.startRow === null) {
          throw new Error(`Seed named range ${named.name} must be a block on a named tab`);
        }
        if (!seed.sheets.some((sheet) => sheet.title === parsed.sheet)) {
          throw new Error(`Seed named range ${named.name} points at no tab`);
        }
      }
      this.spreadsheets.set(seed.spreadsheetId, {
        spreadsheetId: seed.spreadsheetId,
        title: seed.title,
        namedRanges: (seed.namedRanges ?? []).map((named) => ({ ...named })),
        tabs: seed.sheets.map((sheet, index) => {
          const rowCount = sheet.rowCount ?? 1000;
          const columnCount = sheet.columnCount ?? 26;
          if (sheet.rows.length > rowCount || sheet.rows.some((row) => row.length > columnCount)) {
            throw new Error(`Seed tab ${sheet.title} does not fit its grid`);
          }
          return {
            sheetId: this.nextSheetId++,
            title: sheet.title,
            index,
            hidden: sheet.hidden ?? false,
            rowCount,
            columnCount,
            cells: sheet.rows.map((row) => [...row]),
          };
        }),
      });
    }
  }

  // ---- Inspection, for tests and the demo ----

  get writes(): readonly FakeSheetsWrite[] {
    return this.writeLog.map((write) => ({ ...write }));
  }

  // One cell's current value ("" when empty), by A1 reference such as "Customers!G1".
  cell(spreadsheetId: string, a1: string): SheetsCellValue {
    const bounds = this.resolve(this.require(spreadsheetId), a1);
    return bounds.tab.cells[bounds.startRow]?.[bounds.startColumn] ?? "";
  }

  // Points a named range somewhere else, as an editor of the spreadsheet could at any time.
  setNamedRange(spreadsheetId: string, name: string, range: string): void {
    const spreadsheet = this.require(spreadsheetId);
    const named = this.namedRange(spreadsheet, name);
    if (!named) throw new Error(`No named range ${name} in ${spreadsheetId}`);
    this.resolve(spreadsheet, range);
    named.range = range;
  }

  // A tab's grid size and contents.
  tab(spreadsheetId: string, title: string): { rowCount: number; columnCount: number; rows: SheetsCellValue[][] } {
    const tab = this.require(spreadsheetId).tabs.find((t) => t.title === title);
    if (!tab) throw new Error(`No tab ${title} in ${spreadsheetId}`);
    return { rowCount: tab.rowCount, columnCount: tab.columnCount, rows: tab.cells.map((row) => [...(row ?? [])]) };
  }

  // ---- Range resolution ----

  private require(spreadsheetId: string): FakeSpreadsheet {
    const found = this.spreadsheets.get(spreadsheetId);
    if (!found) throw new SheetsApiError(404, "Requested entity was not found.");
    return found;
  }

  private tabByTitle(spreadsheet: FakeSpreadsheet, title: string): FakeTab | undefined {
    return (
      spreadsheet.tabs.find((t) => t.title === title) ??
      spreadsheet.tabs.find((t) => t.title.toLowerCase() === title.toLowerCase())
    );
  }

  private namedRange(spreadsheet: FakeSpreadsheet, name: string): SeedNamedRange | undefined {
    return spreadsheet.namedRanges.find((named) => named.name.toLowerCase() === name.toLowerCase());
  }

  // Like Google: no tab means the first visible tab; a bare name that is not a tab may be a named range.
  private resolve(spreadsheet: FakeSpreadsheet, range: string): Bounds {
    const parsed = parseSheetsRange(range);
    if (!parsed) throw new SheetsApiError(400, `Unable to parse range: ${range}`);
    const bareName =
      parsed.sheet !== null && parsed.startColumn === null && parsed.startRow === null && !range.includes("!");
    if (bareName && !range.startsWith("'") && !this.tabByTitle(spreadsheet, parsed.sheet!)) {
      const named = this.namedRange(spreadsheet, parsed.sheet!);
      if (named) return this.resolve(spreadsheet, named.range);
    }
    const tab =
      parsed.sheet === null
        ? [...spreadsheet.tabs].sort((a, b) => a.index - b.index).find((t) => !t.hidden)
        : this.tabByTitle(spreadsheet, parsed.sheet);
    if (!tab) throw new SheetsApiError(400, `Unable to parse range: ${range}`);
    const bounds: Bounds = {
      tab,
      startColumn: parsed.startColumn ?? 0,
      startRow: parsed.startRow ?? 0,
      endColumn: parsed.endColumn ?? tab.columnCount - 1,
      endRow: parsed.endRow ?? tab.rowCount - 1,
      boundedColumns: parsed.endColumn !== null && !parsed.singleCell,
      boundedRows: parsed.endRow !== null && !parsed.singleCell,
    };
    if (bounds.startRow >= tab.rowCount || bounds.startColumn >= tab.columnCount) {
      throw new SheetsApiError(
        400,
        `Range (${range}) exceeds grid limits. Max rows: ${tab.rowCount}, max columns: ${tab.columnCount}`,
      );
    }
    bounds.endRow = Math.min(bounds.endRow, tab.rowCount - 1);
    bounds.endColumn = Math.min(bounds.endColumn, tab.columnCount - 1);
    return bounds;
  }

  private label(tab: FakeTab, start: { column: number; row: number }, end: { column: number; row: number }) {
    return formatSheetsRange(`${quoteSheetName(tab.title)}!`, start, end);
  }

  // Writes values from (row, column), skipping nulls. Throws before changing anything when the block
  // would run past the grid.
  private write(tab: FakeTab, row: number, column: number, values: SheetsCellWrite[][]): number {
    const width = Math.max(1, ...values.map((r) => r.length));
    if (row + values.length > tab.rowCount || column + width > tab.columnCount) {
      throw new SheetsApiError(
        400,
        `Range exceeds grid limits. Max rows: ${tab.rowCount}, max columns: ${tab.columnCount}`,
      );
    }
    let written = 0;
    values.forEach((cells, r) => {
      cells.forEach((cell, c) => {
        if (cell === null) return;
        const target = (tab.cells[row + r] ??= []);
        target[column + c] = cell;
        written++;
      });
    });
    return written;
  }

  // ---- SheetsClient ----

  async getSpreadsheet(params: { spreadsheetId: string }): Promise<SheetsSpreadsheet> {
    const spreadsheet = this.require(params.spreadsheetId);
    return {
      spreadsheetId: spreadsheet.spreadsheetId,
      title: spreadsheet.title,
      url: `https://docs.google.com/spreadsheets/d/${spreadsheet.spreadsheetId}/edit`,
      sheets: spreadsheet.tabs.map((tab) => ({
        sheetId: tab.sheetId,
        title: tab.title,
        index: tab.index,
        hidden: tab.hidden,
        rowCount: tab.rowCount,
        columnCount: tab.columnCount,
      })),
      // As Google sends them: a GridRange with exclusive ends.
      namedRanges: spreadsheet.namedRanges.map((named) => {
        const b = this.resolve(spreadsheet, named.range);
        return {
          name: named.name,
          range: {
            sheetId: b.tab.sheetId,
            startRowIndex: b.startRow,
            endRowIndex: b.endRow + 1,
            startColumnIndex: b.startColumn,
            endColumnIndex: b.endColumn + 1,
          },
        };
      }),
    };
  }

  async getValues(params: { spreadsheetId: string; range: string; render: SheetsValueRender }) {
    const b = this.resolve(this.require(params.spreadsheetId), params.range);
    const values: SheetsCellValue[][] = [];
    for (let r = b.startRow; r <= b.endRow; r++) {
      const row: SheetsCellValue[] = [];
      for (let c = b.startColumn; c <= b.endColumn; c++) {
        const cell = b.tab.cells[r]?.[c];
        row.push(isEmpty(cell) ? "" : params.render === "FORMULA" ? (cell as SheetsCellValue) : formatted(cell!));
      }
      while (row.length > 0 && isEmpty(row[row.length - 1])) row.pop();
      values.push(row);
    }
    while (values.length > 0 && values[values.length - 1]!.length === 0) values.pop();
    return {
      range: this.label(b.tab, { column: b.startColumn, row: b.startRow }, { column: b.endColumn, row: b.endRow }),
      values,
    };
  }

  async updateValues(params: {
    spreadsheetId: string;
    range: string;
    values: SheetsCellWrite[][];
  }): Promise<SheetsUpdateResult> {
    // A bare tab name writes from A1, as on Google.
    const b = this.resolve(this.require(params.spreadsheetId), params.range);
    const width = Math.max(1, ...params.values.map((row) => row.length));
    const end = { column: b.startColumn + width - 1, row: b.startRow + params.values.length - 1 };
    if ((b.boundedColumns && end.column > b.endColumn) || (b.boundedRows && end.row > b.endRow)) {
      throw new SheetsApiError(400, `Requested writing within range [${params.range}], but tried writing past it`);
    }
    const written = this.write(b.tab, b.startRow, b.startColumn, params.values);
    const updatedRange = this.label(b.tab, { column: b.startColumn, row: b.startRow }, end);
    this.writeLog.push({
      kind: "update",
      spreadsheetId: params.spreadsheetId,
      range: updatedRange,
      values: params.values,
    });
    return { updatedRange, updatedRows: params.values.length, updatedColumns: width, updatedCells: written };
  }

  // The table is the rows that have data in the range's columns; new rows go right after its last
  // one (or at the range's first row when there is none), starting at the range's first column.
  // INSERT_ROWS: whole rows are inserted there, so anything below moves down and nothing is overwritten.
  async appendValues(params: {
    spreadsheetId: string;
    range: string;
    values: SheetsCellWrite[][];
  }): Promise<SheetsUpdateResult> {
    const b = this.resolve(this.require(params.spreadsheetId), params.range);
    let last = -1;
    for (let r = b.startRow; r <= b.endRow; r++) {
      const row = b.tab.cells[r] ?? [];
      for (let c = b.startColumn; c <= b.endColumn; c++) {
        if (!isEmpty(row[c])) {
          last = r;
          break;
        }
      }
    }
    const at = last === -1 ? b.startRow : last + 1;
    const width = Math.max(1, ...params.values.map((row) => row.length));
    if (b.startColumn + width > b.tab.columnCount) {
      throw new SheetsApiError(400, `Range exceeds grid limits. Max columns: ${b.tab.columnCount}`);
    }
    if (b.tab.cells.length > at) b.tab.cells.splice(at, 0, ...params.values.map(() => []));
    b.tab.rowCount += params.values.length;
    const written = this.write(b.tab, at, b.startColumn, params.values);
    const updatedRange = this.label(
      b.tab,
      { column: b.startColumn, row: at },
      { column: b.startColumn + width - 1, row: at + params.values.length - 1 },
    );
    this.writeLog.push({
      kind: "append",
      spreadsheetId: params.spreadsheetId,
      range: updatedRange,
      values: params.values,
    });
    return { updatedRange, updatedRows: params.values.length, updatedColumns: width, updatedCells: written };
  }

  async clearValues(params: { spreadsheetId: string; range: string }) {
    const b = this.resolve(this.require(params.spreadsheetId), params.range);
    for (let r = b.startRow; r <= b.endRow; r++) {
      const row = b.tab.cells[r];
      if (!row) continue;
      for (let c = b.startColumn; c <= b.endColumn && c < row.length; c++) row[c] = "";
    }
    const clearedRange = this.label(
      b.tab,
      { column: b.startColumn, row: b.startRow },
      { column: b.endColumn, row: b.endRow },
    );
    this.writeLog.push({ kind: "clear", spreadsheetId: params.spreadsheetId, range: clearedRange });
    return { clearedRange };
  }
}

// Runs Sheets actions against a FakeSheetsClient: validate arguments, look up target cells, derive
// facts, execute. There is no policy step; the gateway's pipeline adds that between derive and execute.
export class FakeSheetsExecutor {
  readonly client: FakeSheetsClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: {
      client?: FakeSheetsClient;
      spreadsheets?: SeedSpreadsheet[];
      tenantVerifiedDomains?: readonly string[];
    } = {},
  ) {
    this.client = options.client ?? new FakeSheetsClient();
    if (options.spreadsheets) this.client.seed(options.spreadsheets);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? [];
  }

  // An executor over the demo account, including the prompt-injection cell.
  static demo(): FakeSheetsExecutor {
    return new FakeSheetsExecutor({ spreadsheets: demoSheets() });
  }

  context(): ActionContext<SheetsClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = sheetsConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Google Sheets action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
