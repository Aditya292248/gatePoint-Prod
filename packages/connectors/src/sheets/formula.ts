// Which written values Google Sheets will treat as formulas, and which of those reach outside the
// spreadsheet. The actions write with valueInputOption USER_ENTERED (what a person typing gets), so a
// string that starts with "=" becomes a formula. "+", "-" and "@" are treated as formula starts too,
// as spreadsheet apps do for typed input and as CSV-injection guidance lists them.
//
// The checks lean toward "yes": a false positive only makes a rule ask, while a miss lets an agent
// plant a formula that sends the sheet's data to someone else's server.

// Functions that fetch a URL when the sheet recalculates (IMPORT*, IMAGE) or put a link in a cell
// that sends data when clicked (HYPERLINK). Any of them can carry cell values out in a query string.
// IMPORTFEED is not in the original list but fetches a URL the same way.
export const SHEETS_EXTERNAL_FUNCTIONS = [
  "IMPORTDATA",
  "IMPORTXML",
  "IMPORTHTML",
  "IMPORTRANGE",
  "IMPORTFEED",
  "IMAGE",
  "HYPERLINK",
] as const;

export type SheetsCellInput = string | number | boolean | null;

// NFKC folds full-width forms ("＝", "＠", "ＩＭＰＯＲＴＸＭＬ") into ASCII; then whitespace and
// invisible format characters (zero-width spaces, joiners, BOM) are dropped, and the text uppercased.
export function normalizeFormulaText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\s\p{Cf}]+/gu, "")
    .toUpperCase();
}

// A plain signed number such as "-5", "+3.2", "-1,000" or "+1 555 0100" once spaces are dropped:
// typed into a cell it stays a number, not a formula.
const SIGNED_NUMBER = /^[+-](?:\d[\d,]*(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?%?$/;

// True when Sheets would read the written value as a formula.
export function isSheetsFormula(value: SheetsCellInput): boolean {
  if (typeof value !== "string") return false;
  const text = normalizeFormulaText(value);
  const first = text.charAt(0);
  if (first === "=") return text.length > 1;
  if (first === "+" || first === "-") return !SIGNED_NUMBER.test(text) && text.length > 1;
  if (first === "@") return text.length > 1;
  return false;
}

const EXTERNAL_CALL = new RegExp(`(?:${SHEETS_EXTERNAL_FUNCTIONS.join("|")})\\(`);

// True when the value is a formula that calls one of SHEETS_EXTERNAL_FUNCTIONS anywhere in it,
// including nested inside another call (=CONCAT("x", IMPORTXML(...))). A string that only mentions
// IMPORTXML without being a formula is not.
export function isExternalSheetsFormula(value: SheetsCellInput): boolean {
  return isSheetsFormula(value) && EXTERNAL_CALL.test(normalizeFormulaText(value as string));
}
