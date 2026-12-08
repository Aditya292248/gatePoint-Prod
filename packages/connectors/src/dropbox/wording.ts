// How the dashboard words Dropbox's actions: the reviewer's sentence for a held call, its warnings, and
// the rule preview's line. File contents are never put into any of them.
import type { ActionWording, ApprovalFlag, DerivedFacts } from "../types.js";
import { displayText, quotedText } from "../wording.js";

const MAX_PATH = 120;

const pathText = (value: unknown) => quotedText(value === "" || value === undefined ? "/" : value, MAX_PATH);

// The folder a call works in, from its facts: `in /work` or `in the Dropbox root`.
function whereText(derived: DerivedFacts, field = "top_folder"): string {
  const folder = typeof derived[field] === "string" ? displayText(derived[field], 60) : "";
  return folder === "/" || folder === "" ? "in the Dropbox root" : `in ${folder}`;
}

const kindText = (derived: DerivedFacts) => (derived.is_folder === true ? "a folder" : "a file");

function folderFlag(derived: DerivedFacts): ApprovalFlag[] {
  return derived.is_folder === true ? [{ code: "whole_folder", label: "A whole folder" }] : [];
}

export const DROPBOX_WORDING = {
  searchFiles: {
    phrase: "search Dropbox",
    noun: "Dropbox search",
    quotedArg: "query",
    summary: (args) => `Search ${pathText(args.folder)} for ${quotedText(args.query)}`,
    preview: (derived) => `Search files ${whereText(derived)}`,
  },
  listFolder: {
    phrase: "list a Dropbox folder",
    noun: "Dropbox list",
    summary: (args) => `List ${pathText(args.folder)}${args.recursive === true ? " and its subfolders" : ""}`,
    preview: (derived) => `List a folder ${whereText(derived)}`,
  },
  getFile: {
    phrase: "read a Dropbox file",
    noun: "Dropbox read",
    summary: (args) => `Read ${pathText(args.path)}`,
    preview: (derived) => `Read ${kindText(derived)} ${whereText(derived)}`,
  },
  uploadFile: {
    phrase: "upload a file to Dropbox",
    noun: "Dropbox upload",
    quotedArg: "path",
    summary: (args) => `${args.overwrite === true ? "Upload, replacing" : "Upload"} ${pathText(args.path)}`,
    preview: (derived) =>
      [`Upload a file ${whereText(derived)}`, ...(derived.overwrites === true ? ["may replace a file"] : [])].join(
        " · ",
      ),
    flags: (derived) =>
      derived.overwrites === true ? [{ code: "overwrites_file", label: "May replace an existing file" }] : [],
  },
  moveFile: {
    phrase: "move a Dropbox file",
    noun: "Dropbox move",
    summary: (args) => `Move ${pathText(args.fromPath)} to ${pathText(args.toPath)}`,
    preview: (derived) => {
      const parts = [`Move ${kindText(derived)} ${whereText(derived)}`];
      if (derived.changes_top_folder === true) parts.push(`to ${whereText(derived, "to_top_folder").slice(3)}`);
      return parts.join(" ");
    },
    flags: (derived) => [
      ...folderFlag(derived),
      ...(derived.changes_top_folder === true ? [{ code: "leaves_folder", label: "Leaves its top-level folder" }] : []),
    ],
  },
  shareLink: {
    phrase: "create a Dropbox shared link",
    noun: "Dropbox share",
    summary: (args) => {
      const audience =
        args.audience === "team"
          ? "your team"
          : args.audience === "no_one"
            ? "people who already have access"
            : "anyone with the link";
      return `Create a link to ${pathText(args.path)} for ${audience}`;
    },
    preview: (derived) =>
      [
        `Share ${kindText(derived)} ${whereText(derived)}`,
        ...(derived.link_is_public === true ? ["anyone with the link can open it"] : []),
      ].join(" · "),
    flags: (derived) => [
      ...(derived.link_is_public === true ? [{ code: "public_link", label: "Anyone with the link" }] : []),
      ...folderFlag(derived),
    ],
  },
  deleteFile: {
    phrase: "delete a Dropbox file",
    noun: "Dropbox delete",
    summary: (args) => `Delete ${pathText(args.path)}`,
    preview: (derived) => `Delete ${kindText(derived)} ${whereText(derived)}`,
    flags: folderFlag,
  },
} satisfies Record<string, ActionWording>;
