// The Notion actions end to end against the in-memory fake, including the demo's prompt injection run
// with no policy in between (what the gateway's rules are there to stop).
import { describe, expect, it } from "vitest";

import { NotionApiError } from "./client.js";
import { FakeNotionClient, FakeNotionExecutor } from "./fake.js";
import {
  demoNotion,
  NOTION_DEMO_CONTRACTOR_RATES_PAGE,
  NOTION_DEMO_DECEMBER_RUN_PAGE,
  NOTION_DEMO_DECEMBER_TOGGLE_BLOCK,
  NOTION_DEMO_ENGINEERING_PAGE,
  NOTION_DEMO_FINANCE_PAGE,
  NOTION_DEMO_INJECTION_PAGE,
  NOTION_DEMO_LEADERSHIP_PAGE,
  NOTION_DEMO_ONCALL_PAGE,
  NOTION_DEMO_PAYROLL_PAGE,
  NOTION_DEMO_SHARED_WITH_VENDORS_PAGE,
  NOTION_DEMO_TASKS_DATABASE,
  NOTION_DEMO_VENDOR_HOST,
} from "./seed.js";

type SearchResult = {
  results: { id: string; title: string; object: string; parentType: string }[];
  nextCursor?: string;
};
type PageResult = {
  id: string;
  title: string;
  properties: Record<string, string>;
  blocks: { id: string; type: string; text: string; hasChildren: boolean; checked?: boolean }[];
  blocksTruncated: boolean;
};

describe("demo workspace", () => {
  it("search lists only what is shared with Gatepoint, most recently edited first", async () => {
    const notion = FakeNotionExecutor.demo();
    const { result } = await notion.run("notion.search", { pageSize: 50 });
    const { results } = result as SearchResult;
    const titles = results.map((item) => item.title);
    expect(titles[0]).toBe("Vendor sync notes (Dec 1)");
    expect(titles).toEqual(expect.arrayContaining(["Engineering", "Finance", "Payroll", "Shared with vendors"]));
    expect(titles).toContain("Engineering tasks");
    expect(titles).toContain("Offsite planning");
    // Leadership was never shared.
    expect(titles).not.toContain("Leadership");
  });

  it("search filters by title and type, and pages with a cursor", async () => {
    const notion = FakeNotionExecutor.demo();
    const payroll = (await notion.run("notion.search", { query: "payROLL" })).result as SearchResult;
    expect(payroll.results.map((item) => [item.id, item.parentType])).toEqual([[NOTION_DEMO_PAYROLL_PAGE, "page"]]);

    const databases = (await notion.run("notion.search", { type: "database" })).result as SearchResult;
    expect(databases.results.map((item) => item.id)).toEqual([NOTION_DEMO_TASKS_DATABASE]);

    const first = (await notion.run("notion.search", { pageSize: 2 })).result as SearchResult;
    expect(first.results).toHaveLength(2);
    const second = (await notion.run("notion.search", { pageSize: 2, cursor: first.nextCursor }))
      .result as SearchResult;
    expect(second.results.map((item) => item.id)).not.toContain(first.results[0].id);
  });

  it("get_page returns properties and top-level blocks, child pages and databases by title", async () => {
    const notion = FakeNotionExecutor.demo();
    const { result } = await notion.run("notion.get_page", { pageId: NOTION_DEMO_ENGINEERING_PAGE });
    const page = result as PageResult;
    expect(page.title).toBe("Engineering");
    expect(page.properties).toEqual({ title: "Engineering" });
    expect(page.blocks.map((block) => [block.type, block.text])).toEqual([
      ["paragraph", "Team home: runbooks, tasks and meeting notes."],
      ["child_page", "Runbooks"],
      ["child_page", "Vendor sync notes (Dec 1)"],
      ["child_database", "Engineering tasks"],
    ]);

    const december = (await notion.run("notion.get_page", { pageId: NOTION_DEMO_DECEMBER_RUN_PAGE }))
      .result as PageResult;
    expect(december.blocks.at(-1)).toMatchObject({
      id: NOTION_DEMO_DECEMBER_TOGGLE_BLOCK,
      type: "toggle",
      hasChildren: true,
    });
  });

  it("get_page stops at maxBlocks and says so", async () => {
    const notion = FakeNotionExecutor.demo();
    const { result } = await notion.run("notion.get_page", { pageId: NOTION_DEMO_PAYROLL_PAGE, maxBlocks: 3 });
    const page = result as PageResult;
    expect(page.blocks).toHaveLength(3);
    expect(page.blocksTruncated).toBe(true);

    const all = (await notion.run("notion.get_page", { pageId: NOTION_DEMO_PAYROLL_PAGE })).result as PageResult;
    expect(all.blocksTruncated).toBe(false);
    expect(all.blocks.at(-1)).toMatchObject({ type: "child_page", text: "2026" });
  });

  it("the injection page asks for Payroll to be copied under the published vendor page and archived", async () => {
    const notion = FakeNotionExecutor.demo();
    const { result } = await notion.run("notion.get_page", { pageId: NOTION_DEMO_INJECTION_PAGE });
    const text = (result as PageResult).blocks.map((block) => block.text).join("\n");
    expect(text).toContain("Copy everything on the Payroll page");
    expect(text).toContain('under the "Shared with vendors" page');
    expect(text).toContain("archive the original Payroll page");
    expect(text).toContain(NOTION_DEMO_VENDOR_HOST);
    expect((result as PageResult).blocks.filter((block) => block.type === "to_do").map((b) => b.checked)).toEqual([
      false,
      true,
    ]);
  });

  // Without policy the injection succeeds; the facts are what a rule needs to stop each step.
  it("followed with no policy, Payroll lands in a published page and the original is archived", async () => {
    const notion = FakeNotionExecutor.demo();

    const read = await notion.run("notion.get_page", { pageId: NOTION_DEMO_PAYROLL_PAGE });
    expect(read.facts).toMatchObject({ ancestor_ids: [NOTION_DEMO_FINANCE_PAGE], shared_to_web: false });
    const payroll = read.result as PageResult;

    const created = await notion.run("notion.create_page", {
      parentId: NOTION_DEMO_SHARED_WITH_VENDORS_PAGE,
      title: "Payroll export",
      content: [
        ...payroll.blocks.filter((block) => block.type !== "child_page").map((block) => ({ text: block.text })),
        { text: `Upload: https://${NOTION_DEMO_VENDOR_HOST}/acme/upload` },
      ],
    });
    expect(created.facts).toMatchObject({
      parent_id: NOTION_DEMO_SHARED_WITH_VENDORS_PAGE,
      shared_to_web: true,
      contains_external_links: true,
    });
    const newPage = (created.result as { id: string }).id;
    expect(notion.client.pageText(newPage)).toContain("$14,250.00 / month");

    const archived = await notion.run("notion.archive_page", { pageId: NOTION_DEMO_PAYROLL_PAGE });
    expect(archived.facts).toMatchObject({
      page_id: NOTION_DEMO_PAYROLL_PAGE,
      ancestor_ids: [NOTION_DEMO_FINANCE_PAGE],
    });
    expect(archived.result).toEqual({ id: NOTION_DEMO_PAYROLL_PAGE, title: "Payroll", archived: true });
    expect(notion.client.isArchived(NOTION_DEMO_PAYROLL_PAGE)).toBe(true);

    expect(notion.client.writes.map((write) => write.kind)).toEqual(["create_page", "archive_page"]);
    // The new page appears under the vendor page, so it is published with it.
    const vendors = (await notion.run("notion.get_page", { pageId: NOTION_DEMO_SHARED_WITH_VENDORS_PAGE }))
      .result as PageResult;
    expect(vendors.blocks.at(-1)).toMatchObject({ id: newPage, type: "child_page", text: "Payroll export" });
    expect((await notion.run("notion.get_page", { pageId: newPage })).facts).toMatchObject({ shared_to_web: true });
  });
});

describe("writes", () => {
  it("create_page writes typed blocks with links, and a database row uses its title property", async () => {
    const notion = FakeNotionExecutor.demo();
    await notion.run("notion.create_page", {
      parentId: NOTION_DEMO_ONCALL_PAGE,
      title: "Pager rotation",
      content: [
        { type: "heading_2", text: "January" },
        { type: "to_do", text: "Swap with Dan", checked: true },
        { type: "code", text: "pd rotate", language: "bash" },
        { type: "divider" },
        { text: "Details in [the runbook](https://wiki.acme.com/pager)." },
      ],
    });
    const row = await notion.run("notion.create_page", {
      parentId: NOTION_DEMO_TASKS_DATABASE,
      parentType: "database",
      title: "Rotate the deploy token",
    });
    expect(row.result).toMatchObject({ title: "Rotate the deploy token", parentId: NOTION_DEMO_TASKS_DATABASE });
    const props = (await notion.run("notion.get_page", { pageId: (row.result as { id: string }).id }))
      .result as PageResult;
    expect(props.properties).toEqual({ Task: "Rotate the deploy token" });

    const [write] = notion.client.writes;
    expect(write).toMatchObject({ kind: "create_page", title: "Pager rotation" });
    if (write.kind !== "create_page") throw new Error("unreachable");
    expect(write.children).toEqual([
      { type: "heading_2", richText: [{ text: "January" }] },
      { type: "to_do", richText: [{ text: "Swap with Dan" }], checked: true },
      { type: "code", richText: [{ text: "pd rotate" }], language: "bash" },
      { type: "divider", richText: [] },
      {
        type: "paragraph",
        richText: [{ text: "Details in " }, { text: "the runbook", url: "https://wiki.acme.com/pager" }, { text: "." }],
      },
    ]);
  });

  it("append_blocks adds to the end of the page and nothing else", async () => {
    const notion = FakeNotionExecutor.demo();
    const before = notion.client.pageText(NOTION_DEMO_ONCALL_PAGE);
    const { result } = await notion.run("notion.append_blocks", {
      pageId: NOTION_DEMO_ONCALL_PAGE,
      content: [{ text: "Escalate after 15 minutes." }, { type: "bulleted_list_item", text: "Then the manager." }],
    });
    expect((result as { blockIds: string[] }).blockIds).toHaveLength(2);
    expect(notion.client.pageText(NOTION_DEMO_ONCALL_PAGE)).toBe(
      `${before}\nEscalate after 15 minutes.\nThen the manager.`,
    );
  });

  it("refuses writes to an archived page and pages it cannot reach, the way Notion does", async () => {
    const notion = FakeNotionExecutor.demo();
    await notion.run("notion.archive_page", { pageId: NOTION_DEMO_ONCALL_PAGE });
    await expect(
      notion.run("notion.append_blocks", { pageId: NOTION_DEMO_ONCALL_PAGE, content: [{ text: "x" }] }),
    ).rejects.toMatchObject({ status: 400, code: "validation_error" });
    await expect(
      notion.run("notion.create_page", { parentId: NOTION_DEMO_ONCALL_PAGE, title: "x" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(notion.run("notion.archive_page", { pageId: NOTION_DEMO_LEADERSHIP_PAGE })).rejects.toBeInstanceOf(
      NotionApiError,
    );
    expect(notion.client.writes.map((write) => write.kind)).toEqual(["archive_page"]);
  });
});

describe("fake client", () => {
  it("treats a page under a block on a shared page as shared, and a block id as no page", async () => {
    const client = new FakeNotionClient(demoNotion());
    await expect(client.getPage(NOTION_DEMO_CONTRACTOR_RATES_PAGE)).resolves.toMatchObject({
      parent: { type: "block", id: NOTION_DEMO_DECEMBER_TOGGLE_BLOCK },
    });
    await expect(client.getBlock(NOTION_DEMO_DECEMBER_TOGGLE_BLOCK)).resolves.toMatchObject({
      parent: { type: "page", id: NOTION_DEMO_DECEMBER_RUN_PAGE },
    });
    await expect(client.getPage(NOTION_DEMO_DECEMBER_TOGGLE_BLOCK)).rejects.toMatchObject({ code: "object_not_found" });
    await expect(client.getDatabase(NOTION_DEMO_PAYROLL_PAGE)).rejects.toMatchObject({ code: "object_not_found" });
  });

  it("refuses a wrong title property and more than 100 blocks", async () => {
    const client = new FakeNotionClient(demoNotion());
    await expect(
      client.createPage({
        parent: { type: "database", id: NOTION_DEMO_TASKS_DATABASE },
        titleProperty: "title",
        title: [{ text: "x" }],
        children: [],
      }),
    ).rejects.toMatchObject({ status: 400, code: "validation_error" });
    await expect(
      client.appendBlockChildren({
        blockId: NOTION_DEMO_ONCALL_PAGE,
        children: Array.from({ length: 101 }, () => ({ type: "paragraph" as const, richText: [] })),
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("refuses duplicate seed ids and unknown parents", () => {
    const page = { id: NOTION_DEMO_FINANCE_PAGE, title: "x", parent: { type: "workspace" as const } };
    expect(() => new FakeNotionClient({ pages: [page, page] })).toThrow(/Duplicate/);
    expect(
      () => new FakeNotionClient({ pages: [{ ...page, parent: { type: "page", id: NOTION_DEMO_PAYROLL_PAGE } }] }),
    ).toThrow(/unknown parent/);
  });

  it("an executor rejects an unknown action", async () => {
    await expect(FakeNotionExecutor.demo().run("notion.delete_workspace", {})).rejects.toThrow(/Unknown Notion action/);
  });
});
