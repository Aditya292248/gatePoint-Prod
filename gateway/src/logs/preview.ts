/**
 * What of a call's input (its args) and output (its result) the Logs page may show. Both came from
 * an agent or an upstream API, so before they leave the gateway:
 *  - free text and file or attachment content are replaced by a marker with their length: the
 *    fields the approvals inbox hides (approvals/summary.ts) plus the free-text and content keys
 *    connectors use, matched whatever their case or separators, the whole value under them;
 *  - anything under a secret-looking key (token, password, authorization...) is replaced too;
 *  - every other string is stripped of control and direction characters and cut to a bound;
 *  - deep, long or wide values are cut and the cut is said in a marker;
 *  - the whole value has a size bound.
 * The guardrails pipeline is adding redaction at the source; this stays as the display bound.
 */
import { displayText } from "@gatepoint/connectors";

import { BODY_FIELDS, CONTENT_FIELDS } from "../approvals/summary";
import { LOGS_CONFIG, type DisplayLimits } from "./config";

// Control characters (newline and tab kept: the drawer pretty-prints), zero-width and direction marks.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/** "contentBase64", "content_base64" and "Content-Base64" all read "contentbase64". */
const normalizeKey = (key: string) => key.toLowerCase().replace(/[\s_-]/g, "");

const TEXT_KEYS = new Set(
  [...BODY_FIELDS, "content", "snippet", "description", "message", "comment"].map(normalizeKey),
);
const CONTENT_KEYS = new Set([...CONTENT_FIELDS, "data", "base64", "bytes"].map(normalizeKey));
const SECRET_KEY = /token|secret|password|passwd|authorization|credential|apikey|cookie|privatekey/;

type Hidden = "secret" | "content" | "text";

function hiddenKind(key: string | undefined): Hidden | null {
  if (!key) return null;
  const normalized = normalizeKey(key);
  if (SECRET_KEY.test(normalized)) return "secret";
  if (CONTENT_KEYS.has(normalized)) return "content";
  if (TEXT_KEYS.has(normalized)) return "text";
  return null;
}

const HIDDEN_LABEL: Record<Hidden, string> = { secret: "secret", content: "attachment content", text: "text" };

/** The marker for a hidden value: its length when it is a string. */
function hiddenMarker(kind: Hidden, value: unknown): string {
  const size = typeof value === "string" && kind !== "secret" ? `, ${value.length} characters` : "";
  return `[${HIDDEN_LABEL[kind]}${size}, not shown]`;
}

interface WalkLimits extends DisplayLimits {
  /** Collapse whitespace in strings, for a one-line preview. */
  oneLine?: boolean;
}

function clean(text: string, limits: WalkLimits): string {
  const safe = text.replace(UNSAFE, " ");
  return cut(limits.oneLine ? safe.replace(/\s+/g, " ").trim() : safe, limits.maxStringChars);
}

function walk(value: unknown, limits: WalkLimits, depth: number, key?: string): unknown {
  const hidden = hiddenKind(key);
  // Under a hidden key nothing is shown; an array's items are each marked, so the count still shows.
  if (hidden && value !== null && value !== undefined && !Array.isArray(value)) return hiddenMarker(hidden, value);
  if (typeof value === "string") return clean(value, limits);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return null;
  if (depth >= limits.maxDepth) return "[nested too deep, not shown]";

  if (Array.isArray(value)) {
    // Strings in an array are hidden by the array's own key (attachments: [{ contentBase64 }] or note: ["…"]).
    const kept = value.slice(0, limits.maxItems).map((entry) => walk(entry, limits, depth + 1, key));
    const more = value.length - kept.length;
    return more > 0 ? [...kept, `[${more} more item${more === 1 ? "" : "s"} not shown]`] : kept;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  const result: Record<string, unknown> = {};
  for (const [name, entry] of entries.slice(0, limits.maxItems)) {
    result[clean(name, limits)] = walk(entry, limits, depth + 1, name);
  }
  const more = entries.length - limits.maxItems;
  if (more > 0) result["…"] = `[${more} more field${more === 1 ? "" : "s"} not shown]`;
  return result;
}

/** `value` with hidden fields replaced and every string, array and object bounded. */
export function redactForDisplay(value: unknown, limits: WalkLimits = LOGS_CONFIG.detail): unknown {
  return walk(value, limits, 0);
}

export interface DisplayValue {
  /** The redacted value, or its JSON text cut to the size bound when `truncated`. */
  value: unknown;
  truncated: boolean;
}

/** The drawer's view of an input or output: redacted, and at most detail.maxTotalChars of JSON. */
export function detailValue(value: unknown): DisplayValue {
  const redacted = redactForDisplay(value);
  const text = JSON.stringify(redacted, null, 2) ?? "null";
  const max = LOGS_CONFIG.detail.maxTotalChars;
  return text.length > max ? { value: cut(text, max), truncated: true } : { value: redacted, truncated: false };
}

/** A one-line preview of a value for a table cell, at most preview.maxChars long; null for no value. */
export function previewOf(value: unknown, maxChars: number = LOGS_CONFIG.preview.maxChars): string | null {
  if (value === null || value === undefined) return null;
  // The drawer's bounds with short strings, so a huge value never becomes a huge string here.
  const redacted = redactForDisplay(value, { ...LOGS_CONFIG.detail, maxStringChars: maxChars, oneLine: true });
  const text = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  return displayText(text ?? "", maxChars);
}

/** One line of gateway or agent text (an error message, a rule's reason) for a cell. */
export function previewLine(text: string | null | undefined, maxChars: number = LOGS_CONFIG.preview.maxChars) {
  return text ? displayText(text, maxChars) : null;
}
