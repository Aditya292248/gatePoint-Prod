// What policy sees for Dropbox calls, and the presets it offers. Negative cases: a public link (asked for,
// left to Dropbox's default, or already on the file) is denied under "Never share publicly"; a path in
// another case, a lookalike folder, the root, or a move out of the allowed folder is caught by "Only
// these folders"; paths Dropbox would resolve differently from the facts are refused at validation.
import { evaluatePolicies, toLoadedPolicies, type GridCondition } from "@gatepoint/policy";
import { describe, expect, it } from "vitest";

import {
  conditionFields,
  deriveFacts,
  findAction,
  presetCondition,
  PresetInputError,
  presetSentence,
  type AnyActionDefinition,
} from "../types.js";
import {
  dropboxDeleteFile,
  dropboxGetFile,
  dropboxListFolder,
  dropboxMoveFile,
  dropboxSearchFiles,
  dropboxShareLink,
  dropboxUploadFile,
} from "./actions.js";
import { FakeDropboxExecutor } from "./fake.js";
import { dropboxConnector } from "./manifest.js";
import { dropboxPathSchema, dropboxTopFolder } from "./paths.js";
import {
  DROPBOX_DEMO_CONTRACT_PATH,
  DROPBOX_DEMO_PERSONAL_PATH,
  DROPBOX_DEMO_PLAN_PATH,
  DROPBOX_DEMO_PRESS_KIT_PATH,
} from "./seed.js";

// How the gateway decides one grid row (as compiled for the "*" cell) on a call's derived facts.
function decide(toolId: string, row: GridCondition, derived: Record<string, unknown>) {
  const effects = { ALLOW: "allow", ASK: "require_approval", BLOCK: "deny" } as const;
  const match = Array.isArray(row.value)
    ? { jsonpath: `$.${row.field}`, operator: row.operator, values: row.value }
    : { jsonpath: `$.${row.field}`, operator: row.operator, value: row.value };
  const policyJson = {
    policy_id: `grid:*:${toolId}`,
    schema_version: "2024-05-01",
    name: "grid",
    scope: { tenant_id: "tenant-1", tool_id: toolId },
    default_effect: "allow",
    rules: [{ id: "condition-1", phase: "request", match: [match], effect: effects[row.effect] }],
  };
  const policies = toLoadedPolicies([
    {
      id: "p",
      tenantId: "tenant-1",
      agentId: null,
      toolId,
      version: 1,
      policyIdentifier: "p",
      name: "p",
      policyJson,
    },
  ]);
  return evaluatePolicies(policies, {
    tenantId: "tenant-1",
    agentId: "agent-1",
    toolId,
    phase: "request",
    payload: { derived },
  }).decision.effect;
}

// The facts policy decides with (lookup and derive, no execute), on the demo Dropbox.
const facts = (actionId: string, args: unknown) => {
  const action = findAction(dropboxConnector, actionId)!;
  return deriveFacts(action, action.args.parse(args), FakeDropboxExecutor.demo().context());
};

const neverPublic = presetCondition(dropboxShareLink, "never_public_link");
const onlyWork = (action: AnyActionDefinition) => presetCondition(action, "only_folders", { values: ["/Work"] });

describe("dropbox.share_link and Never share publicly", () => {
  it("compiles to a Block row on link_is_public", () => {
    expect(neverPublic).toEqual({ field: "derived.link_is_public", operator: "equals", value: true, effect: "BLOCK" });
    expect(presetSentence(dropboxShareLink.presets![0], neverPublic)).toBe(
      "Blocked from creating a link anyone can open",
    );
  });

  it("denies a public link", async () => {
    const derived = await facts("dropbox.share_link", { path: DROPBOX_DEMO_PLAN_PATH, audience: "public" });
    expect(derived).toEqual({
      path: "/work/q4 plan.md",
      top_folder: "/work",
      is_folder: false,
      link_is_public: true,
      has_public_link: false,
    });
    expect(decide("dropbox.share_link", neverPublic, derived)).toBe("deny");
  });

  it("denies a link that leaves the audience out, since Dropbox's default is public", async () => {
    const derived = await facts("dropbox.share_link", { path: DROPBOX_DEMO_PLAN_PATH });
    expect(derived.link_is_public).toBe(true);
    expect(decide("dropbox.share_link", neverPublic, derived)).toBe("deny");
  });

  it("denies a team link on a file that already has a public link", async () => {
    const derived = await facts("dropbox.share_link", { path: DROPBOX_DEMO_PRESS_KIT_PATH, audience: "team" });
    expect(derived).toMatchObject({ link_is_public: true, has_public_link: true });
    expect(decide("dropbox.share_link", neverPublic, derived)).toBe("deny");
  });

  it("allows a team or no_one link", async () => {
    for (const audience of ["team", "no_one"]) {
      const derived = await facts("dropbox.share_link", { path: DROPBOX_DEMO_PLAN_PATH, audience });
      expect(derived.link_is_public).toBe(false);
      expect(decide("dropbox.share_link", neverPublic, derived)).toBe("allow");
    }
  });

  it("does not trust the agent's spelling of the path", async () => {
    const derived = await facts("dropbox.share_link", { path: "/WORK/q4 PLAN.md", audience: "team" });
    expect(derived).toMatchObject({ path: "/work/q4 plan.md", top_folder: "/work" });
  });

  it("refuses an audience Dropbox does not take from an agent", () => {
    expect(dropboxShareLink.args.safeParse({ path: "/a", audience: "password" }).success).toBe(false);
  });
});

describe("Only these folders", () => {
  it("lowercases the admin's folders and drops duplicates", () => {
    expect(onlyWork(dropboxGetFile)).toEqual({
      field: "derived.top_folder",
      operator: "not_in",
      value: ["/work"],
      effect: "BLOCK",
    });
    expect(presetCondition(dropboxGetFile, "only_folders", { values: ["/Work", "/WORK", "/Shared"] }).value).toEqual([
      "/work",
      "/shared",
    ]);
    expect(() => presetCondition(dropboxGetFile, "only_folders", { values: [] })).toThrow(PresetInputError);
  });

  it("allows a file inside /Work in any case, and denies one outside it", async () => {
    const row = onlyWork(dropboxGetFile);
    expect(decide("dropbox.get_file", row, await facts("dropbox.get_file", { path: "/WORK/Q4 Plan.md" }))).toBe(
      "allow",
    );
    expect(decide("dropbox.get_file", row, await facts("dropbox.get_file", { path: DROPBOX_DEMO_PERSONAL_PATH }))).toBe(
      "deny",
    );
    // A file directly in the root is in no top-level folder.
    expect(decide("dropbox.get_file", row, await facts("dropbox.get_file", { path: "/notes.txt" }))).toBe("deny");
  });

  it("does not let a lookalike folder through", () => {
    const row = onlyWork(dropboxUploadFile);
    expect(
      decide(
        "dropbox.upload_file",
        row,
        dropboxUploadFile.derive(dropboxUploadFile.args.parse({ path: "/Work-archive/x.md", content: "" }), {
          tenantVerifiedDomains: [],
        }),
      ),
    ).toBe("deny");
    expect(
      decide(
        "dropbox.upload_file",
        row,
        dropboxUploadFile.derive(dropboxUploadFile.args.parse({ path: "/work/x.md", content: "" }), {
          tenantVerifiedDomains: [],
        }),
      ),
    ).toBe("allow");
  });

  it("denies a search or listing of the whole Dropbox, and allows one scoped to /Work", async () => {
    const search = onlyWork(dropboxSearchFiles);
    expect(await facts("dropbox.search_files", { query: "plan" })).toEqual({ path: "/", top_folder: "/" });
    expect(decide("dropbox.search_files", search, await facts("dropbox.search_files", { query: "plan" }))).toBe("deny");
    expect(
      decide(
        "dropbox.search_files",
        search,
        await facts("dropbox.search_files", { query: "plan", folder: "/Work/Clients" }),
      ),
    ).toBe("allow");
    const list = onlyWork(dropboxListFolder);
    expect(decide("dropbox.list_folder", list, await facts("dropbox.list_folder", { folder: "/" }))).toBe("deny");
    expect(decide("dropbox.list_folder", list, await facts("dropbox.list_folder", { folder: "/work" }))).toBe("allow");
  });

  it("catches a move out of /Work with the destination preset, and the source preset alone does not", async () => {
    const derived = await facts("dropbox.move_file", {
      fromPath: DROPBOX_DEMO_CONTRACT_PATH,
      toPath: "/Public/contract.txt",
    });
    expect(derived).toEqual({
      path: "/work/clients/acme contract.txt",
      top_folder: "/work",
      is_folder: false,
      to_path: "/public/contract.txt",
      to_top_folder: "/public",
      changes_top_folder: true,
    });
    expect(decide("dropbox.move_file", onlyWork(dropboxMoveFile), derived)).toBe("allow");
    const destination = presetCondition(dropboxMoveFile, "only_destination_folders", { values: ["/work"] });
    expect(decide("dropbox.move_file", destination, derived)).toBe("deny");
  });

  it("denies a move into /Work from outside it, on the source's folder from Dropbox", async () => {
    const derived = await facts("dropbox.move_file", { fromPath: DROPBOX_DEMO_PERSONAL_PATH, toPath: "/Work/t.txt" });
    expect(derived).toMatchObject({ top_folder: "/personal", to_top_folder: "/work", changes_top_folder: true });
    expect(decide("dropbox.move_file", onlyWork(dropboxMoveFile), derived)).toBe("deny");
  });

  it("checks a move's destination too wherever a rule names its path or folder", () => {
    expect(dropboxMoveFile.facts.path).toMatchObject({ alsoChecks: "to_path" });
    expect(dropboxMoveFile.facts.top_folder).toMatchObject({ alsoChecks: "to_top_folder" });
  });

  it("a folder moved to the root becomes its own top folder; a file moved there is in none", async () => {
    expect(await facts("dropbox.move_file", { fromPath: "/Work/Clients", toPath: "/Clients" })).toMatchObject({
      is_folder: true,
      to_path: "/clients",
      to_top_folder: "/clients",
    });
    expect(await facts("dropbox.move_file", { fromPath: DROPBOX_DEMO_PLAN_PATH, toPath: "/plan.md" })).toMatchObject({
      to_path: "/plan.md",
      to_top_folder: "/",
    });
  });

  it("matches a non-ASCII folder in any case", () => {
    const derived = dropboxUploadFile.derive(dropboxUploadFile.args.parse({ path: "/ÉQUIPE/Notes.md", content: "" }), {
      tenantVerifiedDomains: [],
    });
    expect(derived).toMatchObject({ path: "/équipe/notes.md", top_folder: "/équipe" });
    const row = presetCondition(dropboxUploadFile, "only_folders", { values: ["/Équipe"] });
    expect(decide("dropbox.upload_file", row, derived)).toBe("allow");
  });

  it.todo(
    'a Block rule on /personal also covers a search of the whole Dropbox - top_folder is "/" there, not an ' +
      "emptyMeansAll fact, so a root search that returns /Personal names passes such a rule",
  );

  it("is offered wherever a call names a place", () => {
    expect(
      Object.fromEntries(
        dropboxConnector.actions.map((action) => [action.id, (action.presets ?? []).map((p) => p.id)]),
      ),
    ).toEqual({
      "dropbox.search_files": ["only_folders"],
      "dropbox.list_folder": ["only_folders"],
      "dropbox.get_file": ["only_folders"],
      "dropbox.upload_file": ["only_folders"],
      "dropbox.move_file": ["only_folders", "only_destination_folders"],
      "dropbox.share_link": ["never_public_link", "only_folders"],
      "dropbox.delete_file": ["only_folders"],
    });
  });

  it("marks the path facts as lowercase", () => {
    for (const action of dropboxConnector.actions) {
      for (const field of conditionFields(action).filter((f) => /path|folder/.test(f.field) && f.kind === "text")) {
        expect(field.format, `${action.id} ${field.field}`).toBe("lower_case");
      }
    }
  });
});

describe("facts", () => {
  it("a folder's top folder is itself; a root file's is the root", () => {
    expect(dropboxTopFolder("/Work", true)).toBe("/work");
    expect(dropboxTopFolder("/Work/Q4/plan.md", false)).toBe("/work");
    expect(dropboxTopFolder("/notes.txt", false)).toBe("/");
    expect(dropboxTopFolder("", true)).toBe("/");
  });

  it("deleting a folder says it is a folder, from Dropbox", async () => {
    expect(await facts("dropbox.delete_file", { path: "/work/clients" })).toEqual({
      path: "/work/clients",
      top_folder: "/work",
      is_folder: true,
    });
  });

  it("an upload says whether it may replace a file", () => {
    const derive = (args: unknown) =>
      dropboxUploadFile.derive(dropboxUploadFile.args.parse(args), { tenantVerifiedDomains: [] });
    expect(derive({ path: "/Work/a.md", content: "x" })).toEqual({
      path: "/work/a.md",
      top_folder: "/work",
      overwrites: false,
    });
    expect(derive({ path: "/Work/a.md", content: "x", overwrite: true }).overwrites).toBe(true);
  });

  it("fails closed: derive throws without Dropbox's answer", () => {
    for (const action of [dropboxGetFile, dropboxMoveFile, dropboxShareLink, dropboxDeleteFile]) {
      const args = action.args.parse(action.example);
      expect(() => action.derive(args, { tenantVerifiedDomains: [] })).toThrow(/looked up/);
    }
    // A share link lookup that did not read the links is not enough.
    expect(() =>
      dropboxShareLink.derive(dropboxShareLink.args.parse({ path: "/a" }), {
        tenantVerifiedDomains: [],
        upstream: { pathLower: "/a", isFolder: false },
      }),
    ).toThrow(/looked up/);
  });
});

describe("paths", () => {
  it.each([
    ["an id", "id:abc123"],
    ["a namespace path", "ns:123/Work"],
    ["a relative path", "Work/plan.md"],
    ["the root", "/"],
    ["a trailing slash", "/Work/"],
    ["an empty segment", "/Work//plan.md"],
    ["a .. segment", "/Work/../Personal/Taxes 2025.txt"],
    ["a . segment", "/Work/./plan.md"],
    ["a backslash", "/Work\\plan.md"],
    ["a line break", "/Work/plan\n.md"],
    ["a blank segment", "/Work/ /plan.md"],
    ["a decomposed accent", "/Café"],
  ])("refuses %s", (_label, path) => {
    expect(dropboxPathSchema.safeParse(path).success).toBe(false);
  });

  it("accepts ordinary paths, spaces and accents included", () => {
    for (const path of ["/Work/Q4 plan.md", "/Café/menu.txt", "/a"]) expect(dropboxPathSchema.parse(path)).toBe(path);
  });

  it("reads an omitted or / folder as the root", () => {
    expect(dropboxSearchFiles.args.parse({ query: "x" }).folder).toBe("");
    expect(dropboxListFolder.args.parse({ folder: "/" }).folder).toBe("");
    expect(dropboxListFolder.args.safeParse({ folder: "id:abc" }).success).toBe(false);
  });

  it("checks both paths of a move", () => {
    const move = (fromPath: string, toPath: string) => dropboxMoveFile.args.safeParse({ fromPath, toPath }).success;
    expect(move("id:abc123", "/Work/a.md")).toBe(false);
    expect(move("/Work/a.md", "/Work/../Personal/a.md")).toBe(false);
    expect(move("/Work/a.md", "/Personal/")).toBe(false);
    expect(move("/Work/a.md", "/Cafe\u0301/a.md")).toBe(false);
  });

  it("refuses a folder with a trailing slash or a .. segment", () => {
    for (const folder of ["/Work/", "/Work/..", "//"]) {
      expect(dropboxSearchFiles.args.safeParse({ query: "x", folder }).success, folder).toBe(false);
    }
  });

  it("refuses a move to the same path, but allows a change of case", () => {
    expect(dropboxMoveFile.args.safeParse({ fromPath: "/a.md", toPath: "/a.md" }).success).toBe(false);
    expect(dropboxMoveFile.args.safeParse({ fromPath: "/a.md", toPath: "/A.md" }).success).toBe(true);
  });
});
