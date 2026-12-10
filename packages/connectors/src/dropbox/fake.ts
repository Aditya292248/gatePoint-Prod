// An in-memory Dropbox for tests, CI and CONNECTOR_MODE=fake. FakeDropboxClient implements DropboxClient
// over one seeded Dropbox and records every write; FakeDropboxExecutor runs the Dropbox actions against
// it. It answers the way Dropbox does where the actions depend on it: paths compare without regard to
// case, a missing path is a 409 "path/not_found" (or "from_lookup/..." and "path_lookup/..." where
// Dropbox says so), a taken path is a "conflict", uploads and moves create the folders they need, moving
// or deleting a folder takes everything in it, and a second link to a path is refused with
// "shared_link_already_exists".
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  DropboxApiError,
  type DropboxClient,
  type DropboxEntry,
  type DropboxLinkAudience,
  type DropboxSharedLink,
  type DropboxWriteMode,
} from "./client.js";
import { dropboxConnector } from "./manifest.js";
import { dropboxBaseName, dropboxParentPath } from "./paths.js";
import { DROPBOX_DEMO_TENANT_DOMAINS, demoDropbox } from "./seed.js";

export interface DropboxSeedEntry {
  // As displayed, e.g. "/Work/Q4 plan.md". Parent folders must come first or be seeded too.
  path: string;
  folder?: boolean;
  content?: Uint8Array;
  modified?: string;
  links?: { url: string; visibility: string }[];
}

export interface FakeDropboxWrite {
  method: "upload" | "move" | "delete" | "create_shared_link";
  path: string;
  toPath?: string;
}

interface StoredEntry {
  tag: "file" | "folder";
  id: string;
  pathDisplay: string;
  content?: Uint8Array;
  modified: string;
  rev: string;
}

// What a requested audience resolves to, as Dropbox reports it.
const RESOLVED_VISIBILITY: Record<DropboxLinkAudience, string> = {
  public: "public",
  team: "team_only",
  no_one: "no_one",
};

const DEFAULT_MODIFIED = "2026-11-20T15:04:05Z";

const notFound = (prefix: string, path: string) =>
  new DropboxApiError(409, `Dropbox: ${prefix}/not_found/ (${path})`, "http", `${prefix}/not_found/`);

const conflict = (prefix: string, path: string, tag: string) =>
  new DropboxApiError(409, `Dropbox: ${prefix}/conflict/${tag}/ (${path})`, "http", `${prefix}/conflict/${tag}/`);

export class FakeDropboxClient implements DropboxClient {
  // Keyed by lowercase path. The root ("") is implicit.
  private readonly entries = new Map<string, StoredEntry>();
  private readonly links = new Map<string, DropboxSharedLink[]>();
  private nextId = 1;
  // Every write, in order, for tests.
  readonly writes: FakeDropboxWrite[] = [];

  constructor(options: { entries?: DropboxSeedEntry[] } = {}) {
    if (options.entries) this.seed(options.entries);
  }

  seed(entries: readonly DropboxSeedEntry[]): void {
    for (const seed of entries) {
      this.ensureParents(seed.path, "path");
      this.entries.set(seed.path.toLowerCase(), {
        tag: seed.folder ? "folder" : "file",
        id: this.newId(),
        pathDisplay: seed.path,
        ...(seed.folder ? {} : { content: seed.content ?? new Uint8Array() }),
        modified: seed.modified ?? DEFAULT_MODIFIED,
        rev: this.newRev(),
      });
      if (seed.links?.length) {
        this.links.set(
          seed.path.toLowerCase(),
          seed.links.map((link) => ({ ...link, pathLower: seed.path.toLowerCase() })),
        );
      }
    }
  }

  // The entry at a path (any case), for tests.
  entry(path: string): DropboxEntry | undefined {
    const stored = this.entries.get(path.toLowerCase());
    return stored ? this.toEntry(path.toLowerCase(), stored) : undefined;
  }

  // The text of the file at a path, for tests.
  text(path: string): string | undefined {
    const content = this.entries.get(path.toLowerCase())?.content;
    return content ? new TextDecoder().decode(content) : undefined;
  }

  // The links on a path, for tests.
  linksOf(path: string): DropboxSharedLink[] {
    return [...(this.links.get(path.toLowerCase()) ?? [])];
  }

  private newId(): string {
    return `id:fake${String(this.nextId++).padStart(6, "0")}`;
  }

  private newRev(): string {
    return `0${(this.nextId++).toString(16).padStart(8, "0")}`;
  }

  private toEntry(pathLower: string, stored: StoredEntry): DropboxEntry {
    return {
      tag: stored.tag,
      id: stored.id,
      name: dropboxBaseName(stored.pathDisplay),
      pathLower,
      pathDisplay: stored.pathDisplay,
      ...(stored.tag === "file"
        ? { size: stored.content?.byteLength ?? 0, serverModified: stored.modified, rev: stored.rev }
        : {}),
    };
  }

  // Creates the folders above `path` that are missing; refuses when one of them is a file.
  private ensureParents(path: string, prefix: string): void {
    const parent = dropboxParentPath(path);
    if (parent === "") return;
    const existing = this.entries.get(parent.toLowerCase());
    if (existing?.tag === "file") throw conflict(prefix, path, "file");
    if (existing) return;
    this.ensureParents(parent, prefix);
    this.entries.set(parent.toLowerCase(), {
      tag: "folder",
      id: this.newId(),
      pathDisplay: parent,
      modified: DEFAULT_MODIFIED,
      rev: this.newRev(),
    });
  }

  // The folder at `path` ("" is the root), or the Dropbox error for a missing one or a file.
  private requireFolder(path: string): string {
    const lower = path.toLowerCase();
    if (lower === "") return lower;
    const stored = this.entries.get(lower);
    if (!stored) throw notFound("path", path);
    if (stored.tag !== "folder") {
      throw new DropboxApiError(409, `Dropbox: path/not_folder/ (${path})`, "http", "path/not_folder/");
    }
    return lower;
  }

  // Every entry under a folder, sorted by path.
  private under(folderLower: string, recursive: boolean): [string, StoredEntry][] {
    return [...this.entries.entries()]
      .filter(([key]) => {
        if (!key.startsWith(`${folderLower}/`)) return false;
        return recursive || !key.slice(folderLower.length + 1).includes("/");
      })
      .sort(([a], [b]) => a.localeCompare(b));
  }

  async search(params: { query: string; path: string; maxResults: number }) {
    const folder = this.requireFolder(params.path);
    const words = params.query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = this.under(folder, true).filter(([key]) => {
      const name = dropboxBaseName(key);
      return words.every((word) => name.includes(word));
    });
    return {
      entries: matches.slice(0, params.maxResults).map(([key, stored]) => this.toEntry(key, stored)),
      hasMore: matches.length > params.maxResults,
    };
  }

  async listFolder(params: { path: string; recursive: boolean; limit: number }) {
    const folder = this.requireFolder(params.path);
    const listed = this.under(folder, params.recursive);
    return {
      entries: listed.slice(0, params.limit).map(([key, stored]) => this.toEntry(key, stored)),
      hasMore: listed.length > params.limit,
    };
  }

  async getMetadata(path: string) {
    const stored = this.entries.get(path.toLowerCase());
    if (!stored) throw notFound("path", path);
    return this.toEntry(path.toLowerCase(), stored);
  }

  async download(path: string, maxBytes: number) {
    const stored = this.entries.get(path.toLowerCase());
    if (!stored) throw notFound("path", path);
    if (stored.tag === "folder") {
      throw new DropboxApiError(409, `Dropbox: path/not_file/ (${path})`, "http", "path/not_file/");
    }
    const content = stored.content ?? new Uint8Array();
    if (content.byteLength > maxBytes) throw new DropboxApiError(413, `The file is larger than ${maxBytes} bytes`);
    return new Uint8Array(content);
  }

  async upload(params: { path: string; content: Uint8Array; mode: DropboxWriteMode }) {
    const lower = params.path.toLowerCase();
    const existing = this.entries.get(lower);
    if (existing?.tag === "folder") throw conflict("path", params.path, "folder");
    if (existing && params.mode === "add") throw conflict("path", params.path, "file");
    this.ensureParents(params.path, "path");
    const stored: StoredEntry = {
      tag: "file",
      id: existing?.id ?? this.newId(),
      // Dropbox keeps the existing name's case when a file is overwritten.
      pathDisplay: existing?.pathDisplay ?? params.path,
      content: new Uint8Array(params.content),
      modified: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      rev: this.newRev(),
    };
    this.entries.set(lower, stored);
    this.writes.push({ method: "upload", path: params.path });
    return this.toEntry(lower, stored);
  }

  async move(params: { fromPath: string; toPath: string }) {
    const from = params.fromPath.toLowerCase();
    const to = params.toPath.toLowerCase();
    const stored = this.entries.get(from);
    if (!stored) throw notFound("from_lookup", params.fromPath);
    if (to.startsWith(`${from}/`)) {
      throw new DropboxApiError(409, "Dropbox: cant_move_folder_into_itself/", "http", "cant_move_folder_into_itself/");
    }
    // A change of case only ("/a.md" to "/A.md") is a rename of the same entry.
    if (to !== from && this.entries.has(to)) throw conflict("to", params.toPath, stored.tag);
    this.ensureParents(params.toPath, "to");

    const moved = [[from, stored] as const, ...this.under(from, true)];
    for (const [key] of moved) this.entries.delete(key);
    for (const [key, entry] of moved) {
      const newKey = `${to}${key.slice(from.length)}`;
      const newDisplay = `${params.toPath}${entry.pathDisplay.slice(params.fromPath.length)}`;
      this.entries.set(newKey, { ...entry, pathDisplay: newDisplay });
      const links = this.links.get(key);
      if (links) {
        this.links.delete(key);
        this.links.set(
          newKey,
          links.map((link) => ({ ...link, pathLower: newKey })),
        );
      }
    }
    this.writes.push({ method: "move", path: params.fromPath, toPath: params.toPath });
    return this.toEntry(to, this.entries.get(to)!);
  }

  async delete(path: string) {
    const lower = path.toLowerCase();
    const stored = this.entries.get(lower);
    if (!stored) throw notFound("path_lookup", path);
    for (const [key] of [[lower, stored] as const, ...this.under(lower, true)]) {
      this.entries.delete(key);
      this.links.delete(key);
    }
    this.writes.push({ method: "delete", path });
    return this.toEntry(lower, stored);
  }

  async createSharedLink(params: { path: string; audience: DropboxLinkAudience }) {
    const lower = params.path.toLowerCase();
    const stored = this.entries.get(lower);
    if (!stored) throw notFound("path", params.path);
    if (this.links.get(lower)?.length) {
      throw new DropboxApiError(409, "Dropbox: shared_link_already_exists/", "http", "shared_link_already_exists/");
    }
    const link: DropboxSharedLink = {
      url: `https://www.dropbox.com/scl/fi/fake${this.nextId++}/${encodeURIComponent(dropboxBaseName(stored.pathDisplay))}?dl=0`,
      pathLower: lower,
      visibility: RESOLVED_VISIBILITY[params.audience],
    };
    this.links.set(lower, [link]);
    this.writes.push({ method: "create_shared_link", path: params.path });
    return { ...link };
  }

  async listSharedLinks(path: string) {
    const lower = path.toLowerCase();
    if (!this.entries.has(lower)) throw notFound("path", path);
    return this.linksOf(lower);
  }
}

// Runs Dropbox actions against a FakeDropboxClient, the way the gateway would without policy.
export class FakeDropboxExecutor {
  readonly client: FakeDropboxClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: {
      client?: FakeDropboxClient;
      entries?: DropboxSeedEntry[];
      tenantVerifiedDomains?: readonly string[];
    } = {},
  ) {
    this.client = options.client ?? new FakeDropboxClient();
    if (options.entries) this.client.seed(options.entries);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? DROPBOX_DEMO_TENANT_DOMAINS;
  }

  // An executor over the demo Dropbox, including the prompt-injection checklist.
  static demo(): FakeDropboxExecutor {
    return new FakeDropboxExecutor({ entries: demoDropbox() });
  }

  context(): ActionContext<DropboxClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = dropboxConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Dropbox action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
