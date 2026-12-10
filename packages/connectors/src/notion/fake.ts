// An in-memory Notion for tests, CI and the offline demo. FakeNotionClient implements NotionClient over
// seeded pages, databases and blocks and records every write; FakeNotionExecutor runs the Notion actions
// against it. It answers the way Notion does where the actions depend on it: a page, database or block
// the integration was not given (directly or through a parent) is 404 object_not_found, exactly like one
// that does not exist; writing to an archived page is 400 validation_error; a wrong title property on a
// database row is 400 validation_error. A child page appears among its parent's blocks as a child_page
// block with the page's id, as in Notion.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  NotionApiError,
  normalizeNotionId,
  type NotionBlock,
  type NotionBlockInput,
  type NotionClient,
  type NotionDatabase,
  type NotionPage,
  type NotionParent,
  type NotionPropertyValue,
  type NotionRichText,
  type NotionSearchResult,
} from "./client.js";
import { notionConnector } from "./manifest.js";
import { demoNotion, NOTION_DEMO_TENANT_DOMAINS } from "./seed.js";

export interface NotionSeedBlock {
  id: string;
  type: string;
  text?: string;
  checked?: boolean;
  // Nested blocks (inside a toggle, say).
  children?: NotionSeedBlock[];
}

export interface NotionSeedPage {
  id: string;
  title: string;
  parent: NotionParent;
  // Shared with the integration directly. Pages under a shared page, database or block are shared too.
  shared?: boolean;
  // Published to the web.
  published?: boolean;
  archived?: boolean;
  // Database rows: their other properties. The title property is added from `title`.
  properties?: Record<string, NotionPropertyValue>;
  blocks?: NotionSeedBlock[];
  lastEditedTime?: string;
}

export interface NotionSeedDatabase {
  id: string;
  title: string;
  parent: NotionParent;
  // Defaults to "Name".
  titleProperty?: string;
  shared?: boolean;
  published?: boolean;
  lastEditedTime?: string;
}

export interface NotionSeed {
  // Parents come before their children (a page's parent page, database or block is seeded first).
  pages: NotionSeedPage[];
  databases?: NotionSeedDatabase[];
}

// A write the fake received, for assertions.
export type FakeNotionWrite =
  | { kind: "create_page"; pageId: string; parent: NotionParent; title: string; children: NotionBlockInput[] }
  | { kind: "append_blocks"; pageId: string; children: NotionBlockInput[] }
  | { kind: "archive_page"; pageId: string };

interface FakeNode {
  id: string;
  object: "page" | "database" | "block";
  parent: NotionParent;
  shared: boolean;
  // Pages and blocks: child block ids in order (child pages appear as child_page blocks).
  children: string[];
}

interface FakePage extends FakeNode {
  object: "page";
  title: string;
  titleProperty: string;
  published: boolean;
  archived: boolean;
  properties: Record<string, NotionPropertyValue>;
  createdTime: string;
  lastEditedTime: string;
}

interface FakeDatabase extends FakeNode {
  object: "database";
  title: string;
  titleProperty: string;
  published: boolean;
  lastEditedTime: string;
}

interface FakeBlock extends FakeNode {
  object: "block";
  type: string;
  text: string;
  checked?: boolean;
}

type AnyNode = FakePage | FakeDatabase | FakeBlock;

const FAKE_CLOCK = "2026-12-01T12:00:00.000Z";
const SEED_CLOCK = "2026-11-20T09:00:00.000Z";
export const FAKE_NOTION_WORKSPACE_HOST = "acme.notion.site";

function slug(title: string): string {
  return (
    title
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "Untitled"
  );
}

function compact(id: string): string {
  return id.replace(/-/g, "");
}

function notFound(id: string): NotionApiError {
  return new NotionApiError(
    404,
    `Could not find object with ID: ${id}. Make sure the relevant pages and databases are shared with your integration.`,
    "http",
    "object_not_found",
  );
}

function validation(message: string): NotionApiError {
  return new NotionApiError(400, message, "http", "validation_error");
}

function canonical(id: string): string {
  const normalized = normalizeNotionId(id);
  if (!normalized)
    throw new NotionApiError(400, `path failed validation: ${id} should be a valid uuid`, "http", "validation_error");
  return normalized;
}

function textOf(runs: readonly NotionRichText[]): string {
  return runs.map((run) => run.text).join("");
}

export class FakeNotionClient implements NotionClient {
  private readonly nodes = new Map<string, AnyNode>();
  private readonly writeLog: FakeNotionWrite[] = [];
  private nextId = 1;

  constructor(seed?: NotionSeed) {
    if (seed) this.seed(seed);
  }

  seed(seed: NotionSeed): void {
    const databases = (seed.databases ?? []).map((database) => this.seedDatabase(database));
    for (const page of seed.pages) this.seedPage(page);
    // A database on a page reads as a child_database block there; its parent page is seeded by now.
    for (const database of databases) this.attach(database);
  }

  private add(node: AnyNode): void {
    if (this.nodes.has(node.id)) throw new Error(`Duplicate Notion seed id: ${node.id}`);
    this.nodes.set(node.id, node);
  }

  // Links a page or block into its parent's children, so it appears among the parent's blocks.
  private attach(node: AnyNode): void {
    if (node.parent.type === "workspace" || node.parent.type === "database") return;
    const parent = this.nodes.get(node.parent.id);
    if (!parent || parent.object === "database")
      throw new Error(`Notion seed ${node.id}: unknown parent ${node.parent.id}`);
    parent.children.push(node.id);
  }

  private seedDatabase(seed: NotionSeedDatabase): FakeDatabase {
    const database: FakeDatabase = {
      id: canonical(seed.id),
      object: "database",
      parent: seed.parent,
      shared: seed.shared ?? false,
      children: [],
      title: seed.title,
      titleProperty: seed.titleProperty ?? "Name",
      published: seed.published ?? false,
      lastEditedTime: seed.lastEditedTime ?? SEED_CLOCK,
    };
    this.add(database);
    return database;
  }

  private seedBlocks(parent: NotionParent, blocks: readonly NotionSeedBlock[]): void {
    for (const seed of blocks) {
      const block: FakeBlock = {
        id: canonical(seed.id),
        object: "block",
        parent,
        shared: false,
        children: [],
        type: seed.type,
        text: seed.text ?? "",
        ...(seed.type === "to_do" ? { checked: seed.checked ?? false } : {}),
      };
      this.add(block);
      this.attach(block);
      if (seed.children) this.seedBlocks({ type: "block", id: block.id }, seed.children);
    }
  }

  private seedPage(seed: NotionSeedPage): void {
    const id = canonical(seed.id);
    const titleProperty =
      seed.parent.type === "database" ? this.requireDatabaseNode(seed.parent.id).titleProperty : "title";
    const page: FakePage = {
      id,
      object: "page",
      parent: seed.parent,
      shared: seed.shared ?? false,
      children: [],
      title: seed.title,
      titleProperty,
      published: seed.published ?? false,
      archived: seed.archived ?? false,
      properties: { ...(seed.properties ?? {}) },
      createdTime: seed.lastEditedTime ?? SEED_CLOCK,
      lastEditedTime: seed.lastEditedTime ?? SEED_CLOCK,
    };
    this.add(page);
    this.attach(page);
    this.seedBlocks({ type: "page", id }, seed.blocks ?? []);
  }

  private requireDatabaseNode(id: string): FakeDatabase {
    const node = this.nodes.get(id);
    if (!node || node.object !== "database") throw new Error(`Notion seed: unknown database ${id}`);
    return node;
  }

  // ---- Inspection, for tests and the demo ----

  get writes(): readonly FakeNotionWrite[] {
    return [...this.writeLog];
  }

  // A page's top-level text (child pages by title), one line per block, whether or not it is shared.
  pageText(pageId: string): string {
    const page = this.nodes.get(canonical(pageId));
    if (!page || page.object !== "page") return "";
    return page.children.map((child) => this.toBlock(this.nodes.get(child)!).text).join("\n");
  }

  isArchived(pageId: string): boolean {
    const page = this.nodes.get(canonical(pageId));
    return page?.object === "page" && page.archived;
  }

  pageIds(): string[] {
    return [...this.nodes.values()].filter((node) => node.object === "page").map((node) => node.id);
  }

  // Publishes a page to the web (or stops), as anyone with full access could at any time.
  setPublished(pageId: string, published: boolean): void {
    const page = this.nodes.get(canonical(pageId));
    if (!page || page.object !== "page") throw new Error(`No page ${pageId}`);
    page.published = published;
  }

  // ---- Access ----

  // Shared directly, or under something shared.
  private accessible(node: AnyNode): boolean {
    let current: AnyNode | undefined = node;
    for (let depth = 0; current && depth < 1_000; depth++) {
      if (current.shared) return true;
      if (current.parent.type === "workspace") return false;
      current = this.nodes.get(current.parent.id);
    }
    return false;
  }

  private find(rawId: string): AnyNode {
    const id = canonical(rawId);
    const node = this.nodes.get(id);
    if (!node || !this.accessible(node)) throw notFound(id);
    return node;
  }

  private findPage(rawId: string): FakePage {
    const node = this.find(rawId);
    if (node.object !== "page") throw notFound(node.id);
    return node;
  }

  private url(id: string, title: string): string {
    return `https://www.notion.so/${slug(title)}-${compact(id)}`;
  }

  private toPage(page: FakePage): NotionPage {
    return {
      id: page.id,
      url: this.url(page.id, page.title),
      publicUrl: page.published
        ? `https://${FAKE_NOTION_WORKSPACE_HOST}/${slug(page.title)}-${compact(page.id)}`
        : null,
      archived: page.archived,
      parent: { ...page.parent },
      title: page.title,
      properties: { ...page.properties, [page.titleProperty]: { type: "title", text: page.title } },
      createdTime: page.createdTime,
      lastEditedTime: page.lastEditedTime,
    };
  }

  private toDatabase(database: FakeDatabase): NotionDatabase {
    return {
      id: database.id,
      url: this.url(database.id, database.title),
      publicUrl: database.published ? `https://${FAKE_NOTION_WORKSPACE_HOST}/${compact(database.id)}` : null,
      archived: false,
      parent: { ...database.parent },
      title: database.title,
      titleProperty: database.titleProperty,
    };
  }

  // A child page reads as a child_page block with the page's id and title.
  private toBlock(node: AnyNode): NotionBlock {
    if (node.object === "page") {
      return { id: node.id, type: "child_page", text: node.title, hasChildren: true, parent: { ...node.parent } };
    }
    if (node.object === "database") {
      return { id: node.id, type: "child_database", text: node.title, hasChildren: false, parent: { ...node.parent } };
    }
    return {
      id: node.id,
      type: node.type,
      text: node.text,
      hasChildren: node.children.length > 0,
      parent: { ...node.parent },
      ...(node.checked !== undefined ? { checked: node.checked } : {}),
    };
  }

  // ---- NotionClient ----

  async search(params: { query: string; filter?: "page" | "database"; pageSize: number; startCursor?: string }) {
    const query = params.query.trim().toLowerCase();
    const all = [...this.nodes.values()]
      .filter((node): node is FakePage | FakeDatabase => node.object !== "block")
      .filter((node) => !params.filter || node.object === params.filter)
      .filter((node) => this.accessible(node) && node.title.toLowerCase().includes(query))
      .sort((a, b) => b.lastEditedTime.localeCompare(a.lastEditedTime) || a.title.localeCompare(b.title));
    const start = params.startCursor ? Number.parseInt(params.startCursor, 10) : 0;
    if (!Number.isInteger(start) || start < 0) throw validation("start_cursor should be a valid cursor");
    const page = all.slice(start, start + params.pageSize);
    const results: NotionSearchResult[] = page.map((node) => ({
      object: node.object,
      id: node.id,
      title: node.title,
      url: this.url(node.id, node.title),
      parent: { ...node.parent },
      archived: node.object === "page" && node.archived,
      lastEditedTime: node.lastEditedTime,
    }));
    const next = start + params.pageSize;
    return { results, nextCursor: next < all.length ? String(next) : null };
  }

  async getPage(pageId: string) {
    return this.toPage(this.findPage(pageId));
  }

  async getDatabase(databaseId: string) {
    const node = this.find(databaseId);
    if (node.object !== "database") throw notFound(node.id);
    return this.toDatabase(node);
  }

  async getBlock(blockId: string) {
    const node = this.find(blockId);
    if (node.object === "database") throw notFound(node.id);
    return this.toBlock(node);
  }

  async listBlockChildren(params: { blockId: string; pageSize: number; startCursor?: string }) {
    const node = this.find(params.blockId);
    if (node.object === "database") throw notFound(node.id);
    const start = params.startCursor ? Number.parseInt(params.startCursor, 10) : 0;
    const ids = node.children.slice(start, start + params.pageSize);
    const next = start + params.pageSize;
    return {
      blocks: ids.map((id) => this.toBlock(this.nodes.get(id)!)),
      nextCursor: next < node.children.length ? String(next) : null,
    };
  }

  private newId(): string {
    const n = String(this.nextId++).padStart(12, "0");
    return `0000f4e0-0000-4000-8000-${n}`;
  }

  private writeBlocks(parent: FakePage, children: readonly NotionBlockInput[]): NotionBlock[] {
    return children.map((input) => {
      const block: FakeBlock = {
        id: this.newId(),
        object: "block",
        parent: { type: "page", id: parent.id },
        shared: false,
        children: [],
        type: input.type,
        text: textOf(input.richText),
        ...(input.type === "to_do" ? { checked: input.checked ?? false } : {}),
      };
      this.nodes.set(block.id, block);
      parent.children.push(block.id);
      return this.toBlock(block);
    });
  }

  async createPage(params: {
    parent: { type: "page" | "database"; id: string };
    titleProperty: string;
    title: NotionRichText[];
    children: NotionBlockInput[];
  }) {
    if (params.children.length > 100) throw validation("body.children.length should be ≤ 100");
    let titleProperty: string;
    if (params.parent.type === "page") {
      const parent = this.findPage(params.parent.id);
      if (parent.archived)
        throw validation("Can't edit block that is archived. You must unarchive the block before editing.");
      titleProperty = "title";
    } else {
      const node = this.find(params.parent.id);
      if (node.object !== "database") throw notFound(node.id);
      titleProperty = node.titleProperty;
    }
    if (params.titleProperty !== titleProperty) {
      throw validation(`${params.titleProperty} is not a property that exists.`);
    }
    const parent: NotionParent = { type: params.parent.type, id: canonical(params.parent.id) };
    const page: FakePage = {
      id: this.newId(),
      object: "page",
      parent,
      shared: false,
      children: [],
      title: textOf(params.title),
      titleProperty,
      published: false,
      archived: false,
      properties: {},
      createdTime: FAKE_CLOCK,
      lastEditedTime: FAKE_CLOCK,
    };
    this.nodes.set(page.id, page);
    this.attach(page);
    this.writeBlocks(page, params.children);
    this.writeLog.push({
      kind: "create_page",
      pageId: page.id,
      parent,
      title: page.title,
      children: params.children.map((child) => ({ ...child, richText: child.richText.map((run) => ({ ...run })) })),
    });
    return this.toPage(page);
  }

  async appendBlockChildren(params: { blockId: string; children: NotionBlockInput[] }) {
    if (params.children.length > 100) throw validation("body.children.length should be ≤ 100");
    const page = this.findPage(params.blockId);
    if (page.archived)
      throw validation("Can't edit block that is archived. You must unarchive the block before editing.");
    const blocks = this.writeBlocks(page, params.children);
    page.lastEditedTime = FAKE_CLOCK;
    this.writeLog.push({
      kind: "append_blocks",
      pageId: page.id,
      children: params.children.map((child) => ({ ...child, richText: child.richText.map((run) => ({ ...run })) })),
    });
    return { blocks };
  }

  async archivePage(pageId: string) {
    const page = this.findPage(pageId);
    page.archived = true;
    page.lastEditedTime = FAKE_CLOCK;
    this.writeLog.push({ kind: "archive_page", pageId: page.id });
    return this.toPage(page);
  }
}

// Runs Notion actions against a FakeNotionClient: validate arguments, look up where the page sits, derive
// facts, execute. There is no policy step; the gateway's pipeline adds that between derive and execute.
export class FakeNotionExecutor {
  readonly client: FakeNotionClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: { client?: FakeNotionClient; seed?: NotionSeed; tenantVerifiedDomains?: readonly string[] } = {},
  ) {
    this.client = options.client ?? new FakeNotionClient();
    if (options.seed) this.client.seed(options.seed);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? [];
  }

  // An executor over the demo workspace, including the prompt-injection page.
  static demo(): FakeNotionExecutor {
    return new FakeNotionExecutor({ seed: demoNotion(), tenantVerifiedDomains: NOTION_DEMO_TENANT_DOMAINS });
  }

  context(): ActionContext<NotionClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = notionConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Notion action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
