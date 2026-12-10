// Limits for the Logs page API (routes/dashboard/logs.ts): page sizes and how much of a call's
// input and output a row preview and the detail view may show. Everything the logs code bounds
// reads its number from here, so changing a limit is a one-line change.
export const LOGS_CONFIG = {
  page: {
    /** Rows per page when the request names no limit. */
    defaultSize: 50,
    /** The largest limit a request may ask for. */
    maxSize: 100,
  },
  /** The one-line Input and Output previews in the table. */
  preview: {
    /** Longest preview, in characters, ellipsis included. */
    maxChars: 160,
  },
  /** The pretty-printed input and output in the detail drawer. */
  detail: {
    /** Longest string value kept; a longer one is cut and ends with an ellipsis. */
    maxStringChars: 2000,
    /** Longest object key kept. */
    maxKeyChars: 120,
    /** Deeper values are replaced by a marker. */
    maxDepth: 8,
    /** Items kept per array; the rest are counted in a marker. */
    maxArrayItems: 50,
    /** Fields kept per object; the rest are counted in a marker. */
    maxObjectKeys: 60,
    /** Longest JSON text of the whole value; past it the value is sent as cut text. */
    maxTotalChars: 32_000,
  },
  /** Decision log entries shown for one call in the drawer: a call has a handful. */
  maxEventsPerCall: 50,
} as const;

/** Bounds for one redaction walk (logs/preview.ts). */
export interface DisplayLimits {
  maxStringChars: number;
  maxKeyChars: number;
  maxDepth: number;
  maxArrayItems: number;
  maxObjectKeys: number;
}
