import { ConduitAgent, type ConduitAgentOptions } from "../../../src/agent.js";

/**
 * Minimal example demonstrating how to execute an HTTP tool call in just a
 * handful of lines. The caller can plug this into any orchestration layer.
 */
export const runMinimalHttpAgent = async (
  options: ConduitAgentOptions,
): Promise<void> => {
  const agent = new ConduitAgent(options);

  const result = await agent.http("https://example.org");
  const response = result.data.response;

  if (!response) {
    console.log(`No upstream response returned (status: ${result.status})`);
    return;
  }

  console.log("Status", response.status);
};
