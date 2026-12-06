// Which tab a range is on, as Sheets names it. Tab names match case-insensitively and may be quoted,
// a range with no tab means the first visible tab, and a bare name may be a named range; so the range
// an agent sends says little about where it lands. A rule on "the Payroll tab" keys on sheet_title,
// resolved here from the spreadsheet's own tab list and named ranges, never on the raw range.
//
// Resolution also rewrites the range into a canonical one: the tab's real title, quoted, with an
// explicit block (a named range or a whole tab becomes its cells). That is the range the lookup reads
// and execute uses, so what runs is the block policy decided on, even if a named range is moved
// between the check and an approved run. Anything that does not resolve to exactly one tab fails.
import { formatSheetsCells, formatSheetsRange, parseSheetsRange, quoteSheetName } from "./a1.js";
import { SheetsApiError, type SheetsClient, type SheetsSpreadsheet, type SheetsTab } from "./client.js";

export interface SheetsResolvedRange {
  // The tab's title exactly as Sheets reports it ("Payroll").
  sheetTitle: string;
  // The canonical range on that tab ("Payroll!A1", "'Q4 plan'!A1:Z1000").
  range: string;
  // How many cells the range covers inside the tab's grid.
  cells: number;
}

function refuse(range: string, why: string): never {
  throw new SheetsApiError(400, `Cannot resolve the range ${JSON.stringify(range)}: ${why}`);
}

// The tab whose title matches, ignoring case. Sheets keeps titles unique ignoring case; if a list ever
// holds two, only an exact match is taken.
function tabByTitle(tabs: readonly SheetsTab[], name: string): SheetsTab | undefined {
  const matches = tabs.filter((tab) => tab.title.toLowerCase() === name.toLowerCase());
  if (matches.length <= 1) return matches[0];
  return matches.find((tab) => tab.title === name);
}

function wholeTab(tab: SheetsTab): { start: { column: number; row: number }; end: { column: number; row: number } } {
  return {
    start: { column: 0, row: 0 },
    end: { column: Math.max(0, tab.columnCount - 1), row: Math.max(0, tab.rowCount - 1) },
  };
}

// Cells of a block inside the tab's grid: rows and columns past the grid do not count.
function cellsInGrid(
  tab: SheetsTab,
  start: { column: number; row: number },
  end: { column: number | null; row: number | null },
): number {
  const rows = Math.min(end.row ?? tab.rowCount - 1, tab.rowCount - 1) - start.row + 1;
  const columns = Math.min(end.column ?? tab.columnCount - 1, tab.columnCount - 1) - start.column + 1;
  return Math.max(0, rows) * Math.max(0, columns);
}

// Resolves `range` against a spreadsheet's tabs and named ranges. Throws a 400 SheetsApiError when it
// names no tab, an unknown one, or a name that is both a tab and a named range.
export function resolveSheetsRangeIn(spreadsheet: SheetsSpreadsheet, range: string): SheetsResolvedRange {
  const parsed = parseSheetsRange(range);
  if (!parsed) refuse(range, "it is not A1 notation");
  const isWholeTab =
    parsed.startColumn === null && parsed.startRow === null && parsed.endColumn === null && parsed.endRow === null;
  // A bare unquoted name ("Salaries") may be a tab or a named range; a quoted name or one with "!" is a tab.
  const bareName = isWholeTab && !range.startsWith("'") && !range.includes("!");

  let tab: SheetsTab | undefined;
  if (parsed.sheet === null) {
    // No tab: the first visible tab, as on Google.
    tab = [...spreadsheet.sheets].sort((a, b) => a.index - b.index).find((candidate) => !candidate.hidden);
    if (!tab) refuse(range, "the spreadsheet has no visible tab");
  } else {
    tab = tabByTitle(spreadsheet.sheets, parsed.sheet);
    const sheetName = parsed.sheet.toLowerCase();
    const named = bareName ? spreadsheet.namedRanges.filter((n) => n.name.toLowerCase() === sheetName) : [];
    if (tab && named.length > 0) refuse(range, "it is both a tab and a named range");
    if (named.length > 1) refuse(range, "more than one named range has that name");
    const namedRange = named[0];
    if (namedRange) {
      const target = spreadsheet.sheets.find((candidate) => candidate.sheetId === namedRange.range.sheetId);
      if (!target) refuse(range, "the named range points at no tab");
      const { range: grid } = namedRange;
      const start = { column: grid.startColumnIndex ?? 0, row: grid.startRowIndex ?? 0 };
      const end = {
        column: (grid.endColumnIndex ?? target.columnCount) - 1,
        row: (grid.endRowIndex ?? target.rowCount) - 1,
      };
      if (end.column < start.column || end.row < start.row) refuse(range, "the named range is empty");
      return {
        sheetTitle: target.title,
        range: formatSheetsRange(`${quoteSheetName(target.title)}!`, start, end),
        cells: cellsInGrid(target, start, end),
      };
    }
    if (!tab) refuse(range, `the spreadsheet has no tab named ${JSON.stringify(parsed.sheet)}`);
  }

  const prefix = `${quoteSheetName(tab.title)}!`;
  if (isWholeTab) {
    // A whole tab becomes its grid's block, so the canonical range can never read as a named range.
    const { start, end } = wholeTab(tab);
    return { sheetTitle: tab.title, range: formatSheetsRange(prefix, start, end), cells: cellsInGrid(tab, start, end) };
  }
  const start = { column: parsed.startColumn ?? 0, row: parsed.startRow ?? 0 };
  return {
    sheetTitle: tab.title,
    range: `${prefix}${formatSheetsCells(parsed)}`,
    cells: cellsInGrid(tab, start, { column: parsed.endColumn, row: parsed.endRow }),
  };
}

// Reads the spreadsheet's tabs and named ranges (no cell data) and resolves `range` against them.
export async function resolveSheetsRange(
  client: SheetsClient,
  spreadsheetId: string,
  range: string,
): Promise<SheetsResolvedRange> {
  return resolveSheetsRangeIn(await client.getSpreadsheet({ spreadsheetId }), range);
}
