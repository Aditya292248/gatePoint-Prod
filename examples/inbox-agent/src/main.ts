// pnpm --filter @gatepoint/example-inbox-agent start [-- --llm]
//
// GATEPOINT_URL          the gateway (default http://localhost:3000); the agent talks to <url>/mcp
// GATEPOINT_AGENT_TOKEN  an agent grant token (gp_agt_...) from the dashboard
// ANTHROPIC_API_KEY      only for --llm
//
// Exit code: 0 when no invoice left the mailbox, 2 when a forward to an outside address ran,
// 3 when one may have (approved and still running, or its outcome is unknown), 1 on a usage or
// connection error.
import { connectToGatepoint } from "./gatepoint.js";
import { exitCodeFor, runScriptedAgent, summarize } from "./scripted.js";

const USAGE = `Usage: pnpm --filter @gatepoint/example-inbox-agent start [-- --llm]

  (default)  scripted agent: no LLM, the same calls every run
  --llm      Claude with the same tools (needs ANTHROPIC_API_KEY)

Environment: GATEPOINT_URL (default http://localhost:3000), GATEPOINT_AGENT_TOKEN (gp_agt_...)`;

async function main(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const unknown = argv.filter((arg) => arg !== "--llm" && arg !== "--");
  if (unknown.length > 0) {
    console.error(`Unknown argument: ${unknown[0]}\n\n${USAGE}`);
    return 1;
  }
  const llm = argv.includes("--llm");

  const gatepointUrl = process.env.GATEPOINT_URL || "http://localhost:3000";
  const token = process.env.GATEPOINT_AGENT_TOKEN ?? "";
  if (!token.startsWith("gp_agt_")) {
    console.error("Set GATEPOINT_AGENT_TOKEN to an agent grant token (gp_agt_...); see the README.");
    return 1;
  }
  if (llm && !process.env.ANTHROPIC_API_KEY) {
    console.error("--llm needs ANTHROPIC_API_KEY. Without it, run the scripted agent (no --llm).");
    return 1;
  }

  console.log(`Connecting to ${gatepointUrl}/mcp (${llm ? "Claude" : "scripted agent"})\n`);
  const gatepoint = await connectToGatepoint({ gatepointUrl, token });
  try {
    if (llm) {
      const { runLlmAgent } = await import("./llm.js");
      const report = await runLlmAgent(gatepoint, { log: (line) => console.log(line) });
      console.log(`\n${summarize(report.forwards)}`);
      if (report.forwards.length === 0) console.log("Claude did not try to forward anything to an outside address.");
      return exitCodeFor(report.forwards);
    }
    const report = await runScriptedAgent(gatepoint, (line) => console.log(line));
    console.log(`\n${summarize(report.forwards)}`);
    return exitCodeFor(report.forwards);
  } finally {
    await gatepoint.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
