// A1 parsing decides which cells update_range's lookup reads, so a parse that disagrees with Google's
// would let a write land on cells the overwrite check never looked at.
import { describe, expect, it } from "vitest";

import { formatSheetsRange, parseSheetsRange, quoteSheetName, sheetsColumnIndex, sheetsColumnLetters } from "./a1.js";

describe("parseSheetsRange", () => {
  it.each([
    [
      "Customers!A1:F50",
      { sheet: "Customers", sheetPrefix: "Customers!", startColumn: 0, startRow: 0, endColumn: 5, endRow: 49 },
    ],
    [
      "Customers!G2",
      { sheet: "Customers", sheetPrefix: "Customers!", startColumn: 6, startRow: 1, endColumn: 6, endRow: 1 },
    ],
    ["Customers!B:B", { sheet: "Customers", startColumn: 1, startRow: null, endColumn: 1, endRow: null }],
    ["Customers!2:5", { sheet: "Customers", startColumn: null, startRow: 1, endColumn: null, endRow: 4 }],
    ["Customers!A2:C", { sheet: "Customers", startColumn: 0, startRow: 1, endColumn: 2, endRow: null }],
    ["b2:d4", { sheet: null, sheetPrefix: "", startColumn: 1, startRow: 1, endColumn: 3, endRow: 3 }],
    ["Customers", { sheet: "Customers", sheetPrefix: "Customers!", startColumn: null, startRow: null }],
    ["'Q4 plan'!A1", { sheet: "Q4 plan", sheetPrefix: "'Q4 plan'!", startColumn: 0, startRow: 0 }],
    ["'Bob''s sheet'!AA10", { sheet: "Bob's sheet", sheetPrefix: "'Bob''s sheet'!", startColumn: 26, startRow: 9 }],
    ["'Q4 plan'", { sheet: "Q4 plan", sheetPrefix: "'Q4 plan'!", startColumn: null }],
    ["Q4 plan!A1", { sheet: "Q4 plan", sheetPrefix: "Q4 plan!", startColumn: 0 }],
  ])("%s", (input, expected) => {
    expect(parseSheetsRange(input)).toMatchObject(expected);
  });

  it.each([
    "",
    "Customers!",
    "Customers!A0",
    "Customers!A01",
    "Customers!A:5",
    "Customers!2:C",
    "Customers!A2:5",
    "Customers!B",
    "Customers!7",
    "Customers!C1:A1",
    "Customers!A9:A1",
    "Customers!A1:B2:C3",
    "Customers!AAAA1",
    "Customers!ZZZ1:ZZZZ1",
    "'unterminated!A1",
    "'Q4'A1",
    "Bob's!A1",
    "Tab\u0000!A1",
    "x".repeat(251),
  ])("rejects %j", (input) => {
    expect(parseSheetsRange(input)).toBeNull();
  });
});

describe("columns", () => {
  it("converts letters and indexes both ways", () => {
    for (const [letters, index] of [
      ["A", 0],
      ["Z", 25],
      ["AA", 26],
      ["AZ", 51],
      ["ZZ", 701],
      ["AAA", 702],
      ["ZZZ", 18_277],
    ] as const) {
      expect(sheetsColumnIndex(letters)).toBe(index);
      expect(sheetsColumnLetters(index)).toBe(letters);
    }
    expect(sheetsColumnIndex("g")).toBe(6);
    expect(sheetsColumnIndex("")).toBeNull();
  });
});

describe("formatting", () => {
  it("formats a block or a single cell with the prefix kept verbatim", () => {
    expect(formatSheetsRange("'Q4 plan'!", { column: 1, row: 1 }, { column: 3, row: 3 })).toBe("'Q4 plan'!B2:D4");
    expect(formatSheetsRange("", { column: 6, row: 0 }, { column: 6, row: 0 })).toBe("G1");
  });

  it("quotes tab names that need it", () => {
    expect(quoteSheetName("Customers")).toBe("Customers");
    expect(quoteSheetName("Q4 plan")).toBe("'Q4 plan'");
    expect(quoteSheetName("Bob's")).toBe("'Bob''s'");
    // A name that reads as a cell reference must be quoted.
    expect(quoteSheetName("AB12")).toBe("'AB12'");
  });
});
