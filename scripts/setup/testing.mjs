// Helpers the setup scripts' tests share.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv, run } from "./env.mjs";
import { ROOT } from "./paths.mjs";

/** A repository file's text. */
export const read = (file) => readFileSync(path.join(ROOT, file), "utf8");

/** Runs fn in a temporary root that holds a copy of .env.example, then removes it. */
export function withTempRoot(fn, prefix = "gatepoint-env-") {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    copyFileSync(path.join(ROOT, ".env.example"), path.join(root, ".env.example"));
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Runs env.mjs in a temp root; returns what it logged and the .env it wrote (or null). */
export function setup(root, argv, existing) {
  if (existing !== undefined) writeFileSync(path.join(root, ".env"), existing);
  const lines = [];
  run({ root, argv, log: (line) => lines.push(line) });
  const file = path.join(root, ".env");
  return { out: lines.join("\n"), env: existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : null };
}
