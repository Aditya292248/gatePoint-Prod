import "@conduit/partner-sdk/fetch-auto";

/**
 * Minimal example demonstrating how an existing fetch call is automatically
 * routed through Conduit once the decorator is imported.
 */
export const runMinimalHttpAgent = async (): Promise<void> => {
  const response = await fetch("https://example.org");

  console.log("Status", response.status);
};
