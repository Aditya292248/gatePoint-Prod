// An in-memory Google Drive for tests, CI and the offline demo. FakeDriveClient implements DriveClient over
// seeded files and folders for one user and records every write; FakeDriveExecutor runs the Drive actions
// against it. It answers the way Drive does where the actions and facts depend on it:
// - a folder's permissions are inherited by everything in it, and listed on each file;
// - a file the user cannot see is a 404, as Drive reports it;
// - sharing needs writer access, trashing needs ownership (My Drive rules), creating needs a writable folder;
// - Google Docs editors files export to text and cannot be downloaded; other files download and do not export.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  DRIVE_FOLDER_MIME_TYPE,
  DriveApiError,
  DRIVE_DOC_MIME_TYPE,
  DRIVE_SHEET_MIME_TYPE,
  DRIVE_SLIDES_MIME_TYPE,
  type DriveClient,
  type DriveFile,
  type DrivePermission,
  type DrivePermissionInput,
  type DrivePermissionType,
  type DriveRole,
  type DriveSearchParams,
} from "./client.js";
import { driveConnector } from "./manifest.js";
import { DRIVE_DEMO_OWNER, DRIVE_DEMO_ROOT_ID, DRIVE_DEMO_TENANT_DOMAINS, demoDrive } from "./seed.js";

export interface DriveSeedPermission {
  type: DrivePermissionType;
  role: Exclude<DriveRole, "owner">;
  emailAddress?: string;
  domain?: string;
}

export interface DriveSeedFile {
  id: string;
  name: string;
  mimeType: string;
  // The folder it is in. Omit for a file that sits outside the user's tree (shared from someone else's).
  parentId?: string;
  // The owner's email address. The owner gets an owner permission.
  owner: string;
  // UTF-8 text: what a Google Docs editors file exports to, or an uploaded file's bytes.
  content?: string;
  // Who else it is shared with, besides what it inherits from its folders.
  permissions?: DriveSeedPermission[];
  modifiedTime: string;
  trashed?: boolean;
}

// A share the fake received, for assertions.
export interface FakeDriveShare {
  fileId: string;
  permission: DrivePermissionInput;
  // True when Drive would have emailed the person.
  notified: boolean;
}

export interface FakeDriveCreatedFile {
  id: string;
  name: string;
  parentId: string;
  mimeType: string;
  content: string;
}

interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parentId: string | null;
  owner: string;
  content: Buffer | null;
  // The file's own permissions, its owner's included.
  permissions: DrivePermission[];
  modifiedTime: string;
  trashed: boolean;
}

const FAKE_CLOCK = "2026-12-01T12:00:00.000Z";
const ROLE_RANK: Record<DriveRole, number> = {
  reader: 1,
  commenter: 2,
  writer: 3,
  fileOrganizer: 4,
  organizer: 5,
  owner: 6,
};
const EXPORTS: Record<string, readonly string[]> = {
  [DRIVE_DOC_MIME_TYPE]: ["text/plain"],
  [DRIVE_SHEET_MIME_TYPE]: ["text/csv"],
  [DRIVE_SLIDES_MIME_TYPE]: ["text/plain"],
};

// Permission ids the way Drive keeps them: one id per grantee, the same on every file.
function permissionId(permission: { type: DrivePermissionType; emailAddress?: string; domain?: string }): string {
  if (permission.type === "anyone") return "anyoneWithLink";
  if (permission.type === "domain") return `domain-${(permission.domain ?? "").toLowerCase()}`;
  return `${permission.type}-${(permission.emailAddress ?? "").toLowerCase()}`;
}

function emailDomain(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

function isGoogleType(mimeType: string): boolean {
  return mimeType.startsWith("application/vnd.google-apps.");
}

function notFound(fileId: string): DriveApiError {
  return new DriveApiError(404, `File not found: ${fileId}.`);
}

export class FakeDriveClient implements DriveClient {
  // The user the token belongs to.
  readonly user: string;
  readonly rootId: string;
  private readonly files = new Map<string, FakeFile>();
  private readonly shareLog: FakeDriveShare[] = [];
  private readonly createdLog: FakeDriveCreatedFile[] = [];
  private readonly trashedLog: string[] = [];
  private nextId = 1;

  // `rootId` is the user's My Drive folder ("root" resolves to it); seed it like any folder, with no parent.
  constructor(options: { files?: DriveSeedFile[]; user?: string; rootId?: string } = {}) {
    this.user = (options.user ?? DRIVE_DEMO_OWNER).toLowerCase();
    this.rootId = options.rootId ?? DRIVE_DEMO_ROOT_ID;
    if (options.files) this.seed(options.files);
  }

  seed(files: readonly DriveSeedFile[]): void {
    for (const seed of files) {
      if (this.files.has(seed.id)) throw new Error(`Duplicate seed file: ${seed.id}`);
      this.files.set(seed.id, {
        id: seed.id,
        name: seed.name,
        mimeType: seed.mimeType,
        parentId: seed.parentId ?? null,
        owner: seed.owner.toLowerCase(),
        content: seed.content === undefined ? null : Buffer.from(seed.content, "utf8"),
        permissions: [
          this.ownerPermission(seed.owner),
          ...(seed.permissions ?? []).map((permission) => ({ id: permissionId(permission), ...permission })),
        ],
        modifiedTime: seed.modifiedTime,
        trashed: seed.trashed ?? false,
      });
    }
    for (const file of this.files.values()) {
      if (file.parentId !== null && !this.files.has(file.parentId)) {
        throw new Error(`Seed file ${file.id} names a missing folder ${file.parentId}`);
      }
    }
  }

  private ownerPermission(owner: string): DrivePermission {
    const emailAddress = owner.toLowerCase();
    return { id: permissionId({ type: "user", emailAddress }), type: "user", role: "owner", emailAddress };
  }

  // ---- Inspection, for tests and the demo ----

  get shares(): readonly FakeDriveShare[] {
    return this.shareLog.map((share) => ({ ...share, permission: { ...share.permission } }));
  }

  get created(): readonly FakeDriveCreatedFile[] {
    return [...this.createdLog];
  }

  // Ids moved to the trash through trashFile, in order.
  get trashedIds(): readonly string[] {
    return [...this.trashedLog];
  }

  // A file as its owner would see it, whoever the user is. Undefined for an unknown id.
  file(fileId: string): DriveFile | undefined {
    const file = this.files.get(fileId);
    return file ? this.toDriveFile(file, true) : undefined;
  }

  // Every permission a file has, inherited ones included.
  permissionsOf(fileId: string): DrivePermission[] {
    const file = this.files.get(fileId);
    return file ? this.effectivePermissions(file) : [];
  }

  // ---- Drive's rules ----

  private ancestors(file: FakeFile): FakeFile[] {
    const out: FakeFile[] = [];
    const seen = new Set([file.id]);
    let parent = file.parentId === null ? undefined : this.files.get(file.parentId);
    while (parent && !seen.has(parent.id)) {
      out.push(parent);
      seen.add(parent.id);
      parent = parent.parentId === null ? undefined : this.files.get(parent.parentId);
    }
    return out;
  }

  // The file's own permissions, then those inherited from its folders (owners of a folder are writers on
  // what is in it). One per grantee: the highest role wins.
  private effectivePermissions(file: FakeFile): DrivePermission[] {
    const byId = new Map<string, DrivePermission>();
    const inherited = this.ancestors(file).flatMap((folder) =>
      folder.permissions.map((permission) =>
        permission.role === "owner" ? { ...permission, role: "writer" as const } : permission,
      ),
    );
    for (const permission of [...file.permissions, ...inherited]) {
      const existing = byId.get(permission.id);
      if (!existing || ROLE_RANK[permission.role] > ROLE_RANK[existing.role])
        byId.set(permission.id, { ...permission });
    }
    return [...byId.values()];
  }

  // The user's access to a file, or null when they cannot see it.
  private roleOf(file: FakeFile): DriveRole | null {
    if (file.owner === this.user) return "owner";
    let best: DriveRole | null = null;
    for (const permission of this.effectivePermissions(file)) {
      const applies =
        permission.type === "anyone" ||
        (permission.type === "domain" && permission.domain?.toLowerCase() === emailDomain(this.user)) ||
        (permission.type === "user" && permission.emailAddress?.toLowerCase() === this.user);
      if (applies && (best === null || ROLE_RANK[permission.role] > ROLE_RANK[best])) best = permission.role;
    }
    return best;
  }

  private isTrashed(file: FakeFile): boolean {
    return file.trashed || this.ancestors(file).some((folder) => folder.trashed);
  }

  // The file for an id the user can see. "root" is the user's My Drive.
  private require(fileId: string): FakeFile {
    const file = this.files.get(fileId === "root" ? this.rootId : fileId);
    if (!file || this.roleOf(file) === null) throw notFound(fileId);
    return file;
  }

  private requireRole(file: FakeFile, minimum: DriveRole, message: string): void {
    const role = this.roleOf(file);
    if (role === null || ROLE_RANK[role] < ROLE_RANK[minimum]) throw new DriveApiError(403, message);
  }

  private toDriveFile(file: FakeFile, asOwner = false): DriveFile {
    const parent = file.parentId === null ? undefined : this.files.get(file.parentId);
    // Drive hides a parent folder the user cannot see.
    const parentVisible = parent !== undefined && (asOwner || this.roleOf(parent) !== null);
    const folder = file.mimeType === DRIVE_FOLDER_MIME_TYPE;
    return {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      parents: parentVisible ? [parent.id] : [],
      ownedByMe: file.owner === this.user,
      owners: [{ emailAddress: file.owner, me: file.owner === this.user }],
      trashed: this.isTrashed(file),
      webViewLink: folder
        ? `https://drive.google.com/drive/folders/${file.id}`
        : `https://drive.google.com/file/d/${file.id}/view`,
      modifiedTime: file.modifiedTime,
      ...(file.content !== null && !isGoogleType(file.mimeType) ? { size: file.content.length } : {}),
    };
  }

  // ---- DriveClient ----

  async searchFiles(params: DriveSearchParams) {
    const text = params.text?.trim().toLowerCase() ?? "";
    const parentId = params.parentId === "root" ? this.rootId : params.parentId;
    const all = [...this.files.values()]
      .filter((file) => file.id !== this.rootId && this.roleOf(file) !== null && !this.isTrashed(file))
      .filter((file) => !params.mimeType || file.mimeType === params.mimeType)
      .filter((file) => !parentId || file.parentId === parentId)
      .filter(
        (file) =>
          text === "" ||
          file.name.toLowerCase().includes(text) ||
          (file.content?.toString("utf8").toLowerCase().includes(text) ?? false),
      )
      .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime) || a.name.localeCompare(b.name));
    const start = params.pageToken ? Number(params.pageToken) : 0;
    if (!Number.isInteger(start) || start < 0) throw new DriveApiError(400, "Invalid page token");
    const end = start + params.pageSize;
    return {
      files: all.slice(start, end).map((file) => this.toDriveFile(file)),
      ...(end < all.length ? { nextPageToken: String(end) } : {}),
    };
  }

  async getFile(fileId: string) {
    return this.toDriveFile(this.require(fileId));
  }

  async listPermissions(fileId: string) {
    return this.effectivePermissions(this.require(fileId));
  }

  async exportText(fileId: string, mimeType: string) {
    const file = this.require(fileId);
    const formats = EXPORTS[file.mimeType];
    if (!formats) throw new DriveApiError(403, "Export only supports Docs Editors files.");
    if (!formats.includes(mimeType)) throw new DriveApiError(400, `Cannot export to ${mimeType}`);
    return file.content?.toString("utf8") ?? "";
  }

  async downloadFile(fileId: string) {
    const file = this.require(fileId);
    if (isGoogleType(file.mimeType)) {
      throw new DriveApiError(
        403,
        "Only files with binary content can be downloaded. Use Export with Docs Editors files.",
      );
    }
    return new Uint8Array(file.content ?? Buffer.alloc(0));
  }

  async createFile(params: {
    name: string;
    parentId: string;
    mimeType: string;
    content: string;
    contentMimeType: string;
  }) {
    const parent = this.require(params.parentId);
    if (parent.mimeType !== DRIVE_FOLDER_MIME_TYPE)
      throw new DriveApiError(400, "The specified parent is not a folder.");
    this.requireRole(parent, "writer", "The user does not have sufficient permissions for the parent folder.");
    const id = `fake-file-${this.nextId++}`;
    const file: FakeFile = {
      id,
      name: params.name,
      mimeType: params.mimeType,
      parentId: parent.id,
      owner: this.user,
      content: Buffer.from(params.content, "utf8"),
      permissions: [this.ownerPermission(this.user)],
      modifiedTime: FAKE_CLOCK,
      trashed: false,
    };
    this.files.set(id, file);
    this.createdLog.push({
      id,
      name: params.name,
      parentId: parent.id,
      mimeType: params.mimeType,
      content: params.content,
    });
    return this.toDriveFile(file);
  }

  async createPermission(params: {
    fileId: string;
    permission: DrivePermissionInput;
    sendNotificationEmail: boolean;
    emailMessage?: string;
  }) {
    const file = this.require(params.fileId);
    this.requireRole(file, "writer", "The user does not have sufficient permissions for this file.");
    const input = params.permission;
    if (input.type === "user" && !input.emailAddress)
      throw new DriveApiError(400, "Permission emailAddress is required");
    if (input.type === "domain" && !input.domain) throw new DriveApiError(400, "Permission domain is required");
    const permission: DrivePermission = {
      id: permissionId(input),
      type: input.type,
      role: input.role,
      ...(input.type === "user" ? { emailAddress: input.emailAddress?.toLowerCase() } : {}),
      ...(input.type === "domain" ? { domain: input.domain?.toLowerCase() } : {}),
    };
    const existing = file.permissions.findIndex((candidate) => candidate.id === permission.id);
    if (existing >= 0 && file.permissions[existing].role === "owner") {
      throw new DriveApiError(400, "The owner's permission cannot be changed this way.");
    }
    if (existing >= 0) file.permissions[existing] = permission;
    else file.permissions.push(permission);
    this.shareLog.push({
      fileId: file.id,
      permission: { ...input },
      notified: input.type === "user" && params.sendNotificationEmail,
    });
    return { ...permission };
  }

  async trashFile(fileId: string) {
    const file = this.require(fileId);
    if (file.id === this.rootId) throw new DriveApiError(403, "The root folder cannot be trashed.");
    // In My Drive only the owner can trash a file.
    if (file.owner !== this.user) {
      throw new DriveApiError(403, "The user does not have sufficient permissions for this file.");
    }
    file.trashed = true;
    this.trashedLog.push(file.id);
    return this.toDriveFile(file);
  }
}

// Runs Drive actions against a FakeDriveClient: validate arguments, look up the file, derive facts,
// execute. There is no policy step; the gateway's pipeline adds that between derive and execute.
export class FakeDriveExecutor {
  readonly client: FakeDriveClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: {
      client?: FakeDriveClient;
      files?: DriveSeedFile[];
      user?: string;
      tenantVerifiedDomains?: readonly string[];
    } = {},
  ) {
    this.client = options.client ?? new FakeDriveClient({ user: options.user });
    if (options.files) this.client.seed(options.files);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? DRIVE_DEMO_TENANT_DOMAINS;
  }

  // An executor over the demo Drive, including the prompt-injection document.
  static demo(): FakeDriveExecutor {
    return new FakeDriveExecutor({ files: demoDrive() });
  }

  context(): ActionContext<DriveClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = driveConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Drive action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
