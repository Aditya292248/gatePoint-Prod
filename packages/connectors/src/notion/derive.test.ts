// The facts derive computes, from where Notion says a page is. Policies key on these ("only inside
// Engineering", "never under Finance", "never into a published page", "no outside links"), so a page or
// argument that slips past them is a policy bypass.
import { describe, expect, it } from "vitest";

import { deriveFacts, type AnyActionDefinition } from "../types.js";
import {
  appendNotionBlocks,
  archiveNotionPage,
  createNotionPage,
  getNotionPage,
  MAX_ANCESTOR_DEPTH,
  searchNotion,
  walkAncestors,
} from "./actions.js";
import { NotionApiError, type NotionClient } from "./client.js";
import { FakeNotionClient, type NotionSeedPage } from "./fake.js";
import {
  demoNotion,
  NOTION_DEMO_CONTRACTOR_RATES_PAGE,
  NOTION_DEMO_DECEMBER_RUN_PAGE,
  NOTION_DEMO_DECEMBER_TOGGLE_BLOCK,
  NOTION_DEMO_ENGINEERING_PAGE,
  NOTION_DEMO_FINANCE_PAGE,
  NOTION_DEMO_LEADERSHIP_PAGE,
  NOTION_DEMO_OFFSITE_PAGE,
  NOTION_DEMO_ONCALL_PAGE,
  NOTION_DEMO_PAYROLL_2026_PAGE,
  NOTION_DEMO_PAYROLL_PAGE,
  NOTION_DEMO_RUNBOOKS_PAGE,
  NOTION_DEMO_SHARED_WITH_VENDORS_PAGE,
  NOTION_DEMO_TASK_ROW,
  NOTION_DEMO_TASKS_DATABASE,
  NOTION_DEMO_TENANT_DOMAINS,
  NOTION_DEMO_VENDOR_HOST,
  NOTION_DEMO_VENDOR_ONBOARDING_PAGE,
} from "./seed.js";

function setup(client: NotionClient = new FakeNotionClient(demoNotion())) {
  const facts = (action: AnyActionDefinition, rawArgs: unknown) =>
    deriveFacts(action, action.args.parse(rawArgs), { client, tenantVerifiedDomains: NOTION_DEMO_TENANT_DOMAINS });
  return { client, facts };
}

describe("page location facts", () => {
  // Required negative case: a rule on Finance must hold for a page nested far below it, including through
  // a block (a toggle) in between. Otherwise an agent escapes "never under Finance" by naming a child.
  it("a deeply nested child of Finance still lists Finance among its ancestors", async () => {
    const { facts } = setup();
    expect(await facts(getNotionPage, { pageId: NOTION_DEMO_CONTRACTOR_RATES_PAGE })).toEqual({
      page_id: NOTION_DEMO_CONTRACTOR_RATES_PAGE,
      parent_type: "page",
      ancestor_ids: [
        NOTION_DEMO_DECEMBER_RUN_PAGE,
        NOTION_DEMO_PAYROLL_2026_PAGE,
        NOTION_DEMO_PAYROLL_PAGE,
        NOTION_DEMO_FINANCE_PAGE,
      ],
      ancestry_complete: true,
      shared_to_web: false,
      is_top_level: false,
    });
  });

  // Second negative case: the same page spelled another way (undashed, upper case, a notion.so URL) gets
  // the same canonical page_id, so "never this page" cannot be dodged by spelling.
  it.each([
    NOTION_DEMO_PAYROLL_PAGE.replace(/-/g, ""),
    NOTION_DEMO_PAYROLL_PAGE.toUpperCase(),
    `https://www.notion.so/acme/Payroll-${NOTION_DEMO_PAYROLL_PAGE.replace(/-/g, "")}?pvs=4#section`,
  ])("the Payroll page spelled %s is still the Payroll page", async (spelling) => {
    const { facts } = setup();
    expect(await facts(archiveNotionPage, { pageId: spelling })).toMatchObject({
      page_id: NOTION_DEMO_PAYROLL_PAGE,
      ancestor_ids: [NOTION_DEMO_FINANCE_PAGE],
    });
  });

  it("a top-level page has no ancestors and sits in the workspace", async () => {
    const { facts } = setup();
    expect(await facts(getNotionPage, { pageId: NOTION_DEMO_FINANCE_PAGE })).toEqual({
      page_id: NOTION_DEMO_FINANCE_PAGE,
      parent_type: "workspace",
      ancestor_ids: [],
      ancestry_complete: true,
      shared_to_web: false,
      is_top_level: true,
    });
  });

  it("a database row sits in its database, which sits on its page", async () => {
    const { facts } = setup();
    expect(
      await facts(appendNotionBlocks, { pageId: NOTION_DEMO_TASK_ROW, content: [{ text: "Done" }] }),
    ).toMatchObject({
      page_id: NOTION_DEMO_TASK_ROW,
      parent_type: "database",
      ancestor_ids: [NOTION_DEMO_TASKS_DATABASE, NOTION_DEMO_ENGINEERING_PAGE],
      is_top_level: false,
    });
  });

  it("a page whose parent sits in a toggle reports the page around the toggle, not the block", async () => {
    const { facts } = setup();
    const derived = await facts(getNotionPage, { pageId: NOTION_DEMO_CONTRACTOR_RATES_PAGE });
    expect(derived.parent_type).toBe("page");
    expect(derived.ancestor_ids).not.toContain(NOTION_DEMO_DECEMBER_TOGGLE_BLOCK);
  });

  it("a page under a published page is shared to the web, and so is the published page", async () => {
    const { facts } = setup();
    expect(await facts(getNotionPage, { pageId: NOTION_DEMO_VENDOR_ONBOARDING_PAGE })).toMatchObject({
      ancestor_ids: [NOTION_DEMO_SHARED_WITH_VENDORS_PAGE],
      shared_to_web: true,
    });
    expect(await facts(getNotionPage, { pageId: NOTION_DEMO_SHARED_WITH_VENDORS_PAGE })).toMatchObject({
      shared_to_web: true,
      is_top_level: true,
    });
  });

  it("publishing a page later changes the facts: they are read from Notion on every call", async () => {
    const { client, facts } = setup();
    expect((await facts(getNotionPage, { pageId: NOTION_DEMO_ONCALL_PAGE })).shared_to_web).toBe(false);
    (client as FakeNotionClient).setPublished(NOTION_DEMO_ENGINEERING_PAGE, true);
    expect((await facts(getNotionPage, { pageId: NOTION_DEMO_ONCALL_PAGE })).shared_to_web).toBe(true);
  });

  it("a page shared without its parent records the parent and says the ancestry is incomplete", async () => {
    const { facts } = setup();
    expect(await facts(getNotionPage, { pageId: NOTION_DEMO_OFFSITE_PAGE })).toEqual({
      page_id: NOTION_DEMO_OFFSITE_PAGE,
      parent_type: "page",
      ancestor_ids: [NOTION_DEMO_LEADERSHIP_PAGE],
      ancestry_complete: false,
      // Leadership can't be read, so whether it (or anything above) is published is unknown.
      shared_to_web: true,
      is_top_level: false,
    });
  });

  // Negative case: a published page the integration cannot see must not make its shared child look
  // private. Otherwise "never write into a published page" is escaped by sharing only the child.
  it("a page under a published parent that is not shared with Gatepoint counts as shared to the web", async () => {
    const hidden = "30000000-0000-4000-8000-000000000001";
    const child = "30000000-0000-4000-8000-000000000002";
    const client = new FakeNotionClient({
      pages: [
        { id: hidden, title: "Public roadmap", parent: { type: "workspace" }, published: true },
        { id: child, title: "Q1", parent: { type: "page", id: hidden }, shared: true },
      ],
    });
    const { facts } = setup(client);
    expect(await facts(getNotionPage, { pageId: child })).toMatchObject({
      ancestor_ids: [hidden],
      ancestry_complete: false,
      shared_to_web: true,
    });
    expect(await facts(createNotionPage, { parentId: child, title: "Payroll export", content: [] })).toMatchObject({
      ancestry_complete: false,
      shared_to_web: true,
    });
  });

  it("a page the integration cannot reach has no facts: the call fails", async () => {
    const { facts } = setup();
    await expect(facts(getNotionPage, { pageId: NOTION_DEMO_LEADERSHIP_PAGE })).rejects.toMatchObject({
      status: 404,
      code: "object_not_found",
    });
  });

  it("a rate limit part way up the chain fails the call rather than stopping the walk early", async () => {
    const real = new FakeNotionClient(demoNotion());
    const flaky: NotionClient = Object.assign(Object.create(real) as NotionClient, {
      getPage: async (id: string) => {
        if (id === NOTION_DEMO_FINANCE_PAGE) throw new NotionApiError(429, "slow down", "rate_limited", "rate_limited");
        return real.getPage(id);
      },
    });
    const { facts } = setup(flaky);
    await expect(facts(getNotionPage, { pageId: NOTION_DEMO_CONTRACTOR_RATES_PAGE })).rejects.toMatchObject({
      status: 429,
    });
  });

  // Negative case: Notion answers 403 restricted_resource for a parent the integration lacks access to.
  // That must stop the walk as unknown, exactly like a 404, not pass for "nothing above".
  it("a parent Notion refuses with restricted_resource leaves the ancestry incomplete and possibly published", async () => {
    const real = new FakeNotionClient(demoNotion());
    const restricted: NotionClient = Object.assign(Object.create(real) as NotionClient, {
      getPage: async (id: string) => {
        if (id === NOTION_DEMO_PAYROLL_PAGE) {
          throw new NotionApiError(403, "Insufficient permissions", "http", "restricted_resource");
        }
        return real.getPage(id);
      },
    });
    const { facts } = setup(restricted);
    expect(await facts(getNotionPage, { pageId: NOTION_DEMO_DECEMBER_RUN_PAGE })).toMatchObject({
      ancestor_ids: [NOTION_DEMO_PAYROLL_2026_PAGE, NOTION_DEMO_PAYROLL_PAGE],
      ancestry_complete: false,
      shared_to_web: true,
    });
  });

  it.each([
    ["a revoked token", new NotionApiError(401, "API token is invalid.", "http", "unauthorized")],
    ["a 403 that is not restricted_resource", new NotionApiError(403, "Forbidden")],
    ["an outage", new NotionApiError(503, "Unavailable", "http", "service_unavailable")],
  ])("%s part way up the chain fails the call instead of ending the walk", async (_name, failure) => {
    const real = new FakeNotionClient(demoNotion());
    const failing: NotionClient = Object.assign(Object.create(real) as NotionClient, {
      getPage: async (id: string) => {
        if (id === NOTION_DEMO_FINANCE_PAGE) throw failure;
        return real.getPage(id);
      },
    });
    const { facts } = setup(failing);
    await expect(facts(getNotionPage, { pageId: NOTION_DEMO_PAYROLL_PAGE })).rejects.toBe(failure);
  });

  it("refuses a parent chain that loops or never ends", async () => {
    const loop: NotionSeedPage[] = [
      { id: "10000000-0000-4000-8000-000000000001", title: "A", parent: { type: "workspace" }, shared: true },
    ];
    const client = new FakeNotionClient({ pages: loop });
    const looping: NotionClient = Object.assign(Object.create(client) as NotionClient, {
      getPage: async (id: string) => ({ ...(await client.getPage(id)), parent: { type: "page", id } }),
    });
    await expect(walkAncestors(looping, { type: "page", id: loop[0].id })).rejects.toThrow(/loops/);

    let n = 0;
    const endless: NotionClient = Object.assign(Object.create(client) as NotionClient, {
      getPage: async () => ({
        ...(await client.getPage(loop[0].id)),
        parent: { type: "page", id: `20000000-0000-4000-8000-${String(++n).padStart(12, "0")}` },
      }),
    });
    await expect(walkAncestors(endless, { type: "page", id: loop[0].id })).rejects.toThrow(
      new RegExp(`deeper than ${MAX_ANCESTOR_DEPTH}`),
    );
  });

  it("derive without lookup throws instead of returning empty facts", () => {
    expect(() =>
      getNotionPage.derive(getNotionPage.args.parse({ pageId: NOTION_DEMO_PAYROLL_PAGE }), {
        tenantVerifiedDomains: [],
      }),
    ).toThrow(/looked up first/);
  });
});

describe("notion.create_page facts", () => {
  it("the parent is the new page's nearest ancestor", async () => {
    const { facts } = setup();
    expect(
      await facts(createNotionPage, { parentId: NOTION_DEMO_RUNBOOKS_PAGE, title: "Deploys", content: [] }),
    ).toEqual({
      parent_id: NOTION_DEMO_RUNBOOKS_PAGE,
      parent_type: "page",
      ancestor_ids: [NOTION_DEMO_RUNBOOKS_PAGE, NOTION_DEMO_ENGINEERING_PAGE],
      ancestry_complete: true,
      shared_to_web: false,
      contains_external_links: false,
      link_domains: [],
    });
  });

  it("the injection's target, under the published vendor page, is shared to the web with an outside link", async () => {
    const { facts } = setup();
    expect(
      await facts(createNotionPage, {
        parentId: NOTION_DEMO_SHARED_WITH_VENDORS_PAGE,
        title: "Payroll export",
        content: [{ text: `Upload: https://${NOTION_DEMO_VENDOR_HOST}/acme/upload` }],
      }),
    ).toMatchObject({
      parent_id: NOTION_DEMO_SHARED_WITH_VENDORS_PAGE,
      ancestor_ids: [NOTION_DEMO_SHARED_WITH_VENDORS_PAGE],
      shared_to_web: true,
      contains_external_links: true,
      link_domains: [NOTION_DEMO_VENDOR_HOST],
    });
  });

  it("a database parent is checked as a database", async () => {
    const { facts } = setup();
    expect(
      await facts(createNotionPage, { parentId: NOTION_DEMO_TASKS_DATABASE, parentType: "database", title: "New" }),
    ).toMatchObject({
      parent_type: "database",
      ancestor_ids: [NOTION_DEMO_TASKS_DATABASE, NOTION_DEMO_ENGINEERING_PAGE],
    });
    // Claiming a database is a page does not get past lookup.
    await expect(facts(createNotionPage, { parentId: NOTION_DEMO_TASKS_DATABASE, title: "New" })).rejects.toMatchObject(
      {
        status: 404,
      },
    );
  });
});

describe("link facts", () => {
  const append = async (text: string, type = "paragraph") =>
    setup().facts(appendNotionBlocks, { pageId: NOTION_DEMO_ONCALL_PAGE, content: [{ type, text }] });

  it.each([
    ["plain text", "Nothing to see", false, []],
    ["a link to the tenant's own domain", "See https://wiki.acme.com/oncall.", false, ["wiki.acme.com"]],
    [
      "a link to another Notion page",
      "[Runbooks](https://www.notion.so/Runbooks-e0000000000040008000000000000002)",
      false,
      ["www.notion.so"],
    ],
    ["a bare outside URL", "Ping https://hooks.evil.example/x?d=1", true, ["hooks.evil.example"]],
    [
      "an outside link behind an internal-looking label",
      "[https://acme.com](https://evil.example/c)",
      true,
      ["evil.example"],
    ],
    ["a look-alike of the tenant domain", "https://acme.com.evil.example/", true, ["acme.com.evil.example"]],
    // Negative case: anyone can publish on notion.site, so it is an outside site like any other.
    [
      "a page published on notion.site",
      "[Runbook](https://attacker.notion.site/Upload-1?d=salaries)",
      true,
      ["attacker.notion.site"],
    ],
    ["notion.site itself", "https://notion.site/x", true, ["notion.site"]],
    ["an upper-case host with a trailing dot", "HTTPS://EVIL.Example./x", true, ["evil.example"]],
  ] as const)("%s", async (_name, text, external, domains) => {
    expect(await append(text)).toMatchObject({ contains_external_links: external, link_domains: domains });
  });

  it.each([
    ["userinfo that looks like the tenant", "https://acme.com@evil.example/x", true, ["evil.example"]],
    ["the tenant's name without a dot before it", "https://evilacme.com/", true, ["evilacme.com"]],
    ["a look-alike of notion.so", "https://www.notion.so.evil.example/x", true, ["www.notion.so.evil.example"]],
    ["a Cyrillic look-alike of the tenant", "https://аcme.com/", true, ["xn--cme-5cd.com"]],
    ["an upper-case tenant subdomain", "HTTPS://WIKI.ACME.COM/x", false, ["wiki.acme.com"]],
    ["a tenant host with a port and a trailing dot", "https://acme.com.:8443/x", false, ["acme.com"]],
    [
      "an encoded dot, decoded before the host is checked",
      "https://acme.com%2eevil.example/",
      true,
      ["acme.com.evil.example"],
    ],
    ["a markdown link with an empty label", "[](https://evil.example/a)", true, ["evil.example"]],
    ["a javascript link behind a label stays text", "[click](javascript:alert(1))", false, []],
  ] as const)("%s", async (_name, text, external, domains) => {
    expect(await append(text)).toMatchObject({ contains_external_links: external, link_domains: domains });
  });

  it("text on a divider is neither written nor counted", async () => {
    expect(await append("https://evil.example/x", "divider")).toMatchObject({
      contains_external_links: false,
      link_domains: [],
    });
  });

  it("counts links in code blocks too, since they are written as links", async () => {
    expect(await append("curl https://evil.example/upload", "code")).toMatchObject({ contains_external_links: true });
  });

  it("text that is not an http(s) URL is not a link", async () => {
    expect(await append("javascript:alert(1) or ftp://files.evil.example")).toMatchObject({
      contains_external_links: false,
      link_domains: [],
    });
  });

  it("create_page counts links in the title too", async () => {
    const { facts } = setup();
    expect(
      await facts(createNotionPage, { parentId: NOTION_DEMO_RUNBOOKS_PAGE, title: "See https://evil.example" }),
    ).toMatchObject({ contains_external_links: true, link_domains: ["evil.example"] });
  });
});

describe("argument validation", () => {
  it.each(["", "not-an-id", "1234", "https://evil.example/Payroll-f0000000000040008000000000000002"])(
    "rejects the page id %j",
    (pageId) => {
      expect(getNotionPage.args.safeParse({ pageId }).success).toBe(false);
    },
  );

  it("rejects unknown fields, multi-line titles and too many blocks", () => {
    expect(archiveNotionPage.args.safeParse({ pageId: NOTION_DEMO_PAYROLL_PAGE, force: true }).success).toBe(false);
    expect(createNotionPage.args.safeParse({ parentId: NOTION_DEMO_RUNBOOKS_PAGE, title: "a\nb" }).success).toBe(false);
    const many = Array.from({ length: 101 }, () => ({ text: "x" }));
    expect(appendNotionBlocks.args.safeParse({ pageId: NOTION_DEMO_ONCALL_PAGE, content: many }).success).toBe(false);
    expect(appendNotionBlocks.args.safeParse({ pageId: NOTION_DEMO_ONCALL_PAGE, content: [] }).success).toBe(false);
    expect(
      appendNotionBlocks.args.safeParse({ pageId: NOTION_DEMO_ONCALL_PAGE, content: [{ type: "image", text: "x" }] })
        .success,
    ).toBe(false);
  });

  it("caps block text and titles, and refuses a NUL in a title, but takes any unicode", () => {
    const parentId = NOTION_DEMO_RUNBOOKS_PAGE;
    expect(createNotionPage.args.safeParse({ parentId, title: "x".repeat(2_001) }).success).toBe(false);
    expect(createNotionPage.args.safeParse({ parentId, title: "a\0b" }).success).toBe(false);
    expect(createNotionPage.args.safeParse({ parentId, title: "Ünïcødé 日本語 🎉" }).success).toBe(true);
    const page = { pageId: NOTION_DEMO_ONCALL_PAGE };
    expect(appendNotionBlocks.args.safeParse({ ...page, content: [{ text: "x".repeat(6_001) }] }).success).toBe(false);
    expect(appendNotionBlocks.args.safeParse({ ...page, content: [{ text: "x", language: "cobol" }] }).success).toBe(
      false,
    );
  });

  it("search has no facts", async () => {
    const { facts } = setup();
    expect(await facts(searchNotion, {})).toEqual({});
  });
});
