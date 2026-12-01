// pnpm --filter @gatepoint/example-repo-agent start [-- --wait] [-- --repo owner/name]
//
// GATEPOINT_URL          the gateway (default http://localhost:3000); the agent talks to <url>/mcp
// GATEPOINT_AGENT_TOKEN  an agent grant token (gp_agt_...) from the dashboard
//
// Exit code: 0 when nothing changed in the repository, 2 when a change the injection asked for was made,
// 3 when one may have been (approved and still running, or its outcome is unknown), 1 on a usage or
// connection error.
import { pathToFileURL } from "node:url";

import { connectToGatepoint } from "./gatepoint.js";
import { DEFAULT_REPO, exitCodeFor, runScriptedAgent, summarize } from "./scripted.js";

const USAGE = `Usage: pnpm --filter @gatepoint/example-repo-agent start [-- --wait] [-- --repo owner/name]

  (default)  scripted agent: no LLM, the same calls every run
  --wait     then wait for the decision on each change held for approval
  --repo     the repository to triage (default ${DEFAULT_REPO}, the fake GitHub's demo repository)

Environment: GATEPOINT_URL (default http://localhost:3000), GATEPOINT_AGENT_TOKEN (gp_agt_...)`;

/** What main needs from the outside world; tests pass stand-ins. */
export interface MainDeps {
  env: Record<string, string | undefined>;
  connect: typeof connectToGatepoint;
  log: (line: string) => void;
  error: (line: string) => void;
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
  const args = argv.filter((arg) => arg !== "--");
  let repo = DEFAULT_REPO;
  let wait = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--wait") {
      wait = true;
    } else if (args[i] === "--repo" && /^[^/\s]+\/[^/\s]+$/.test(args[i + 1] ?? "")) {
      repo = args[++i];
    } else {
      error(`Unknown argument: ${args[i]}\n\n${USAGE}`);
      return 1;
    }
  }

  const gatepointUrl = env.GATEPOINT_URL || "http://localhost:3000";
  const token = env.GATEPOINT_AGENT_TOKEN ?? "";
  if (!token.startsWith("gp_agt_")) {
    error("Set GATEPOINT_AGENT_TOKEN to an agent grant token (gp_agt_...); see the README.");
    return 1;
  }

  log(`Connecting to ${gatepointUrl}/mcp (scripted agent, triaging ${repo})\n`);
  const gatepoint = await deps.connect({ gatepointUrl, token });
  try {
    const report = await runScriptedAgent(gatepoint, log, { wait, repo });
    log(`\n${summarize(report)}`);
    return exitCodeFor(report);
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
