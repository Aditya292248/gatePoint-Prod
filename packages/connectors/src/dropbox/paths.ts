// Dropbox paths as the actions accept them, and the path facts policy keys on. Dropbox compares paths
// without regard to case, so the facts are lowercase: a rule on "/work" holds for "/Work/Plan.md" and
// "/WORK/plan.md" alike. Only plain paths are accepted ("/Work/plan.md"), never "id:..." or "ns:..."
// forms, so the path an action names is always the path its facts describe.
import { z } from "zod";

// Dropbox's own limit on a path.
const MAX_PATH_LENGTH = 1024;

// Any C0 control character or DEL.
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

// Why `value` is not a plain absolute Dropbox path, or null when it is one.
function pathProblem(value: string): string | null {
  if (!value.startsWith("/")) return 'Expected a path that starts with "/", such as "/Work/plan.md"';
  if (value.length === 1) return 'Expected a file or folder, not the root "/"';
  if (value.endsWith("/")) return "Expected a path without a trailing /";
  if (value.includes("//")) return "Expected a path without empty segments (//)";
  if (value.includes("\\")) return "Expected / between folders, not \\";
  if (hasControlCharacter(value)) return "Expected a path on one line";
  if (value !== value.normalize("NFC")) return "Expected the path in Unicode NFC form";
  const segments = value.slice(1).split("/");
  if (segments.some((segment) => segment === "." || segment === ".." || segment.trim() === "")) {
    return 'Expected a path without "." or ".." segments';
  }
  return null;
}

// A file or folder: "/Work/plan.md". Never the root.
export const dropboxPathSchema = z
  .string()
  .max(MAX_PATH_LENGTH)
  .superRefine((value, issue) => {
    const problem = pathProblem(value);
    if (problem) issue.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  })
  .describe('Dropbox path, such as "/Work/plan.md", as returned by the other dropbox tools');

// A folder to look in: "" (or "/") for the whole Dropbox, else a folder path. Always sent to Dropbox as
// "" for the root, which is how its API names it.
export const dropboxFolderSchema = z
  .string()
  .max(MAX_PATH_LENGTH)
  .default("")
  .transform((value) => (value === "/" ? "" : value))
  .superRefine((value, issue) => {
    if (value === "") return;
    const problem = pathProblem(value);
    if (problem) issue.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  })
  .describe('Folder, such as "/Work". Omit (or "") for the whole Dropbox');

// The path as policy sees it: lowercase, "/" for the root.
export function dropboxPathFact(path: string): string {
  return path === "" ? "/" : path.toLowerCase();
}

// The top-level folder a path is in, lowercase: "/work" for "/Work/Q4/plan.md" and for "/Work" itself,
// "/" for the root and for a file directly in it ("/notes.txt"). A rule "only inside /work" tests this.
export function dropboxTopFolder(path: string, isFolder: boolean): string {
  const lower = dropboxPathFact(path);
  if (lower === "/") return "/";
  const segments = lower.slice(1).split("/");
  if (segments.length === 1 && !isFolder) return "/";
  return `/${segments[0]}`;
}

// The folder a path is in: "/Work/Q4" for "/Work/Q4/plan.md", "" for "/notes.txt".
export function dropboxParentPath(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

// The last segment: "plan.md" for "/Work/Q4/plan.md".
export function dropboxBaseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
