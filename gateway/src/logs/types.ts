// The shape of one row of the Logs page (GET /v1/dashboard/logs) and of its detail
// (GET /v1/dashboard/logs/:logId).
//
// Extension point: today every row comes from a ToolCall (source "tool_call", logs/toolCallLogs.ts).
// A later source, such as guardrail events for prompts and local tools, adds its name to LogSource,
// its row kinds to LogType, and a reader that returns LogEntry rows ordered the same way (sort key,
// then id), merged by the route; `findings` carries what its detectors fired and renders as chips.
// The table renders whatever these unions hold, so adding a source does not change the table.

/** Where a row comes from. */
export type LogSource = "tool_call";

/** What a row records. Only tool_call rows exist yet; the others are reserved for prompt events. */
export type LogType = "tool_call" | "prompt" | "tool_result" | "local_tool";

/** Who produced the row's input: a person (a prompt), an agent (a tool call) or the model (its output). */
export type LogActorKind = "user" | "agent" | "llm";

/**
 * allowed: ran without asking. asked: waiting for a person. approved / denied / expired: a person was
 * asked and said yes, said no, or nobody answered in time. blocked: a rule refused it (before it ran,
 * or withheld its result). failed: it ran and failed. outcome_unknown: the gateway stopped while it
 * ran. A guardrail source adds its own (such as "redacted") here and in whereForStatus.
 */
export type LogStatus =
  "allowed" | "asked" | "approved" | "denied" | "expired" | "blocked" | "failed" | "outcome_unknown";

export const LOG_STATUSES: readonly LogStatus[] = [
  "allowed",
  "asked",
  "approved",
  "denied",
  "expired",
  "blocked",
  "failed",
  "outcome_unknown",
];

/** A detector that fired on the row, such as an email address or an API key. None yet. */
export interface LogFinding {
  /** Stable detector id, e.g. "pii.email". */
  detector: string;
  /** Plain label for the chip, e.g. "Email address". */
  label: string;
  /** How many matches, when the detector counts them. */
  count?: number;
  /** What the guardrail did about it. */
  action?: "flagged" | "redacted" | "blocked";
}

export interface LogEntry {
  /** The id the detail route takes: the tool call id for tool_call rows. */
  id: string;
  source: LogSource;
  type: LogType;
  /** ISO time the call was made. */
  at: string;
  /** Redacted one-line preview of the input; null when there is none. */
  input: string | null;
  /** Redacted one-line preview of the result, or the error or decision text. */
  output: string | null;
  /**
   * What `output` holds. restricted: the call returned a result, but results are shown only to
   * REVIEWER and up (Activity never shows a VIEWER tool results).
   */
  outputKind: "result" | "error" | "decision" | "none" | "restricted";
  actor: {
    kind: LogActorKind;
    agent: { id: string; name: string } | null;
    /** The workspace member the agent acted for, if still a member. */
    person: { id: string; name: string } | null;
  };
  action: { id: string; title: string } | null;
  connector: { id: string; name: string } | null;
  durationMs: number | null;
  status: LogStatus;
  /** Detectors that fired; absent until a guardrail source sets it. */
  findings?: LogFinding[];
}

export interface LogEvent {
  at: string;
  kind: string;
  /** The decision log's plain-language line, e.g. "Denied by Aditya in the dashboard". */
  line: string;
  tone: "allow" | "ask" | "block" | "info" | "neutral";
}

export interface LogDetail extends LogEntry {
  /** The full input, redacted and bounded (logs/preview.ts detailValue). */
  inputFull: { value: unknown; truncated: boolean };
  outputFull: { value: unknown; truncated: boolean } | null;
  /** The error, when it failed or was refused. */
  error: { code: string | null; message: string | null } | null;
  /** The facts the gateway derived from the args, as the policy saw them. */
  derived: Record<string, unknown>;
  /** The rule that decided, in plain words; null when none was recorded. */
  rule: string | null;
  approval: {
    status: "pending" | "approved" | "denied" | "expired";
    requestedAt: string;
    decidedAt: string | null;
    decidedBy: string | null;
    decidedVia: "dashboard" | "slack" | "system" | null;
  } | null;
  /** `at` is when it was requested. */
  timing: {
    startedAt: string | null;
    completedAt: string | null;
    durationMs: number | null;
    /** Time from the request to a person's decision, when one was asked. */
    approvalWaitMs: number | null;
  };
  /** The call's decision log entries, oldest first. */
  events: LogEvent[];
}
