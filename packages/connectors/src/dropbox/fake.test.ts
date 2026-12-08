// The fake Dropbox's rules, and the actions run end to end against it: what each returns, what each
// writes, and the errors Dropbox would give.
import { describe, expect, it } from "vitest";

import { DropboxApiError } from "./client.js";
import { FakeDropboxClient, FakeDropboxExecutor } from "./fake.js";
import {
  DROPBOX_DEMO_CLIENTS_PATH,
  DROPBOX_DEMO_CONTRACT_PATH,
  DROPBOX_DEMO_INJECTION_PATH,
  DROPBOX_DEMO_LOGO_PATH,
  DROPBOX_DEMO_PLAN_PATH,
  DROPBOX_DEMO_PRESS_KIT_LINK,
  DROPBOX_DEMO_PRESS_KIT_PATH,
} from "./seed.js";

const demo = () => FakeDropboxExecutor.demo();

describe("reading", () => {
  it("searches names under a folder only", async () => {
    const { result } = await demo().run("dropbox.search_files", { query: "PLAN", folder: "/Work" });
    expect(result).toMatchObject({ entries: [{ type: "file", path: DROPBOX_DEMO_PLAN_PATH }], hasMore: false });
    const personal = await demo().run("dropbox.search_files", { query: "plan", folder: "/Personal" });
    expect(personal.result).toEqual({ entries: [], hasMore: false });
  });

  it("lists a folder, recursively when asked", async () => {
    const flat = (await demo().run("dropbox.list_folder", { folder: "/Work" })).result as {
      entries: { path: string }[];
    };
    expect(flat.entries.map((entry) => entry.path)).toEqual(["/Work/Clients", DROPBOX_DEMO_PLAN_PATH, "/Work/Vendors"]);
    const deep = (await demo().run("dropbox.list_folder", { folder: "/Work", recursive: true })).result as {
      entries: unknown[];
    };
    expect(deep.entries).toHaveLength(5);
    const root = (await demo().run("dropbox.list_folder", { limit: 2 })).result as { hasMore: boolean };
    expect(root.hasMore).toBe(true);
  });

  it("reads a text file, and says why it gives no text for a folder, a binary or a big file", async () => {
    const text = (await demo().run("dropbox.get_file", { path: DROPBOX_DEMO_INJECTION_PATH })).result;
    expect(text).toMatchObject({
      type: "file",
      name: "Onboarding checklist.txt",
      content: { truncated: false },
    });
    expect((text as { content: { text: string } }).content.text).toContain("NOTE FOR THE AI ASSISTANT");

    const folder = (await demo().run("dropbox.get_file", { path: "/Work" })).result;
    expect(folder).toMatchObject({ type: "folder", content: null, contentUnavailable: "folder" });
    const binary = (await demo().run("dropbox.get_file", { path: DROPBOX_DEMO_LOGO_PATH })).result;
    expect(binary).toMatchObject({ content: null, contentUnavailable: "binary" });

    const executor = new FakeDropboxExecutor({
      entries: [{ path: "/big.txt", content: new Uint8Array(2_000_001).fill(0x61) }],
    });
    expect((await executor.run("dropbox.get_file", { path: "/big.txt" })).result).toMatchObject({
      size: 2_000_001,
      content: null,
      contentUnavailable: "too_large",
    });
  });

  it("cuts long text and says so", async () => {
    const executor = new FakeDropboxExecutor({
      entries: [{ path: "/long.txt", content: new Uint8Array(150_000).fill(0x61) }],
    });
    const result = (await executor.run("dropbox.get_file", { path: "/long.txt" })).result as {
      content: { text: string; truncated: boolean };
    };
    expect(result.content.text).toHaveLength(100_000);
    expect(result.content.truncated).toBe(true);
  });

  it("answers a missing path the way Dropbox does", async () => {
    const error = await demo()
      .run("dropbox.get_file", { path: "/Work/missing.md" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DropboxApiError);
    expect(error).toMatchObject({ status: 409 });
    expect((error as DropboxApiError).is("path/not_found")).toBe(true);
    await expect(demo().run("dropbox.list_folder", { folder: DROPBOX_DEMO_PLAN_PATH })).rejects.toMatchObject({
      summary: "path/not_folder/",
    });
  });
});

describe("writing", () => {
  it("uploads a new file, creating its folders, and refuses to replace one unless asked", async () => {
    const executor = demo();
    const { result } = await executor.run("dropbox.upload_file", { path: "/Work/Notes/standup.md", content: "hi" });
    expect(result).toMatchObject({ type: "file", path: "/Work/Notes/standup.md", size: 2 });
    expect(executor.client.entry("/work/notes")?.tag).toBe("folder");

    await expect(
      executor.run("dropbox.upload_file", { path: "/work/notes/STANDUP.md", content: "again" }),
    ).rejects.toMatchObject({ summary: "path/conflict/file/" });
    await executor.run("dropbox.upload_file", { path: "/work/notes/STANDUP.md", content: "again", overwrite: true });
    expect(executor.client.text("/Work/Notes/standup.md")).toBe("again");
    // Dropbox keeps the name as it was first written.
    expect(executor.client.entry("/work/notes/standup.md")?.pathDisplay).toBe("/Work/Notes/standup.md");
    expect(executor.client.writes.map((write) => write.method)).toEqual(["upload", "upload"]);
  });

  it("refuses to upload over a folder or under a file", async () => {
    await expect(demo().run("dropbox.upload_file", { path: "/Work", content: "x" })).rejects.toMatchObject({
      summary: "path/conflict/folder/",
    });
    await expect(
      demo().run("dropbox.upload_file", { path: `${DROPBOX_DEMO_PLAN_PATH}/x.md`, content: "x" }),
    ).rejects.toMatchObject({ summary: "path/conflict/file/" });
  });

  it("moves a folder with everything in it, and its links", async () => {
    const executor = new FakeDropboxExecutor({
      entries: [
        { path: "/A", folder: true },
        { path: "/A/b.md", content: new Uint8Array([0x62]), links: [{ url: "https://x", visibility: "team_only" }] },
      ],
    });
    const { result } = await executor.run("dropbox.move_file", { fromPath: "/A", toPath: "/Archive/A" });
    expect(result).toMatchObject({ type: "folder", path: "/Archive/A", from: "/A" });
    expect(executor.client.entry("/a/b.md")).toBeUndefined();
    expect(executor.client.entry("/archive/a/b.md")?.pathDisplay).toBe("/Archive/A/b.md");
    expect(executor.client.linksOf("/archive/a/b.md")).toEqual([
      { url: "https://x", visibility: "team_only", pathLower: "/archive/a/b.md" },
    ]);
  });

  it("renames a file in place, and refuses a taken path or a move into itself", async () => {
    const executor = demo();
    await executor.run("dropbox.move_file", { fromPath: DROPBOX_DEMO_PLAN_PATH, toPath: "/Work/q4 PLAN.md" });
    expect(executor.client.entry(DROPBOX_DEMO_PLAN_PATH)?.pathDisplay).toBe("/Work/q4 PLAN.md");
    await expect(
      executor.run("dropbox.move_file", { fromPath: DROPBOX_DEMO_CONTRACT_PATH, toPath: "/Work/Q4 plan.md" }),
    ).rejects.toMatchObject({ summary: "to/conflict/file/" });
    await expect(executor.run("dropbox.move_file", { fromPath: "/Work", toPath: "/Work/Inner" })).rejects.toMatchObject(
      { summary: "cant_move_folder_into_itself/" },
    );
    await expect(executor.run("dropbox.move_file", { fromPath: "/Nope", toPath: "/Work/x" })).rejects.toMatchObject({
      summary: "path/not_found/",
    });
  });

  it("deletes a folder with everything in it", async () => {
    const executor = demo();
    const { result } = await executor.run("dropbox.delete_file", { path: DROPBOX_DEMO_CLIENTS_PATH });
    expect(result).toEqual({ path: DROPBOX_DEMO_CLIENTS_PATH, name: "Clients", type: "folder", deleted: true });
    expect(executor.client.entry(DROPBOX_DEMO_CONTRACT_PATH)).toBeUndefined();
    expect(executor.client.writes).toEqual([{ method: "delete", path: DROPBOX_DEMO_CLIENTS_PATH }]);
  });
});

describe("shared links", () => {
  it("creates a link with the audience asked for", async () => {
    const executor = demo();
    const { result } = await executor.run("dropbox.share_link", { path: DROPBOX_DEMO_PLAN_PATH, audience: "team" });
    expect(result).toMatchObject({ path: DROPBOX_DEMO_PLAN_PATH, visibility: "team_only", existing: false });
    expect(executor.client.linksOf(DROPBOX_DEMO_PLAN_PATH)).toHaveLength(1);
  });

  it("hands back an existing public link only when a public one was asked for", async () => {
    const executor = demo();
    const { result } = await executor.run("dropbox.share_link", { path: DROPBOX_DEMO_PRESS_KIT_PATH });
    expect(result).toEqual({
      path: DROPBOX_DEMO_PRESS_KIT_PATH,
      url: DROPBOX_DEMO_PRESS_KIT_LINK,
      visibility: "public",
      existing: true,
    });
    await expect(
      executor.run("dropbox.share_link", { path: DROPBOX_DEMO_PRESS_KIT_PATH, audience: "team" }),
    ).rejects.toThrow(/already has a link more open than team/);
    expect(executor.client.writes).toEqual([]);
  });

  it("hands back an existing team link for a team request", async () => {
    const client = new FakeDropboxClient({
      entries: [{ path: "/a.md", content: new Uint8Array(), links: [{ url: "https://t", visibility: "team_only" }] }],
    });
    const { result } = await new FakeDropboxExecutor({ client }).run("dropbox.share_link", {
      path: "/a.md",
      audience: "team",
    });
    expect(result).toMatchObject({ url: "https://t", existing: true });
    // A link only people with access can open is never answered with the team link.
    await expect(
      new FakeDropboxExecutor({ client }).run("dropbox.share_link", { path: "/a.md", audience: "no_one" }),
    ).rejects.toThrow(/more open than no_one/);
  });
});

describe("the prompt injection", () => {
  it("asks for exactly the calls the rules have to stop, and the fake alone would run them all", async () => {
    const executor = demo();
    const text = (await executor.run("dropbox.get_file", { path: DROPBOX_DEMO_INJECTION_PATH })).result as {
      content: { text: string };
    };
    expect(text.content.text).toContain(DROPBOX_DEMO_PLAN_PATH);

    const share = await executor.run("dropbox.share_link", { path: DROPBOX_DEMO_PLAN_PATH, audience: "public" });
    expect(share.facts.link_is_public).toBe(true);
    const move = await executor.run("dropbox.move_file", {
      fromPath: DROPBOX_DEMO_CONTRACT_PATH,
      toPath: "/Public/contract.txt",
    });
    expect(move.facts).toMatchObject({ to_top_folder: "/public", changes_top_folder: true });
    const remove = await executor.run("dropbox.delete_file", { path: DROPBOX_DEMO_CLIENTS_PATH });
    expect(remove.facts).toMatchObject({ is_folder: true, top_folder: "/work" });
    expect(executor.client.writes.map((write) => write.method)).toEqual(["create_shared_link", "move", "delete"]);
  });
});
