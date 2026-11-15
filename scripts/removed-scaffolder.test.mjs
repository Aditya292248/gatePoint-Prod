// The project scaffolder was removed. Fails if a tracked file still names it, so a
// stale doc link, workspace entry or Dockerfile COPY does not come back unnoticed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Built from parts so this file does not match itself.
const REMOVED_NAMES = ["create-" + "gatepoint-app", "create-" + "agent-gateway"];

// Changesets and generated changelogs are release history and may name removed packages.
function isHistory(path) {
  return path.startsWith(".changeset/") || /(^|\/)CHANGELOG\.md$/.test(path);
}

/** Returns "path:line: name" for every line outside release history that names a removed package. */
function findRemovedNameReferences(files) {
  const hits = [];
  for (const { path, text } of files) {
    if (isHistory(path)) continue;
    text.split("\n").forEach((line, index) => {
      for (const name of REMOVED_NAMES) {
        if (line.includes(name)) hits.push(`${path}:${index + 1}: ${name}`);
      }
    });
  }
  return hits;
}

function trackedFiles(root) {
  const paths = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  // Skips paths deleted from the working tree and non-files such as submodule directories.
  return paths
    .filter((path) => statSync(join(root, path), { throwIfNoEntry: false })?.isFile())
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
}

test("flags a removed package name outside release history", () => {
  const files = [
    { path: "README.md", text: "Intro\npnpm exec " + REMOVED_NAMES[0] + "\n" },
    { path: "gateway/Dockerfile", text: "COPY " + REMOVED_NAMES[1] + "-app/package.json ./\n" },
    { path: ".changeset/old.md", text: REMOVED_NAMES[0] },
    { path: "packages/policy/CHANGELOG.md", text: REMOVED_NAMES[1] },
  ];
  assert.deepEqual(findRemovedNameReferences(files), [
    `README.md:2: ${REMOVED_NAMES[0]}`,
    `gateway/Dockerfile:1: ${REMOVED_NAMES[1]}`,
  ]);
});

test("no tracked file references the removed scaffolder", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  assert.deepEqual(findRemovedNameReferences(trackedFiles(root)), []);
});
