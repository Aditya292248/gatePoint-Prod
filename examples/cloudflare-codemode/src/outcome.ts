// Turns Gatepoint's answer to one tools/call into what the sandbox script gets back. No Workers or
// Code Mode imports, so the tests run in Node.
//
// When an action did not run (or has not run yet), Gatepoint answers with a status object in
// structuredContent: { status, approval_id?, retry_after_seconds?, ... } (gateway/src/mcp/results.ts).
// approval_pending and approved_running are normal results; the rest are error results. Code Mode's
// default McpConnector throws on every error result and keeps only its text, so a script could not
// tell a denial from a typo or read the reason. Here every status object comes back as a value.

/** Every status Gatepoint returns when the action's own result is not there. */
export const GATEPOINT_STATUSES = [
  "denied",
  "approval_pending",
  "approved_running",
  "expired",
  "failed",
  "outcome_unknown",
  "connection_required",
  "rate_limited",
] as const;

/** Structural MCP CallToolResult (SDK v1 and v2 agree on these fields). */
export interface CallToolResultLike {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
}

/** The value's Gatepoint status, if it looks like one of Gatepoint's status objects. */
export function gatepointStatus(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const status = (value as { status?: unknown }).status;
  return typeof status === "string" && (GATEPOINT_STATUSES as readonly string[]).includes(status) ? status : undefined;
}

/**
 * What one call returns inside the sandbox: the action's result, or Gatepoint's status object. Throws
 * only for errors that are not a Gatepoint status (invalid arguments, an unknown tool), which the
 * script may fix and retry.
 */
export function toSandboxValue(result: CallToolResultLike): unknown {
  const text = (result.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n");
  if (result.isError) {
    // An action's own result is never an error result, so a status object here is Gatepoint's.
    if (gatepointStatus(result.structuredContent)) return result.structuredContent;
    throw new Error(text || "Gatepoint returned an error without a message.");
  }
  if (result.structuredContent != null) return result.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
