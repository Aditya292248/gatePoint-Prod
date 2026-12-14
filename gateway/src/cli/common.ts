// What the operator commands (cli/demo.ts, cli/signupInvite.ts) share.
import { pathToFileURL } from "url";

import { prisma } from "../prisma";

/** A mistake in how the command was run: its message is printed without a stack trace. */
export class CliError extends Error {}

/** The value after `--name`, or undefined when the flag is absent. */
export function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new CliError(`${name} needs a value.`);
  return value;
}

/** A timestamp to the second, or "-". */
export const iso = (date: Date | null) => (date ? date.toISOString().replace(/\.\d{3}Z$/, "Z") : "-");

/** Runs the command when `moduleUrl` is the entry point (not when a test imports it). */
export function runIfMain(moduleUrl: string, run: (argv: string[]) => Promise<void>): void {
  if (moduleUrl !== pathToFileURL(process.argv[1] ?? "").href) return;
  run(process.argv.slice(2))
    .then(() => prisma.$disconnect())
    .catch(async (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      await prisma.$disconnect().catch(() => undefined);
      process.exit(1);
    });
}
