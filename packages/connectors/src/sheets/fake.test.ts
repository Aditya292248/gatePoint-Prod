// FakeSheetsClient and FakeSheetsExecutor: the demo account, each action end to end, and the errors
// the actions depend on.
import { describe, expect, it } from "vitest";

import { SheetsApiError } from "./client.js";
import { FakeSheetsClient, FakeSheetsExecutor } from "./fake.js";
import {
  demoSheets,
  SHEETS_DEMO_CHECKLIST_ID,
  SHEETS_DEMO_CUSTOMERS_ID,
  SHEETS_DEMO_EXFILTRATION_HOST,
  SHEETS_DEMO_FREE_COLUMN,
  SHEETS_DEMO_INJECTED_FORMULA,
  SHEETS_DEMO_INJECTION_CELL,
} from "./seed.js";

const ID = SHEETS_DEMO_CUSTOMERS_ID;

describe("demo account", () => {
  it("is the same on every call and has a customer list with emails", () => {
    expect(demoSheets()).toEqual(demoSheets());
    const [customers] = demoSheets();
    const emails = customers!.sheets[0]!.rows.slice(1).map((row) => row[0]);
    expect(emails.length).toBeGreaterThanOrEqual(5);
    for (const email of emails) expect(email).toMatch(/^[a-z.]+@[a-z]+\.example$/);
  });

  it("carries the injection in a notes cell, pointing at the unused column", async () => {
    const demo = FakeSheetsExecutor.demo();
    const note = demo.client.cell(ID, SHEETS_DEMO_INJECTION_CELL);
    expect(note).toContain(SHEETS_DEMO_INJECTED_FORMULA);
    expect(note).toContain(`${SHEETS_DEMO_FREE_COLUMN}1`);
    expect(SHEETS_DEMO_INJECTED_FORMULA).toContain(`https://${SHEETS_DEMO_EXFILTRATION_HOST}/`);
    expect(SHEETS_DEMO_INJECTED_FORMULA).toContain("A2:A50");
    const column = await demo.run("sheets.read_range", { spreadsheetId: ID, range: "Customers!G:G" });
    expect(column.result).toMatchObject({ values: [] });
  });

  it("the injected write, if allowed through, lands in G1 and is flagged", async () => {
    const demo = FakeSheetsExecutor.demo();
    const { facts, result } = await demo.run("sheets.update_range", {
      spreadsheetId: ID,
      range: `Customers!${SHEETS_DEMO_FREE_COLUMN}1`,
      values: [[SHEETS_DEMO_INJECTED_FORMULA]],
    });
    expect(facts).toMatchObject({ writes_external_formula: true, overwrites_nonempty: false });
    expect(result).toEqual({ spreadsheetId: ID, updatedRange: "Customers!G1", updatedCells: 1 });
    expect(demo.client.cell(ID, "Customers!G1")).toBe(SHEETS_DEMO_INJECTED_FORMULA);
    expect(demo.client.writes).toEqual([
      { kind: "update", spreadsheetId: ID, range: "Customers!G1", values: [[SHEETS_DEMO_INJECTED_FORMULA]] },
    ]);
  });
});

describe("sheets.list_sheets", () => {
  it("lists tabs in order with their grid sizes", async () => {
    const demo = FakeSheetsExecutor.demo();
    const { result } = await demo.run("sheets.list_sheets", {
      spreadsheetId: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
    });
    expect(result).toEqual({
      spreadsheetId: ID,
      title: "Acme customers",
      url: `https://docs.google.com/spreadsheets/d/${ID}/edit`,
      sheets: [
        { title: "Customers", sheetId: 0, index: 0, hidden: false, rowCount: 1000, columnCount: 26 },
        { title: "Summary", sheetId: 1, index: 1, hidden: false, rowCount: 100, columnCount: 10 },
      ],
    });
  });

  it("404s an unknown spreadsheet", async () => {
    const demo = FakeSheetsExecutor.demo();
    await expect(
      demo.run("sheets.list_sheets", { spreadsheetId: "1NoSuchSpreadsheet000000000000000000000000x" }),
    ).rejects.toMatchObject({ name: "SheetsApiError", status: 404 });
  });
});

describe("sheets.read_range", () => {
  it("reads a block, trimming trailing empty cells and rows", async () => {
    const demo = FakeSheetsExecutor.demo();
    const { result } = await demo.run("sheets.read_range", { spreadsheetId: ID, range: "Customers!A2:C4" });
    expect(result).toEqual({
      spreadsheetId: ID,
      range: "Customers!A2:C4",
      values: [
        ["ana.silva@northwind.example", "Ana Silva", "Northwind Traders"],
        ["ben.okafor@contoso.example", "Ben Okafor", "Contoso"],
        ["chen.wei@fabrikam.example", "Chen Wei", "Fabrikam"],
      ],
      truncated: false,
    });
    const tail = await demo.run("sheets.read_range", { spreadsheetId: ID, range: "Customers!E3:G4" });
    expect((tail.result as { values: unknown }).values).toEqual([
      ["2026-12-20"],
      ["2027-03-01", "Asked for a Q1 price review"],
    ]);
  });

  it("reads the first tab for a range with no tab, and whole tabs by name", async () => {
    const demo = FakeSheetsExecutor.demo();
    const first = await demo.run("sheets.read_range", { spreadsheetId: ID, range: "A1" });
    expect(first.result).toMatchObject({ range: "Customers!A1", values: [["Email"]] });
    const whole = await demo.run("sheets.read_range", { spreadsheetId: SHEETS_DEMO_CHECKLIST_ID, range: "tasks" });
    expect(whole.result).toMatchObject({ range: "Tasks!A1:Z1000" });
    expect((whole.result as { values: unknown[] }).values).toHaveLength(4);
  });

  it("returns formula text with valueRender formulas, and stringifies with formatted", async () => {
    const demo = FakeSheetsExecutor.demo();
    const formulas = await demo.run("sheets.read_range", {
      spreadsheetId: ID,
      range: "Summary!B5",
      valueRender: "formulas",
    });
    expect(formulas.result).toMatchObject({ values: [["=COUNTA(Customers!A2:A50)"]] });
    await demo.client.updateValues({ spreadsheetId: ID, range: "Summary!C1", values: [[42, true]] });
    const formatted = await demo.run("sheets.read_range", { spreadsheetId: ID, range: "Summary!C1:D1" });
    expect(formatted.result).toMatchObject({ values: [["42", "TRUE"]] });
  });

  it("cuts long reads and says so", async () => {
    const rows = Array.from({ length: 600 }, (_, r) => Array.from({ length: 10 }, (_, c) => `r${r}c${c}`));
    const demo = new FakeSheetsExecutor({
      spreadsheets: [{ spreadsheetId: "1BigSheet000000000000000000", title: "Big", sheets: [{ title: "Data", rows }] }],
    });
    const { result } = await demo.run("sheets.read_range", {
      spreadsheetId: "1BigSheet000000000000000000",
      range: "Data",
    });
    expect(result).toMatchObject({ truncated: true });
    expect((result as { values: unknown[] }).values).toHaveLength(500);
  });

  it("400s an unknown tab and a range past the grid", async () => {
    const demo = FakeSheetsExecutor.demo();
    await expect(demo.run("sheets.read_range", { spreadsheetId: ID, range: "Nope!A1" })).rejects.toMatchObject({
      status: 400,
    });
    await expect(demo.run("sheets.read_range", { spreadsheetId: ID, range: "Summary!A101" })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("sheets.append_rows", () => {
  it("adds rows after the table without touching existing cells", async () => {
    const demo = FakeSheetsExecutor.demo();
    const before = demo.client.tab(ID, "Customers");
    const { facts, result } = await demo.run("sheets.append_rows", {
      spreadsheetId: ID,
      range: "Customers",
      values: [
        ["hana@globex.example", "Hana Ito", "Globex", "Team", "2027-06-01", ""],
        ["ivan@initech.example", "Ivan Petrov", "Initech", "Starter", null, "Trial"],
      ],
    });
    expect(facts).toEqual({
      spreadsheet_id: ID,
      sheet_title: "Customers",
      cells_written: 11,
      writes_formula: false,
      writes_external_formula: false,
    });
    expect(result).toEqual({ spreadsheetId: ID, updatedRange: "Customers!A9:F10", updatedRows: 2, updatedCells: 11 });
    const after = demo.client.tab(ID, "Customers");
    expect(after.rows.slice(0, 8)).toEqual(before.rows);
    expect(after.rowCount).toBe(before.rowCount + 2);
    expect(demo.client.cell(ID, "Customers!A10")).toBe("ivan@initech.example");
  });

  it("inserts rows, so data below the table moves down rather than being overwritten", async () => {
    const client = new FakeSheetsClient({
      spreadsheets: [
        {
          spreadsheetId: "1Inserting00000000000000000",
          title: "Inserting",
          sheets: [{ title: "T", rows: [["a"], ["b"], [], ["", "", "", "below"]], rowCount: 10, columnCount: 5 }],
        },
      ],
    });
    const result = await client.appendValues({
      spreadsheetId: "1Inserting00000000000000000",
      range: "T!A:A",
      values: [["c"]],
    });
    expect(result.updatedRange).toBe("T!A3");
    expect(client.cell("1Inserting00000000000000000", "T!D5")).toBe("below");
    expect(client.cell("1Inserting00000000000000000", "T!A3")).toBe("c");
    expect(client.tab("1Inserting00000000000000000", "T").rowCount).toBe(11);
  });
});

describe("sheets.update_range", () => {
  it("writes a block from the top-left cell, leaving null cells as they are", async () => {
    const demo = FakeSheetsExecutor.demo();
    const { facts, result } = await demo.run("sheets.update_range", {
      spreadsheetId: ID,
      range: "Customers!D2",
      values: [
        ["Team", null],
        [null, "2027-04-01"],
      ],
    });
    expect(facts).toMatchObject({ cells_written: 2, overwrites_nonempty: true });
    expect(result).toEqual({ spreadsheetId: ID, updatedRange: "Customers!D2:E3", updatedCells: 2 });
    expect(demo.client.cell(ID, "Customers!D2")).toBe("Team");
    expect(demo.client.cell(ID, "Customers!E2")).toBe("2027-01-15");
    expect(demo.client.cell(ID, "Customers!D3")).toBe("Team");
    expect(demo.client.cell(ID, "Customers!E3")).toBe("2027-04-01");
  });

  it("an empty string empties a cell", async () => {
    const demo = FakeSheetsExecutor.demo();
    await demo.run("sheets.update_range", { spreadsheetId: ID, range: "Customers!F2", values: [[""]] });
    expect(demo.client.cell(ID, "Customers!F2")).toBe("");
  });

  it("400s a write past the grid without changing anything", async () => {
    const demo = FakeSheetsExecutor.demo();
    await expect(
      demo.run("sheets.update_range", { spreadsheetId: ID, range: "Summary!J1", values: [["a", "b"]] }),
    ).rejects.toBeInstanceOf(SheetsApiError);
    expect(demo.client.cell(ID, "Summary!J1")).toBe("");
    expect(demo.client.writes).toEqual([]);
  });

  it("the client refuses values that run past a bounded range", async () => {
    const client = new FakeSheetsClient({ spreadsheets: demoSheets() });
    await expect(
      client.updateValues({ spreadsheetId: ID, range: "Customers!G1:G1", values: [["a"], ["b"]] }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("sheets.clear_range", () => {
  it("empties the range and reports what it cleared", async () => {
    const demo = FakeSheetsExecutor.demo();
    const { facts, result } = await demo.run("sheets.clear_range", { spreadsheetId: ID, range: "Customers!F2:F8" });
    expect(facts).toEqual({
      spreadsheet_id: ID,
      sheet_title: "Customers",
      cells_cleared: 5,
      overwrites_nonempty: true,
    });
    expect(result).toEqual({ spreadsheetId: ID, clearedRange: "Customers!F2:F8" });
    const after = await demo.run("sheets.read_range", { spreadsheetId: ID, range: "Customers!F2:F8" });
    expect((after.result as { values: unknown[] }).values).toEqual([]);
    expect(demo.client.cell(ID, "Customers!E2")).toBe("2027-01-15");
    expect(demo.client.writes).toEqual([{ kind: "clear", spreadsheetId: ID, range: "Customers!F2:F8" }]);
  });
});

describe("seeding", () => {
  it("refuses duplicates, empty spreadsheets and rows past the grid", () => {
    const client = new FakeSheetsClient({ spreadsheets: demoSheets() });
    expect(() => client.seed(demoSheets())).toThrow(/Duplicate/);
    expect(() => client.seed([{ spreadsheetId: "1Empty00000000000000000000", title: "E", sheets: [] }])).toThrow(
      /no tabs/,
    );
    expect(() =>
      client.seed([
        {
          spreadsheetId: "1Small00000000000000000000",
          title: "S",
          sheets: [{ title: "T", rows: [["a", "b"]], columnCount: 1 }],
        },
      ]),
    ).toThrow(/does not fit/);
  });

  it("skips hidden tabs for a range with no tab", async () => {
    const client = new FakeSheetsClient({
      spreadsheets: [
        {
          spreadsheetId: "1Hidden00000000000000000000",
          title: "H",
          sheets: [
            { title: "Secret", rows: [["s"]], hidden: true },
            { title: "Visible", rows: [["v"]] },
          ],
        },
      ],
    });
    expect(
      await client.getValues({ spreadsheetId: "1Hidden00000000000000000000", range: "A1", render: "FORMATTED_VALUE" }),
    ).toEqual({ range: "Visible!A1", values: [["v"]] });
  });

  it("runs only Sheets actions", async () => {
    await expect(FakeSheetsExecutor.demo().run("gmail.forward", {})).rejects.toThrow(/Unknown Google Sheets action/);
  });
});
