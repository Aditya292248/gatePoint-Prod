/**
 * Minimal example demonstrating how to execute a plain fetch request without
 * Conduit. The caller can plug this into any orchestration layer.
 */
export const runMinimalHttpAgent = async (): Promise<void> => {
  const response = await fetch('https://example.org');

  console.log('Status', response.status);
};
