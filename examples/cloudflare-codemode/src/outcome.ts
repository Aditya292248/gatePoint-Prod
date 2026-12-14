// Reads Gatepoint's answer to one tools/call and turns it into what the sandbox gets back. Pure: no
// Workers or Code Mode imports, so the tests run in Node.
//
// Gatepoint answers a call whose action did not run (or whose result it withheld) with a status object
// in structuredContent: {status, approval_id?, retry_after_seconds?, ...} (gateway/src/mcp/results.ts).
// Error results also end with a text line `gatepoint_status: {json}` carrying the same object, for
// clients that drop structuredContent. approval_pending and approved_running are not error results.
//
// Code Mode's default McpConnector throws on every error result and keeps only its text, so the
// generated script could not tell a denial from a typo in the arguments, or read the approval_id. This
// module instead returns `{ gatepoint: GatepointOutcome }` for every Gatepoint status, and throws only
// for errors that are not a Gatepoint decision (invalid arguments, an unknown tool).

/** Every status Gatepoint puts in a result when the action's own result is not returned. */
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

export type GatepointStatus = (typeof GATEPOINT_STATUSES)[number];

/** The statuses Gatepoint returns as a normal (non-error) result: the call is waiting or running. */
const NON_ERROR_STATUSES: readonly string[] = ["approval_pending", "approved_running"];

/** Prefix of the last text line of an error result (the `gatepoint_status` line). */
export const STATUS_LINE_PREFIX = "gatepoint_status:";

/** The key the sandbox checks: present exactly when the action's result is not there. */
export const OUTCOME_KEY = "gatepoint";

export interface GatepointOutcome {
  /** One of GATEPOINT_STATUSES; a newer gateway may send a status this list does not have yet. */
  status: GatepointStatus | (string & {});
  /** Gatepoint's explanation, written for the model: what happened and what to do next. */
  message: string;
  /** approval_pending, approved_running: pass it to gatepoint_await_approval. */
  approval_id?: string;
  /** rate_limited: how long to wait before calling again. */
  retry_after_seconds?: number;
  /** Who refused a denied call, or why a call failed. */
  code?: string;
  reason?: string;
  /** Gatepoint's record of the call (its Logs page). */
  tool_call_id?: string;
}

/** What one Gatepoint tool call returns inside the sandbox when the action did not return its result. */
export type GatepointOutcomeResult = { [OUTCOME_KEY]: GatepointOutcome };

/** Structural MCP CallToolResult (SDK v1 and v2 agree on these fields). */
export interface CallToolResultLike {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export type ReadResult =
  /** The action ran: its result (structuredContent, else the text parsed as JSON, else the text). */
  | { kind: "result"; value: unknown }
  /** Gatepoint did not return the action's result: it is waiting, refused, limited or failed. */
  | { kind: "outcome"; outcome: GatepointOutcome }
  /** An error that is not a Gatepoint decision, such as invalid arguments. */
  | { kind: "error"; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textParts(result: CallToolResultLike): string[] {
  return (result.content ?? []).filter((part) => part.type === "text").map((part) => part.text ?? "");
}

/** Splits the trailing `gatepoint_status: {json}` line off the text, if there is one that parses. */
function splitStatusLine(text: string): { message: string; status: Record<string, unknown> | undefined } {
  const lines = text.trimEnd().split("\n");
  const last = lines.at(-1)?.trim() ?? "";
  if (!last.startsWith(STATUS_LINE_PREFIX)) return { message: text.trim(), status: undefined };
  try {
    const parsed: unknown = JSON.parse(last.slice(STATUS_LINE_PREFIX.length));
    if (isRecord(parsed) && typeof parsed.status === "string") {
      return { message: lines.slice(0, -1).join("\n").trim(), status: parsed };
    }
  } catch {
    // Not JSON: leave the line in the message.
  }
  return { message: text.trim(), status: undefined };
}

function toOutcome(status: Record<string, unknown>, message: string): GatepointOutcome {
  const outcome: GatepointOutcome = {
    status: String(status.status),
    message: message || (typeof status.message === "string" ? status.message : `Gatepoint: ${String(status.status)}`),
  };
  for (const key of ["approval_id", "code", "reason", "tool_call_id"] as const) {
    if (typeof status[key] === "string") outcome[key] = status[key];
  }
  if (typeof status.retry_after_seconds === "number") outcome.retry_after_seconds = status.retry_after_seconds;
  return outcome;
}

/** Reads a tools/call result from Gatepoint. Never throws. */
export function readGatepointResult(result: CallToolResultLike): ReadResult {
  const { message, status: statusLine } = splitStatusLine(textParts(result).join("\n"));
  const structured = isRecord(result.structuredContent) ? result.structuredContent : undefined;

  if (result.isError) {
    // On an error result any status object is Gatepoint's: the action's own result is never an error.
    const status = typeof structured?.status === "string" ? structured : statusLine;
    if (status) return { kind: "outcome", outcome: toOutcome(status, message) };
    return { kind: "error", message: message || "Gatepoint returned an error without a message." };
  }

  // A successful action's result can have its own `status` field (a pull request's, a job's), so a
  // non-error result counts as Gatepoint's only for the two non-error statuses, with an approval_id.
  for (const status of [structured, statusLine]) {
    if (status && NON_ERROR_STATUSES.includes(String(status.status)) && typeof status.approval_id === "string") {
      return { kind: "outcome", outcome: toOutcome(status, message) };
    }
  }

  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    return { kind: "result", value: result.structuredContent };
  }
  const content = result.content ?? [];
  if (content.length === 0 || !content.every((part) => part.type === "text")) {
    return { kind: "result", value: result };
  }
  const text = textParts(result).join("\n");
  try {
    return { kind: "result", value: JSON.parse(text) };
  } catch {
    return { kind: "result", value: text };
  }
}

// --- Output schema ----------------------------------------------------------------------------------

type JsonSchema = Record<string, unknown>;

/** The `{ gatepoint: {...} }` branch, as Code Mode shows it to the model in codemode.describe(). */
export const OUTCOME_RESULT_SCHEMA: JsonSchema = {
  type: "object",
  description:
    "Returned instead of the action's result when Gatepoint did not run it, has not run it yet, or withheld its result.",
  properties: {
    [OUTCOME_KEY]: {
      type: "object",
      properties: {
        status: { type: "string", enum: [...GATEPOINT_STATUSES] },
        message: { type: "string", description: "What happened and what to do next." },
        approval_id: { type: "string", description: "approval_pending, approved_running" },
        retry_after_seconds: { type: "integer", description: "rate_limited" },
        code: { type: "string" },
        reason: { type: "string" },
        tool_call_id: { type: "string" },
      },
      required: ["status", "message"],
    },
  },
  required: [OUTCOME_KEY],
};

/** Gatepoint's own status-object branch (outputSchema.ts GATEPOINT_STATUS_SCHEMA), which this module replaces. */
function isGatepointStatusSchema(schema: unknown): boolean {
  if (!isRecord(schema) || !isRecord(schema.properties)) return false;
  const status = schema.properties.status;
  return isRecord(status) && Array.isArray(status.enum) && status.enum.includes("approval_pending");
}

/**
 * Gatepoint declares each tool's output as `anyOf: [ActionResult, GatepointStatus]`. The sandbox gets
 * `ActionResult | { gatepoint: GatepointOutcome }` instead, so the declared type says the same.
 */
export function withOutcomeSchema(schema: unknown): JsonSchema {
  let branches: unknown[] = [];
  if (isRecord(schema)) {
    branches = Array.isArray(schema.anyOf)
      ? schema.anyOf.filter((branch) => !isGatepointStatusSchema(branch))
      : [schema];
  }
  return {
    description:
      "The action's result, or { gatepoint: { status, message, ... } } when Gatepoint did not return it. Check result.gatepoint first.",
    anyOf: [...(branches.length > 0 ? branches : [{}]), OUTCOME_RESULT_SCHEMA],
  };
}
