import { ConduitAgent, type ConduitAgentOptions } from "../agent.js";

/**
 * Minimal example demonstrating how to execute an HTTP tool call in just a
 * handful of lines. The caller can plug this into any orchestration layer.
 */
export const runMinimalHttpAgent = async (
  options: ConduitAgentOptions,
): Promise<void> => {
  const agent = new ConduitAgent(options);

  const result = await agent.invokeHttp({ url: "https://example.org" });

  console.log("Status", result.data.response.status);
};
