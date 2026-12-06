// A1 notation, as the Sheets values API takes it: an optional tab name ("Customers!", or quoted as
// "'Q4 plan'!" with '' for an apostrophe) and a cell part ("B2", "B2:D9", "A:C", "2:5", "A2:C").
// A range with no "!" is either a cell part on the first visible tab or, when it is not one, a tab
// name (or a named range, which the real API resolves and the fake does not).
//
// The actions parse ranges so `lookup` reads exactly the cells a write lands on, and the fake uses
// the same parser so it accepts the ranges the schemas accept.

// Sheets' own limits: 18,278 columns (ZZZ) and 10 million cells, so no more than 10 million rows.
export const SHEETS_MAX_COLUMNS = 18_278;
export const SHEETS_MAX_ROWS = 10_000_000;

export interface SheetsRange {
  // The tab name, unquoted; null for "the first visible tab".
  sheet: string | null;
  // The tab prefix exactly as written, including the "!" ("" when there is none). Kept verbatim so a
  // range derived from this one resolves to the same tab the way Google resolves the original.
  sheetPrefix: string;
  // 0-based, inclusive. A null start means "from the first"; a null end means "to the last".
  startColumn: number | null;
  startRow: number | null;
  endColumn: number | null;
  endRow: number | null;
  // A lone cell ("G2"): it covers that cell when read, and is where a write starts (the write may run
  // past it, as on Google).
  singleCell: boolean;
}

// "A" -> 0, "Z" -> 25, "AA" -> 26. Null when out of range.
export function sheetsColumnIndex(letters: string): number | null {
  if (!/^[A-Za-z]{1,3}$/.test(letters)) return null;
  let index = 0;
  for (const char of letters.toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64);
  return index <= SHEETS_MAX_COLUMNS ? index - 1 : null;
}

// 0 -> "A", 26 -> "AA".
export function sheetsColumnLetters(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

// "B2" -> column 1, row 1; "B" -> column only; "2" -> row only.
function parseEndpoint(text: string): { column: number | null; row: number | null } | null {
  const match = /^([A-Za-z]{0,3})(\d{0,8})$/.exec(text);
  if (!match || text === "") return null;
  const [, letters = "", digits = ""] = match;
  const column = letters === "" ? null : sheetsColumnIndex(letters);
  if (letters !== "" && column === null) return null;
  if (digits !== "" && (digits.startsWith("0") || Number(digits) > SHEETS_MAX_ROWS)) return null;
  const row = digits === "" ? null : Number(digits) - 1;
  return { column, row };
}

type CellPart = Omit<SheetsRange, "sheet" | "sheetPrefix">;

function parseCells(text: string): CellPart | null {
  const parts = text.split(":");
  if (parts.length > 2) return null;
  const start = parseEndpoint(parts[0] ?? "");
  if (!start) return null;
  if (parts.length === 1) {
    // A single endpoint must be a whole cell: "B" or "2" alone is not a range.
    if (start.column === null || start.row === null) return null;
    return {
      startColumn: start.column,
      startRow: start.row,
      endColumn: start.column,
      endRow: start.row,
      singleCell: true,
    };
  }
  const end = parseEndpoint(parts[1] ?? "");
  if (!end) return null;
  if (start.column === null) {
    // Whole rows, "2:5".
    if (end.column !== null || end.row === null) return null;
  } else if (start.row === null) {
    // Whole columns, "A:C".
    if (end.row !== null || end.column === null) return null;
  } else if (end.column === null) {
    // "A2:C9", or open-ended "A2:C"; never "A2:9".
    return null;
  }
  const range = {
    startColumn: start.column,
    startRow: start.row,
    endColumn: end.column,
    endRow: end.row,
    singleCell: false,
  };
  if (range.startColumn !== null && range.endColumn !== null && range.endColumn < range.startColumn) return null;
  if (range.startRow !== null && range.endRow !== null && range.endRow < range.startRow) return null;
  return range;
}

// Tab names: up to 100 characters, no control characters. Unquoted, they may not contain an
// apostrophe or "!" (quote the name for those).
function validSheetName(name: string): boolean {
  if (name.length === 0 || name.length > 100) return false;
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

const WHOLE_SHEET = { startColumn: null, startRow: null, endColumn: null, endRow: null, singleCell: false } as const;

// A bare tab name covers the whole tab. Its prefix is the name plus "!", so a derived range such as
// "<name>!B2:D4" stays on that tab.
function wholeSheet(name: string, written: string): SheetsRange {
  return { sheet: name, sheetPrefix: `${written}!`, ...WHOLE_SHEET };
}

// Parses an A1 range, or returns null when it is not one the actions accept.
export function parseSheetsRange(input: string): SheetsRange | null {
  if (input.length === 0 || input.length > 250) return null;
  // Set by each branch below that does not return: the tab, its prefix with the "!", and the cell part.
  let sheet: string;
  let sheetPrefix: string;
  let cells: string;

  if (input.startsWith("'")) {
    // Quoted tab name: '' is an apostrophe; the name ends at a lone '.
    let i = 1;
    let name = "";
    for (; i < input.length; i++) {
      if (input[i] === "'") {
        if (input[i + 1] === "'") {
          name += "'";
          i++;
          continue;
        }
        break;
      }
      name += input[i];
    }
    if (i >= input.length || !validSheetName(name)) return null;
    const rest = input.slice(i + 1);
    if (rest === "") return wholeSheet(name, input);
    if (!rest.startsWith("!")) return null;
    sheet = name;
    sheetPrefix = input.slice(0, i + 2);
    cells = rest.slice(1);
  } else {
    const bang = input.indexOf("!");
    if (bang >= 0) {
      const name = input.slice(0, bang);
      if (!validSheetName(name) || name.includes("'")) return null;
      sheet = name;
      sheetPrefix = input.slice(0, bang + 1);
      cells = input.slice(bang + 1);
    } else {
      const parsed = parseCells(input);
      if (parsed) return { sheet: null, sheetPrefix: "", ...parsed };
      if (!validSheetName(input) || input.includes("'")) return null;
      return wholeSheet(input, input);
    }
  }

  if (cells === "") return null;
  const parsed = parseCells(cells);
  return parsed ? { sheet, sheetPrefix, ...parsed } : null;
}

// "B2:D4", with the given tab prefix.
export function formatSheetsRange(
  sheetPrefix: string,
  start: { column: number; row: number },
  end: { column: number; row: number },
): string {
  const a = `${sheetsColumnLetters(start.column)}${start.row + 1}`;
  const b = `${sheetsColumnLetters(end.column)}${end.row + 1}`;
  return `${sheetPrefix}${a === b ? a : `${a}:${b}`}`;
}

// How a tab name is written in a range: bare when it is letters, digits and underscores, quoted otherwise.
export function quoteSheetName(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && parseCells(name) === null ? name : `'${name.replace(/'/g, "''")}'`;
}

// The cell part of a range ("B2", "B2:D9", "B2:D", "A:C", "2:5"), or "" for a whole tab.
export function formatSheetsCells(
  range: Pick<SheetsRange, "startColumn" | "startRow" | "endColumn" | "endRow" | "singleCell">,
): string {
  const { startColumn, startRow, endColumn, endRow } = range;
  if (startColumn === null && startRow === null) return "";
  if (startColumn === null) return `${(startRow ?? 0) + 1}:${(endRow ?? 0) + 1}`;
  if (startRow === null) return `${sheetsColumnLetters(startColumn)}:${sheetsColumnLetters(endColumn ?? startColumn)}`;
  const start = `${sheetsColumnLetters(startColumn)}${startRow + 1}`;
  if (range.singleCell) return start;
  return `${start}:${sheetsColumnLetters(endColumn ?? startColumn)}${endRow === null ? "" : endRow + 1}`;
}
