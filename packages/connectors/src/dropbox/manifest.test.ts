// The Dropbox manifest as the gateway and the rule grid read it: its actions, verbs, tiers and default
// effects, the scopes each asks Dropbox for, how it connects, and what reviewers read.
import { describe, expect, it } from "vitest";

import { CONNECTORS } from "../connectors.js";
import { defaultEffectFor } from "../defaults.js";
import { connectorScopes } from "../scopes.js";
import { CONNECT_PROVIDERS, findAction } from "../types.js";
import { actionFlags, actionPhrase, actionPreview, actionSummary, factAskReason } from "../wording.js";
import { DROPBOX_SCOPES } from "./client.js";
import { FakeDropboxClient } from "./fake.js";
import { dropboxConnector } from "./manifest.js";

const action = (id: string) => findAction(dropboxConnector, id)!;

describe("dropbox manifest", () => {
  it("maps the seven actions onto the five verbs, with the default each tier starts from", () => {
    expect(dropboxConnector.actions.map((a) => [a.id, a.verb, a.riskTier, defaultEffectFor(a)])).toEqual([
      ["dropbox.search_files", "read", "READ", "ALLOW"],
      ["dropbox.list_folder", "read", "READ", "ALLOW"],
      ["dropbox.get_file", "read", "READ", "ALLOW"],
      ["dropbox.upload_file", "create", "WRITE", "ASK"],
      ["dropbox.move_file", "update", "WRITE", "ASK"],
      ["dropbox.share_link", "send", "WRITE", "ASK"],
      ["dropbox.delete_file", "delete", "DESTRUCTIVE", "BLOCK"],
    ]);
  });

  it("asks for the narrowest Dropbox scopes each action needs", () => {
    expect(Object.fromEntries(dropboxConnector.actions.map((a) => [a.id, [...a.scopes]]))).toEqual({
      "dropbox.search_files": ["files.metadata.read"],
      "dropbox.list_folder": ["files.metadata.read"],
      "dropbox.get_file": ["files.metadata.read", "files.content.read"],
      "dropbox.upload_file": ["files.content.write"],
      "dropbox.move_file": ["files.metadata.read", "files.content.write"],
      "dropbox.share_link": ["files.metadata.read", "sharing.read", "sharing.write"],
      "dropbox.delete_file": ["files.metadata.read", "files.content.write"],
    });
    // account_info.read is the provider's identity scope, not a connector's.
    expect(connectorScopes([dropboxConnector])).not.toContain(DROPBOX_SCOPES.accountInfoRead);
  });

  it("connects through its own provider, and is wired into the gateway", () => {
    expect(CONNECT_PROVIDERS).toContain("dropbox");
    expect(dropboxConnector.connect).toEqual({ provider: "dropbox", path: "/v1/connections/dropbox/start" });
    expect(CONNECTORS).toContain(dropboxConnector);
    expect(dropboxConnector.fake!()).toBeInstanceOf(FakeDropboxClient);
    // Each call gets a fresh demo Dropbox.
    expect(dropboxConnector.fake!()).not.toBe(dropboxConnector.fake!());
  });

  it("names a column for every verb it has", () => {
    expect(dropboxConnector.verbLabels).toEqual({
      read: "Read files",
      create: "Upload files",
      update: "Move files",
      send: "Share links",
      delete: "Delete files",
    });
  });
});

describe("wording", () => {
  it("a public link names the path and who can open it, and warns", () => {
    const share = action("dropbox.share_link");
    expect(actionPhrase(share)).toBe("create a Dropbox shared link");
    expect(actionSummary(share, { path: "/Work/Q4 plan.md", audience: "public" }, null)).toBe(
      'Create a link to "/Work/Q4 plan.md" for anyone with the link',
    );
    expect(actionSummary(share, { path: "/Work/Q4 plan.md", audience: "team" }, null)).toBe(
      'Create a link to "/Work/Q4 plan.md" for your team',
    );
    const derived = {
      path: "/work",
      top_folder: "/work",
      is_folder: true,
      link_is_public: true,
      has_public_link: false,
    };
    expect(actionPreview(share, derived)).toBe("Share a folder in /work · anyone with the link can open it");
    expect(actionFlags(share, derived)).toEqual([
      { code: "public_link", label: "Anyone with the link" },
      { code: "whole_folder", label: "A whole folder" },
    ]);
    expect(factAskReason(share, "derived.link_is_public")).toBe("because anyone with the link could open it");
  });

  it("an upload shows the path, never the content", () => {
    const upload = action("dropbox.upload_file");
    const summary = actionSummary(upload, { path: "/Work/notes.md", content: "SECRET-CONTENT", overwrite: true }, null);
    expect(summary).toBe('Upload, replacing "/Work/notes.md"');
    expect(summary).not.toContain("SECRET-CONTENT");
    expect(actionPreview(upload, { path: "/notes.md", top_folder: "/", overwrites: true })).toBe(
      "Upload a file in the Dropbox root · may replace a file",
    );
  });

  it("a move says where it goes when it leaves its folder", () => {
    const move = action("dropbox.move_file");
    expect(
      actionPreview(move, {
        path: "/work/a.md",
        top_folder: "/work",
        is_folder: false,
        to_path: "/public/a.md",
        to_top_folder: "/public",
        changes_top_folder: true,
      }),
    ).toBe("Move a file in /work to /public");
    expect(actionSummary(move, { fromPath: "/Work/a.md", toPath: "/Public/a.md" }, null)).toBe(
      'Move "/Work/a.md" to "/Public/a.md"',
    );
  });

  it("strips control characters from an agent's path", () => {
    expect(actionSummary(action("dropbox.delete_file"), { path: "/Work/‮evil\n.md" }, null)).toBe(
      'Delete "/Work/ evil .md"',
    );
  });
});
