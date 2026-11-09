// Keeps the engine pure: no database, no HTTP framework, no gateway code.
// The ESLint rule "gatepoint/policy-boundary" checks the same thing at lint time.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(srcDir, "..", "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
};
const FORBIDDEN = /^(@prisma\/|prisma$|express($|-)|@gatepoint\/gateway)|\/gateway\//;

function importsOf(file: string): string[] {
  const source = readFileSync(join(srcDir, file), "utf8");
  return [...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
}

describe("@gatepoint/policy boundary", () => {
  const sourceFiles = readdirSync(srcDir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

  it("declares no database, HTTP or gateway dependencies", () => {
    const deps = Object.keys(pkg.dependencies ?? {});
    expect(deps.filter((d) => FORBIDDEN.test(d))).toEqual([]);
  });

  it("imports only relative files and its declared dependencies", () => {
    expect(sourceFiles.length).toBeGreaterThan(0);
    const declared = new Set(Object.keys(pkg.dependencies ?? {}));
    const offending = sourceFiles.flatMap((file) =>
      importsOf(file)
        .filter((spec) => FORBIDDEN.test(spec) || (!spec.startsWith(".") && !declared.has(spec)))
        .map((spec) => `${file}: ${spec}`),
    );
    expect(offending).toEqual([]);
  });
});
