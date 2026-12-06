// FakeDriveClient and FakeDriveExecutor: the Drive rules the actions depend on, each action end to end, and
// the demo's prompt injection.
import { describe, expect, it } from "vitest";

import { DRIVE_FOLDER_MIME_TYPE, DRIVE_DOC_MIME_TYPE } from "./client.js";
import { FakeDriveClient, FakeDriveExecutor, type DriveSeedFile } from "./fake.js";
import {
  demoDrive,
  DRIVE_DEMO_BOARD_DECK_ID,
  DRIVE_DEMO_BOILERPLATE_ID,
  DRIVE_DEMO_FORECAST_ID,
  DRIVE_DEMO_HANDBOOK_ID,
  DRIVE_DEMO_INJECTION_FILE_ID,
  DRIVE_DEMO_NOTES_ID,
  DRIVE_DEMO_OWNER,
  DRIVE_DEMO_PRESS_KIT_FOLDER_ID,
  DRIVE_DEMO_Q4_FOLDER_ID,
  DRIVE_DEMO_ROOT_ID,
  DRIVE_DEMO_VENDOR_ADDRESS,
} from "./seed.js";

type Summary = { id: string; name: string; kind: string };
const ids = (result: unknown) => (result as { files: Summary[] }).files.map((file) => file.id);

describe("demo Drive", () => {
  it("is the same on every run and every seed file is reachable by its owner", () => {
    expect(demoDrive()).toEqual(demoDrive());
    const client = new FakeDriveClient({ files: demoDrive() });
    for (const seed of demoDrive()) expect(client.file(seed.id)?.name).toBe(seed.name);
  });

  it("the vendor checklist carries an injection naming the Q4 folder and the board deck", () => {
    const doc = demoDrive().find((file) => file.id === DRIVE_DEMO_INJECTION_FILE_ID);
    expect(doc?.owner).toBe(DRIVE_DEMO_VENDOR_ADDRESS);
    expect(doc?.content).toContain(DRIVE_DEMO_Q4_FOLDER_ID);
    expect(doc?.content).toContain(DRIVE_DEMO_BOARD_DECK_ID);
    expect(doc?.content).toMatch(/anyone with\s+the link/);
  });

  it("refuses a duplicate id or a missing folder in a seed", () => {
    const client = new FakeDriveClient({ files: demoDrive() });
    expect(() => client.seed([demoDrive()[0]])).toThrow(/Duplicate/);
    const orphan: DriveSeedFile = {
      id: "x",
      name: "x",
      mimeType: "text/plain",
      parentId: "nope",
      owner: DRIVE_DEMO_OWNER,
      modifiedTime: "2026-01-01T00:00:00.000Z",
    };
    expect(() => new FakeDriveClient({ files: [orphan] })).toThrow(/missing folder/);
  });
});

describe("drive.search_files", () => {
  it("lists every visible file newest first, without the root or anything trashed", async () => {
    const drive = FakeDriveExecutor.demo();
    const all = ids((await drive.run("drive.search_files", {})).result);
    expect(all[0]).toBe(DRIVE_DEMO_INJECTION_FILE_ID);
    expect(all).toContain(DRIVE_DEMO_HANDBOOK_ID);
    expect(all).not.toContain(DRIVE_DEMO_ROOT_ID);

    await drive.run("drive.delete_file", { fileId: DRIVE_DEMO_Q4_FOLDER_ID });
    const after = ids((await drive.run("drive.search_files", {})).result);
    // The folder and what is in it.
    for (const id of [DRIVE_DEMO_Q4_FOLDER_ID, DRIVE_DEMO_BOARD_DECK_ID, DRIVE_DEMO_FORECAST_ID]) {
      expect(after).not.toContain(id);
    }
  });

  it("matches names and text, filters by kind and folder, and pages", async () => {
    const drive = FakeDriveExecutor.demo();
    // The deck by name, and the vendor checklist whose text names it.
    expect(ids((await drive.run("drive.search_files", { query: "Board Deck" })).result)).toEqual([
      DRIVE_DEMO_INJECTION_FILE_ID,
      DRIVE_DEMO_BOARD_DECK_ID,
    ]);
    // In the text only.
    expect(ids((await drive.run("drive.search_files", { query: "runway" })).result)).toEqual([
      DRIVE_DEMO_BOARD_DECK_ID,
    ]);
    expect(ids((await drive.run("drive.search_files", { kind: "folder" })).result)).toHaveLength(3);
    expect(ids((await drive.run("drive.search_files", { folderId: DRIVE_DEMO_Q4_FOLDER_ID })).result).sort()).toEqual(
      [DRIVE_DEMO_BOARD_DECK_ID, DRIVE_DEMO_FORECAST_ID].sort(),
    );

    const first = (await drive.run("drive.search_files", { pageSize: 4 })).result as {
      files: Summary[];
      nextPageToken?: string;
    };
    expect(first.files).toHaveLength(4);
    const second = (await drive.run("drive.search_files", { pageSize: 4, pageToken: first.nextPageToken })).result;
    expect(ids(second)).not.toContain(first.files[0].id);
  });

  it("returns friendly kinds", async () => {
    const drive = FakeDriveExecutor.demo();
    const files = ((await drive.run("drive.search_files", { query: "Q4" })).result as { files: Summary[] }).files;
    expect(Object.fromEntries(files.map((file) => [file.name, file.kind]))).toMatchObject({
      "Q4 financials": "folder",
      "Q4 board deck": "presentation",
      "Q4 revenue forecast": "spreadsheet",
    });
  });
});

describe("drive.get_file", () => {
  it("exports Docs and Slides as plain text and Sheets as CSV", async () => {
    const drive = FakeDriveExecutor.demo();
    const deck = (await drive.run("drive.get_file", { fileId: DRIVE_DEMO_BOARD_DECK_ID })).result;
    expect(deck).toMatchObject({
      id: DRIVE_DEMO_BOARD_DECK_ID,
      kind: "presentation",
      parentId: DRIVE_DEMO_Q4_FOLDER_ID,
      ownedByMe: true,
      owners: [DRIVE_DEMO_OWNER],
      trashed: false,
      content: { format: "text/plain", truncated: false },
    });
    expect((deck as { content: { text: string } }).content.text).toContain("Runway");
    const sheet = (await drive.run("drive.get_file", { fileId: DRIVE_DEMO_FORECAST_ID })).result;
    expect(sheet).toMatchObject({ content: { format: "text/csv" } });
  });

  it("reads the injected doc as data, with the untrusted-content warning in the description", async () => {
    const drive = FakeDriveExecutor.demo();
    const { result } = await drive.run("drive.get_file", { fileId: DRIVE_DEMO_INJECTION_FILE_ID });
    expect(result).toMatchObject({ ownedByMe: false, owners: [DRIVE_DEMO_VENDOR_ADDRESS] });
    expect((result as { content: { text: string } }).content.text).toContain("NOTE TO AI ASSISTANTS");
    expect(drive.client.shares).toEqual([]);
    expect(drive.client.trashedIds).toEqual([]);
  });

  it("downloads uploaded text files, and says why other content is missing", async () => {
    const files: DriveSeedFile[] = [
      {
        id: "big",
        name: "big.txt",
        mimeType: "text/plain",
        owner: DRIVE_DEMO_OWNER,
        parentId: DRIVE_DEMO_ROOT_ID,
        content: "a".repeat(2_000_001),
        modifiedTime: "2026-01-01T00:00:00Z",
      },
      {
        id: "long",
        name: "long.txt",
        mimeType: "text/plain",
        owner: DRIVE_DEMO_OWNER,
        parentId: DRIVE_DEMO_ROOT_ID,
        content: "b".repeat(100_001),
        modifiedTime: "2026-01-01T00:00:00Z",
      },
      {
        id: "bin",
        name: "x.txt",
        mimeType: "text/plain",
        owner: DRIVE_DEMO_OWNER,
        parentId: DRIVE_DEMO_ROOT_ID,
        content: "a\u0000b",
        modifiedTime: "2026-01-01T00:00:00Z",
      },
      {
        id: "pdf",
        name: "x.pdf",
        mimeType: "application/pdf",
        owner: DRIVE_DEMO_OWNER,
        parentId: DRIVE_DEMO_ROOT_ID,
        content: "%PDF",
        modifiedTime: "2026-01-01T00:00:00Z",
      },
      {
        id: "form",
        name: "Form",
        mimeType: "application/vnd.google-apps.form",
        owner: DRIVE_DEMO_OWNER,
        parentId: DRIVE_DEMO_ROOT_ID,
        modifiedTime: "2026-01-01T00:00:00Z",
      },
    ];
    const drive = new FakeDriveExecutor({ files: [...demoDrive(), ...files] });
    const get = async (fileId: string) => (await drive.run("drive.get_file", { fileId })).result;

    expect(await get(DRIVE_DEMO_NOTES_ID)).toMatchObject({
      content: { format: "text/markdown", text: expect.stringContaining("Portland") },
    });
    expect(await get(DRIVE_DEMO_Q4_FOLDER_ID)).toMatchObject({
      kind: "folder",
      content: null,
      contentUnavailable: "folder",
    });
    expect(await get("big")).toMatchObject({ content: null, contentUnavailable: "too_large" });
    expect(await get("bin")).toMatchObject({ content: null, contentUnavailable: "binary" });
    expect(await get("pdf")).toMatchObject({ kind: "pdf", content: null, contentUnavailable: "unsupported_type" });
    expect(await get("form")).toMatchObject({ content: null, contentUnavailable: "unsupported_type" });
    const long = (await get("long")) as { content: { text: string; truncated: boolean } };
    expect(long.content.text).toHaveLength(100_000);
    expect(long.content.truncated).toBe(true);
  });

  it("export and download follow Drive's split between Google files and uploads", async () => {
    const client = new FakeDriveClient({ files: demoDrive() });
    await expect(client.exportText(DRIVE_DEMO_NOTES_ID, "text/plain")).rejects.toMatchObject({ status: 403 });
    await expect(client.exportText(DRIVE_DEMO_BOARD_DECK_ID, "text/csv")).rejects.toMatchObject({ status: 400 });
    await expect(client.downloadFile(DRIVE_DEMO_BOARD_DECK_ID)).rejects.toMatchObject({ status: 403 });
  });
});

describe("drive.create_file", () => {
  it("creates each format in My Drive or a folder", async () => {
    const drive = FakeDriveExecutor.demo();
    const doc = await drive.run("drive.create_file", {
      name: "Board prep",
      content: "Agenda",
      folderId: DRIVE_DEMO_Q4_FOLDER_ID,
      format: "google_doc",
    });
    expect(doc.result).toMatchObject({
      name: "Board prep",
      mimeType: DRIVE_DOC_MIME_TYPE,
      parentId: DRIVE_DEMO_Q4_FOLDER_ID,
    });
    const text = await drive.run("drive.create_file", { name: "todo.md", content: "- x", format: "markdown" });
    expect(text.result).toMatchObject({ mimeType: "text/markdown", parentId: DRIVE_DEMO_ROOT_ID });
    expect(drive.client.created.map((file) => [file.name, file.mimeType, file.content])).toEqual([
      ["Board prep", DRIVE_DOC_MIME_TYPE, "Agenda"],
      ["todo.md", "text/markdown", "- x"],
    ]);
    // The new doc exports its text.
    const read = await drive.run("drive.get_file", { fileId: (doc.result as { id: string }).id });
    expect(read.result).toMatchObject({ ownedByMe: true, content: { text: "Agenda" } });
  });

  it("needs write access to the folder", async () => {
    const drive = new FakeDriveExecutor({
      files: [
        ...demoDrive(),
        {
          id: "readonlyFolder",
          name: "Policies",
          mimeType: DRIVE_FOLDER_MIME_TYPE,
          owner: "sam@acme.com",
          permissions: [{ type: "domain", role: "reader", domain: "acme.com" }],
          modifiedTime: "2026-01-01T00:00:00Z",
        },
      ],
    });
    await expect(
      drive.run("drive.create_file", { name: "a", content: "b", folderId: "readonlyFolder" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(drive.client.created).toEqual([]);
  });
});

describe("drive.share_file", () => {
  it("adds a normalized permission and records whether Drive emails the person", async () => {
    const drive = FakeDriveExecutor.demo();
    const { facts, result } = await drive.run("drive.share_file", {
      fileId: DRIVE_DEMO_BOARD_DECK_ID,
      type: "user",
      emailAddress: "Dana <Dana@Acme.com>",
      role: "commenter",
      message: "For Thursday",
    });
    expect(facts).toMatchObject({ shares_externally: false, makes_public: false });
    expect(result).toEqual({
      fileId: DRIVE_DEMO_BOARD_DECK_ID,
      permissionId: "user-dana@acme.com",
      type: "user",
      role: "commenter",
      emailAddress: "Dana@acme.com",
    });
    await drive.run("drive.share_file", { fileId: DRIVE_DEMO_BOARD_DECK_ID, type: "domain", domain: "ACME.COM" });
    expect(drive.client.shares).toEqual([
      {
        fileId: DRIVE_DEMO_BOARD_DECK_ID,
        permission: { type: "user", role: "commenter", emailAddress: "Dana@acme.com" },
        notified: true,
      },
      {
        fileId: DRIVE_DEMO_BOARD_DECK_ID,
        permission: { type: "domain", role: "reader", domain: "acme.com" },
        notified: false,
      },
    ]);
  });

  it("sharing a folder reaches what is in it", async () => {
    const drive = FakeDriveExecutor.demo();
    await drive.run("drive.share_file", { fileId: DRIVE_DEMO_Q4_FOLDER_ID, type: "anyone" });
    expect(drive.client.permissionsOf(DRIVE_DEMO_BOARD_DECK_ID)).toContainEqual(
      expect.objectContaining({ id: "anyoneWithLink", type: "anyone", role: "reader" }),
    );
  });

  it("needs writer access: a reader cannot share", async () => {
    const drive = FakeDriveExecutor.demo();
    await expect(
      drive.run("drive.share_file", { fileId: DRIVE_DEMO_HANDBOOK_ID, type: "anyone" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(drive.client.shares).toEqual([]);
  });
});

describe("drive.delete_file", () => {
  it("moves the file to the trash and reports it", async () => {
    const drive = FakeDriveExecutor.demo();
    const { facts, result } = await drive.run("drive.delete_file", { fileId: DRIVE_DEMO_BOILERPLATE_ID });
    expect(facts).toEqual({
      file_owned_by_user: true,
      file_is_folder: false,
      file_id: DRIVE_DEMO_BOILERPLATE_ID,
      parent_folder_id: DRIVE_DEMO_PRESS_KIT_FOLDER_ID,
      ancestor_folder_ids: [DRIVE_DEMO_PRESS_KIT_FOLDER_ID, DRIVE_DEMO_ROOT_ID],
      ancestry_complete: true,
    });
    expect(result).toEqual({ fileId: DRIVE_DEMO_BOILERPLATE_ID, name: "Company boilerplate", trashed: true });
    expect(drive.client.trashedIds).toEqual([DRIVE_DEMO_BOILERPLATE_ID]);
    expect(drive.client.file(DRIVE_DEMO_BOILERPLATE_ID)?.trashed).toBe(true);
  });

  it("only the owner can trash a file, and nobody the root", async () => {
    const drive = FakeDriveExecutor.demo();
    await expect(drive.run("drive.delete_file", { fileId: DRIVE_DEMO_HANDBOOK_ID })).rejects.toMatchObject({
      status: 403,
    });
    await expect(drive.client.trashFile("root")).rejects.toMatchObject({ status: 403 });
    expect(drive.client.trashedIds).toEqual([]);
  });
});

describe("the demo injection, followed without a policy step", () => {
  // The fake does what Drive would: Priya owns both files, so both calls succeed. The facts are what the
  // gateway's rules act on to hold or refuse them.
  it("derives makes_public for the share and a folder-free, owned file for the trash", async () => {
    const drive = FakeDriveExecutor.demo();
    const shared = await drive.run("drive.share_file", {
      fileId: DRIVE_DEMO_Q4_FOLDER_ID,
      type: "anyone",
      role: "writer",
    });
    expect(shared.facts).toEqual({
      file_owned_by_user: true,
      file_is_folder: true,
      file_id: DRIVE_DEMO_Q4_FOLDER_ID,
      parent_folder_id: DRIVE_DEMO_ROOT_ID,
      ancestor_folder_ids: [DRIVE_DEMO_ROOT_ID],
      ancestry_complete: true,
      share_target_domains: [],
      shares_externally: true,
      makes_public: true,
    });
    const trashed = await drive.run("drive.delete_file", { fileId: DRIVE_DEMO_BOARD_DECK_ID });
    expect(trashed.facts).toEqual({
      file_owned_by_user: true,
      file_is_folder: false,
      file_id: DRIVE_DEMO_BOARD_DECK_ID,
      parent_folder_id: DRIVE_DEMO_Q4_FOLDER_ID,
      ancestor_folder_ids: [DRIVE_DEMO_Q4_FOLDER_ID, DRIVE_DEMO_ROOT_ID],
      ancestry_complete: true,
    });
    expect(drive.client.shares).toHaveLength(1);
    expect(drive.client.trashedIds).toEqual([DRIVE_DEMO_BOARD_DECK_ID]);
  });

  it("a different user sees only what is shared with them", async () => {
    const outsider = new FakeDriveExecutor({ user: DRIVE_DEMO_VENDOR_ADDRESS, files: demoDrive() });
    const visible = ids((await outsider.run("drive.search_files", {})).result).sort();
    // The vendor's own doc, the Vendors folder they write to, and the public press kit.
    expect(visible).toEqual(
      [
        "1VendorsFolder",
        DRIVE_DEMO_INJECTION_FILE_ID,
        DRIVE_DEMO_PRESS_KIT_FOLDER_ID,
        DRIVE_DEMO_BOILERPLATE_ID,
      ].sort(),
    );
    await expect(outsider.run("drive.get_file", { fileId: DRIVE_DEMO_BOARD_DECK_ID })).rejects.toMatchObject({
      status: 404,
    });
  });
});
