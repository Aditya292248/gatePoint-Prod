// sheet_title is what a rule on a tab ("never write to Payroll") keys on. The range an agent sends is
// not canonical: tab names match ignoring case, may be quoted, and a bare name may be a named range.
// So every spelling that lands on the Payroll tab must derive sheet_title "Payroll", and execute must
// act on the block policy decided on, not on the agent's text.
import { describe, expect, it } from "vitest";

import { derivePolicyInputs, deriveFacts, type AnyActionDefinition } from "../types.js";
import { appendRows, clearRange, readRange, SHEETS_MAX_CLEAR_CELLS, updateRange } from "./actions.js";
import { SheetsApiError } from "./client.js";
import { FakeSheetsClient, type SeedSpreadsheet } from "./fake.js";
import { resolveSheetsRangeIn } from "./resolve.js";

const ID = "1PayrollDemoSheet00000000000000000000000000";

function seed(): SeedSpreadsheet[] {
  return [
    {
      spreadsheetId: ID,
      title: "People",
      sheets: [
        { title: "Archive", rows: [["old"]], hidden: true },
        {
          title: "Team",
          rows: [
            ["Name", "Role"],
            ["Priya", "Lead"],
          ],
        },
        {
          title: "Payroll",
          rows: [
            ["Name", "IBAN", "Salary"],
            ["Priya", "DE00 0000", 120_000],
            ["Sam", "DE11 1111", 95_000],
          ],
          rowCount: 100,
          columnCount: 6,
        },
        { title: "Q4 plan", rows: [["Goal"]] },
      ],
      namedRanges: [
        { name: "Salaries", range: "Payroll!C2:C20" },
        { name: "Leads", range: "Team!A2:B2" },
      ],
    },
  ];
}

function setup() {
  const client = new FakeSheetsClient({ spreadsheets: seed() });
  const ctx = { client, tenantVerifiedDomains: [] as string[] };
  const facts = (action: AnyActionDefinition, rawArgs: unknown) => deriveFacts(action, action.args.parse(rawArgs), ctx);
  return { client, ctx, facts };
}

describe("sheet_title: every spelling of the Payroll tab derives Payroll", () => {
  // Required negative case: a rule keyed on the raw range ("starts with Payroll!") would miss these.
  it.each([
    ["read_range, quoted lowercase", readRange, { spreadsheetId: ID, range: "'payroll'!A1" }],
    ["read_range, the named range", readRange, { spreadsheetId: ID, range: "Salaries" }],
    ["update_range, quoted lowercase", updateRange, { spreadsheetId: ID, range: "'payroll'!A1", values: [["x"]] }],
    ["update_range, upper case", updateRange, { spreadsheetId: ID, range: "PAYROLL!d2", values: [["x"]] }],
    ["clear_range, the named range", clearRange, { spreadsheetId: ID, range: "Salaries" }],
    ["clear_range, quoted lowercase", clearRange, { spreadsheetId: ID, range: "'payroll'!A1" }],
    ["append_rows, the named range", appendRows, { spreadsheetId: ID, range: "salaries", values: [["x"]] }],
    ["append_rows, bare lowercase tab", appendRows, { spreadsheetId: ID, range: "payroll", values: [["x"]] }],
  ] as const)("%s", async (_name, action, args) => {
    const { facts } = setup();
    expect((await facts(action as AnyActionDefinition, args)).sheet_title).toBe("Payroll");
  });

  it.each(["Payroll", "payroll", "'PayRoll'", "'payroll'!A1", "PAYROLL!a1", "payroll!B:B", "payroll!2:3", "SALARIES"])(
    "read_range %j",
    async (range) => {
      const { facts } = setup();
      expect(await facts(readRange, { spreadsheetId: ID, range })).toEqual({
        spreadsheet_id: ID,
        sheet_title: "Payroll",
      });
    },
  );

  it("a range with no tab is on the first visible tab, skipping hidden ones", async () => {
    const { facts } = setup();
    expect((await facts(readRange, { spreadsheetId: ID, range: "A1:B2" })).sheet_title).toBe("Team");
    expect((await facts(readRange, { spreadsheetId: ID, range: "leads" })).sheet_title).toBe("Team");
    expect((await facts(readRange, { spreadsheetId: ID, range: "'q4 PLAN'!A1" })).sheet_title).toBe("Q4 plan");
  });
});

describe("tab names with apostrophes, spaces and unicode", () => {
  it("resolve from any quoting or case, and the target names the tab quoted as Sheets needs it", async () => {
    const spreadsheets = seed();
    spreadsheets[0]!.sheets.push({ title: "Gehälter 'Q4'", rows: [["x"]] });
    const client = new FakeSheetsClient({ spreadsheets });
    const { target, facts } = await derivePolicyInputs(
      updateRange,
      updateRange.args.parse({ spreadsheetId: ID, range: "'GEHÄLTER ''q4'''!b2", values: [[1]] }),
      { client, tenantVerifiedDomains: [] },
    );
    expect(target).toEqual({ range: "'Gehälter ''Q4'''!B2", sheet_title: "Gehälter 'Q4'" });
    expect(facts.sheet_title).toBe("Gehälter 'Q4'");
  });
});

describe("execute acts on the canonical range policy decided on", () => {
  it("a write spelled 'payroll'!c4 lands on Payroll!C4", async () => {
    const { client, ctx } = setup();
    const { target, facts } = await derivePolicyInputs(
      updateRange,
      updateRange.args.parse({ spreadsheetId: ID, range: "'payroll'!c4", values: [[1]] }),
      ctx,
    );
    expect(target).toEqual({ range: "Payroll!C4", sheet_title: "Payroll" });
    expect(facts).toMatchObject({ sheet_title: "Payroll", overwrites_nonempty: false });
    await updateRange.execute(
      { ...ctx, target },
      updateRange.args.parse({ spreadsheetId: ID, range: "x!A1", values: [[1]] }),
    );
    expect(client.writes.map((write) => write.range)).toEqual(["Payroll!C4"]);
  });

  it("a named range becomes its block, and moving it after the check does not move the write", async () => {
    const { client, ctx } = setup();
    const args = clearRange.args.parse({ spreadsheetId: ID, range: "Salaries" });
    const { target, facts } = await derivePolicyInputs(clearRange, args, ctx);
    expect(target).toEqual({ range: "Payroll!C2:C20", sheet_title: "Payroll" });
    expect(facts).toEqual({ spreadsheet_id: ID, sheet_title: "Payroll", cells_cleared: 2, overwrites_nonempty: true });

    // An editor re-points the named range at the Team tab while the call waits for approval.
    client.setNamedRange(ID, "Salaries", "Team!A1:B2");
    await clearRange.execute({ ...ctx, target }, args);
    expect(client.writes).toEqual([{ kind: "clear", spreadsheetId: ID, range: "Payroll!C2:C20" }]);
    expect(client.cell(ID, "Team!A2")).toBe("Priya");
    expect(client.cell(ID, "Payroll!C2")).toBe("");
  });

  it("reads the canonical range", async () => {
    const { ctx } = setup();
    const result = await readRange.execute(
      { ...ctx, target: { range: "Payroll!A1:C3", sheet_title: "Payroll" } },
      readRange.args.parse({ spreadsheetId: ID, range: "ignored" }),
    );
    expect(result).toMatchObject({
      range: "Payroll!A1:C3",
      values: [
        ["Name", "IBAN", "Salary"],
        ["Priya", "DE00 0000", "120000"],
        ["Sam", "DE11 1111", "95000"],
      ],
    });
  });

  it.each([
    [readRange.id, readRange, { spreadsheetId: ID, range: "Payroll" }],
    [appendRows.id, appendRows, { spreadsheetId: ID, range: "Payroll", values: [["x"]] }],
    [updateRange.id, updateRange, { spreadsheetId: ID, range: "Payroll!A1", values: [["x"]] }],
    [clearRange.id, clearRange, { spreadsheetId: ID, range: "Payroll" }],
  ] as const)("%s refuses to execute without a target, rather than use the raw range", async (_id, action, raw) => {
    const { client, ctx } = setup();
    const typed = action as AnyActionDefinition;
    await expect(typed.execute(ctx, typed.args.parse(raw))).rejects.toThrow(/target policy decided on/);
    expect(client.writes).toEqual([]);
  });
});

describe("ranges that do not resolve to one tab are refused", () => {
  it.each([
    ["an unknown tab", "Nope!A1"],
    ["an unknown bare name", "Nope"],
    ["a named range used as a tab", "Salaries!A1"],
  ])("%s", async (_name, range) => {
    const { facts } = setup();
    await expect(facts(readRange, { spreadsheetId: ID, range })).rejects.toMatchObject({ status: 400 });
  });

  it("a bare name that is both a tab and a named range", async () => {
    const spreadsheets = seed();
    spreadsheets[0]!.namedRanges!.push({ name: "payroll", range: "Team!A1" });
    const client = new FakeSheetsClient({ spreadsheets });
    await expect(
      deriveFacts(clearRange, clearRange.args.parse({ spreadsheetId: ID, range: "Payroll" }), {
        client,
        tenantVerifiedDomains: [],
      }),
    ).rejects.toThrow(/both a tab and a named range/);
    expect(client.writes).toEqual([]);
  });

  it("derive without lookup, or with a lookup result that names no tab, fails closed", () => {
    const args = readRange.args.parse({ spreadsheetId: ID, range: "Payroll" });
    expect(() => readRange.derive(args, { tenantVerifiedDomains: [] })).toThrow(/looked up first/);
    expect(() => readRange.derive(args, { tenantVerifiedDomains: [], upstream: { range: "Payroll!A1" } })).toThrow(
      /looked up first/,
    );
  });
});

describe("resolveSheetsRangeIn", () => {
  const spreadsheet = {
    spreadsheetId: ID,
    title: "People",
    url: "",
    sheets: [
      { sheetId: 0, title: "Team", index: 0, hidden: false, rowCount: 1000, columnCount: 26 },
      { sheetId: 9, title: "Payroll", index: 1, hidden: false, rowCount: 100, columnCount: 6 },
    ],
    namedRanges: [
      // Unbounded columns and rows from C2: Google sends only what is set.
      { name: "FromC2", range: { sheetId: 9, startRowIndex: 1, startColumnIndex: 2 } },
      { name: "WholePayroll", range: { sheetId: 9 } },
      { name: "Dangling", range: { sheetId: 42, endRowIndex: 1, endColumnIndex: 1 } },
    ],
  };

  it("turns whole tabs and named ranges into explicit blocks on the quoted tab", () => {
    expect(resolveSheetsRangeIn(spreadsheet, "payroll")).toEqual({
      sheetTitle: "Payroll",
      range: "Payroll!A1:F100",
      cells: 600,
    });
    expect(resolveSheetsRangeIn(spreadsheet, "fromc2")).toEqual({
      sheetTitle: "Payroll",
      range: "Payroll!C2:F100",
      cells: 396,
    });
    expect(resolveSheetsRangeIn(spreadsheet, "WholePayroll").range).toBe("Payroll!A1:F100");
    expect(resolveSheetsRangeIn(spreadsheet, "team!B:C")).toEqual({
      sheetTitle: "Team",
      range: "Team!B:C",
      cells: 2000,
    });
    expect(resolveSheetsRangeIn(spreadsheet, "PAYROLL!A2:B").range).toBe("Payroll!A2:B");
    expect(resolveSheetsRangeIn(spreadsheet, "payroll!3:4")).toMatchObject({ range: "Payroll!3:4", cells: 12 });
  });

  it("refuses a named range that points at no tab", () => {
    expect(() => resolveSheetsRangeIn(spreadsheet, "Dangling")).toThrow(SheetsApiError);
  });

  it("of two tabs whose titles differ only in case, takes an exact match and refuses a guess", () => {
    const twins = {
      ...spreadsheet,
      sheets: [
        ...spreadsheet.sheets,
        { sheetId: 10, title: "PAYROLL", index: 2, hidden: false, rowCount: 10, columnCount: 2 },
      ],
    };
    expect(resolveSheetsRangeIn(twins, "PAYROLL!A1").sheetTitle).toBe("PAYROLL");
    expect(resolveSheetsRangeIn(twins, "Payroll!A1").sheetTitle).toBe("Payroll");
    expect(() => resolveSheetsRangeIn(twins, "payroll!A1")).toThrow(/no tab named/);
  });

  it("a hidden tab named outright is that tab; a named range with no cells is refused", () => {
    const more = {
      ...spreadsheet,
      sheets: [
        ...spreadsheet.sheets,
        { sheetId: 11, title: "Archive", index: 2, hidden: true, rowCount: 5, columnCount: 5 },
      ],
      namedRanges: [
        ...spreadsheet.namedRanges,
        { name: "Nothing", range: { sheetId: 9, startRowIndex: 4, endRowIndex: 4 } },
      ],
    };
    expect(resolveSheetsRangeIn(more, "archive!A1")).toEqual({ sheetTitle: "Archive", range: "Archive!A1", cells: 1 });
    expect(() => resolveSheetsRangeIn(more, "Nothing")).toThrow(/named range is empty/);
  });
});

describe("clear_range refuses a range too big to count", () => {
  function big(rowCount: number) {
    return new FakeSheetsClient({
      spreadsheets: [
        {
          spreadsheetId: ID,
          title: "Big",
          sheets: [{ title: "Log", rows: [["a"]], rowCount, columnCount: 20 }],
        },
      ],
    });
  }

  it("refuses a whole tab over the limit without reading or clearing it", async () => {
    const client = big(SHEETS_MAX_CLEAR_CELLS / 20 + 1);
    let reads = 0;
    const getValues = client.getValues.bind(client);
    client.getValues = async (params) => {
      reads++;
      return getValues(params);
    };
    const args = clearRange.args.parse({ spreadsheetId: ID, range: "Log" });
    await expect(deriveFacts(clearRange, args, { client, tenantVerifiedDomains: [] })).rejects.toThrow(
      /clear at most 200000/,
    );
    expect(reads).toBe(0);
    expect(client.writes).toEqual([]);
  });

  it("allows exactly the limit", async () => {
    const client = big(SHEETS_MAX_CLEAR_CELLS / 20);
    const args = clearRange.args.parse({ spreadsheetId: ID, range: "Log" });
    expect(await deriveFacts(clearRange, args, { client, tenantVerifiedDomains: [] })).toMatchObject({
      sheet_title: "Log",
      cells_cleared: 1,
    });
  });
});
