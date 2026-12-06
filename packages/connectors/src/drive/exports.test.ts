// The Drive folder can be added to src/index.ts with one `export *` line and nothing clashes. Until the
// wiring PR adds that line, the conformance suite does not see this folder, so these two checks stand in:
// the runtime one mirrors conformance's "no two folders export the same name"; the compile one is the
// TS2308 error `export *` gives for any clash, type-only names included.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..");

describe("drive exports next to src/index.ts", () => {
  it("export no name that src/index.ts already exports", async () => {
    const root = (await import("../index.js")) as Record<string, unknown>;
    const drive = (await import("./index.js")) as Record<string, unknown>;
    const clashes = Object.keys(drive).filter((name) => name in root);
    expect(clashes).toEqual([]);
  });

  it("compile under `export *` beside src/index.ts with no TS2308", () => {
    const configPath = join(srcDir, "..", "tsconfig.json");
    const config = ts.getParsedCommandLineOfConfigFile(
      configPath,
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
          throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
        },
      },
    );
    if (!config) throw new Error(`Cannot read ${configPath}`);

    // A virtual module in this folder, so its relative imports resolve like src/index.ts's would.
    const checkPath = join(here, "__export_check__.ts").replace(/\\/g, "/");
    const source = 'export * from "../index.js";\nexport * from "./index.js";\n';
    const host = ts.createCompilerHost(config.options);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion, ...rest) =>
      fileName.replace(/\\/g, "/") === checkPath
        ? ts.createSourceFile(fileName, source, languageVersion)
        : getSourceFile(fileName, languageVersion, ...rest);
    const fileExists = host.fileExists.bind(host);
    host.fileExists = (fileName) => fileName.replace(/\\/g, "/") === checkPath || fileExists(fileName);

    const program = ts.createProgram({ rootNames: [checkPath], options: { ...config.options, noEmit: true }, host });
    const checkFile = program.getSourceFile(checkPath);
    const messages = ts
      .getPreEmitDiagnostics(program, checkFile)
      .map((diagnostic) => `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
    expect(messages).toEqual([]);
  }, 60_000);
});
