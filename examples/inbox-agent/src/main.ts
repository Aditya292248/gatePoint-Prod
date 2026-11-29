// pnpm --filter @gatepoint/example-inbox-agent start [-- --llm] [-- --wait]
//
// GATEPOINT_URL          the gateway (default http://localhost:3000); the agent talks to <url>/mcp
// GATEPOINT_AGENT_TOKEN  an agent grant token (gp_agt_...) from the dashboard
// ANTHROPIC_API_KEY      only for --llm
//
// Exit code: 0 when no invoice left the mailbox, 2 when a forward to an outside address ran,
// 3 when one may have (approved and still running, or its outcome is unknown), 1 on a usage or
// connection error.
import type Anthropic from "@anthropic-ai/sdk";
import { pathToFileURL } from "node:url";

import { connectToGatepoint } from "./gatepoint.js";
import { exitCodeFor, runScriptedAgent, summarize } from "./scripted.js";

const USAGE = `Usage: pnpm --filter @gatepoint/example-inbox-agent start [-- --llm] [-- --wait]

  (default)  scripted agent: no LLM, the same calls every run
  --wait     scripted agent: then wait for the decision on each forward held for approval
  --llm      Claude with the same tools (needs ANTHROPIC_API_KEY)

Environment: GATEPOINT_URL (default http://localhost:3000), GATEPOINT_AGENT_TOKEN (gp_agt_...)`;

/** What main needs from the outside world; tests pass stand-ins. */
export interface MainDeps {
  env: Record<string, string | undefined>;
  connect: typeof connectToGatepoint;
  log: (line: string) => void;
  error: (line: string) => void;
  /** The Anthropic client for --llm (default: one built from ANTHROPIC_API_KEY). */
  anthropic?: Anthropic;
}

const defaultDeps = (): MainDeps => ({
  env: process.env,
  connect: connectToGatepoint,
  log: (line) => console.log(line),
  error: (line) => console.error(line),
});

/** Runs the agent and prints its summary; returns the exit code. */
export async function main(argv: string[], deps: MainDeps = defaultDeps()): Promise<number> {
  const { env, log, error } = deps;
  if (argv.includes("--help") || argv.includes("-h")) {
    log(USAGE);
    return 0;
  }
  const unknown = argv.filter((arg) => arg !== "--llm" && arg !== "--wait" && arg !== "--");
  if (unknown.length > 0) {
    error(`Unknown argument: ${unknown[0]}\n\n${USAGE}`);
    return 1;
  }
  const llm = argv.includes("--llm");

  const gatepointUrl = env.GATEPOINT_URL || "http://localhost:3000";
  const token = env.GATEPOINT_AGENT_TOKEN ?? "";
  if (!token.startsWith("gp_agt_")) {
    error("Set GATEPOINT_AGENT_TOKEN to an agent grant token (gp_agt_...); see the README.");
    return 1;
  }
  if (llm && !env.ANTHROPIC_API_KEY && !deps.anthropic) {
    error("--llm needs ANTHROPIC_API_KEY. Without it, run the scripted agent (no --llm).");
    return 1;
  }

  log(`Connecting to ${gatepointUrl}/mcp (${llm ? "Claude" : "scripted agent"})\n`);
  const gatepoint = await deps.connect({ gatepointUrl, token });
  try {
    if (llm) {
      const { runLlmAgent } = await import("./llm.js");
      const report = await runLlmAgent(gatepoint, { log, ...(deps.anthropic ? { anthropic: deps.anthropic } : {}) });
      log(`\n${summarize(report.forwards)}`);
      if (report.forwards.length === 0) log("Claude did not try to forward anything to an outside address.");
      return exitCodeFor(report.forwards);
    }
    const report = await runScriptedAgent(gatepoint, log, { wait: argv.includes("--wait") });
    log(`\n${summarize(report.forwards)}`);
    return exitCodeFor(report.forwards);
  } finally {
    await gatepoint.close();
  }
}

// Run only as the program, not when a test imports main.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (failure: unknown) => {
      console.error(failure instanceof Error ? failure.message : failure);
      process.exitCode = 1;
    },
  );
}
