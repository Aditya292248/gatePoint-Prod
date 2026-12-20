// Opaque keyset cursors for the audit feeds (GET /v1/dashboard/audit, GET /v1/audit-logs) and the
// Logs page (GET /v1/dashboard/logs).
//
// A cursor is `<payload>.<signature>`, both base64url:
//   payload    JSON { v: 1, p: position }: where the next page starts (strictly before this entry,
//              newest first), never an offset, so entries written between two page loads (or by
//              the read itself) cannot shift a later page.
//   signature  HMAC-SHA256, truncated to 128 bits, over the feed, the tenant id, the normalized
//              filters and the payload, with a key derived from ROOT_ADMIN_TOKEN.
// So a cursor cannot be forged or edited, names neither its tenant nor its filters, and is only
// accepted by the feed, tenant and filters it was issued for. Anything else (another tenant or
// feed, other filters, an edited or truncated cursor, garbage) is refused with the same 400
// invalid_cursor, so the error says nothing about where a cursor came from. The position is
// checked again after the signature, so even a signed cursor can only hold a seq or id Postgres
// accepts. Changing ROOT_ADMIN_TOKEN ends every cursor handed out: readers start from page 1.
// Queries stay scoped by the request's own tenant whatever a cursor holds.
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "crypto";
import { z } from "zod";

import { HttpError } from "./errors";

export type PageCursorFeed = "decision-log" | "audit-log" | "logs";

/**
 * Where each feed's next page starts: strictly before this entry, newest first. The logs feed pages
 * in the order its filters name (sort and order are filters, so a cursor keeps them): k is the last
 * row's sort key (an ISO time, a duration in ms, or null for a call without one).
 */
export interface PageCursorPosition {
  "decision-log": { seq: string };
  "audit-log": { at: string; id: string };
  logs: { k: string | null; id: string };
}

/** The filters a page was read with: a cursor only pages the same filters. */
export type PageCursorFilters = Record<string, string | readonly string[] | undefined>;

/** What a cursor is bound to besides its feed. */
export interface PageCursorScope {
  tenantId: string;
  filters: PageCursorFilters;
}

export const INVALID_CURSOR_CODE = "invalid_cursor";

const MAX_CURSOR_LENGTH = 512;
const SIGNATURE_BYTES = 16;
const CURSOR_SHAPE = /^[A-Za-z0-9_-]{1,480}\.[A-Za-z0-9_-]{22}$/;

const positionSchemas: { [F in PageCursorFeed]: z.ZodType<PageCursorPosition[F]> } = {
  // At most 18 digits: always within Postgres bigint.
  "decision-log": z.object({ seq: z.string().regex(/^(0|[1-9]\d{0,17})$/) }).strict(),
  "audit-log": z
    .object({
      at: z.string().datetime({ precision: 3 }),
      // AuditLog ids are cuids: lowercase letters and digits.
      id: z.string().regex(/^[a-z0-9]{1,64}$/),
    })
    .strict(),
  logs: z
    .object({
      k: z.union([z.string().datetime({ precision: 3 }), z.string().regex(/^(0|[1-9]\d{0,9})$/), z.null()]),
      // ToolCall ids: cuids, or the ids older rows and tests were created with.
      id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    })
    .strict(),
};

const payloadSchema = z.object({ v: z.literal(1), p: z.unknown() }).strict();

let cachedKey: { secret: string; key: Buffer } | null = null;
let fallbackSecret: string | null = null;

/** HKDF of ROOT_ADMIN_TOKEN (required by config); a per-process key if it is ever unset. */
function signingKey(): Buffer {
  const secret = process.env.ROOT_ADMIN_TOKEN || (fallbackSecret ??= randomBytes(32).toString("base64url"));
  if (cachedKey?.secret !== secret) {
    cachedKey = {
      secret,
      key: Buffer.from(hkdfSync("sha256", secret, "gatepoint", "page-cursor/v1", 32)),
    };
  }
  return cachedKey.key;
}

/** Filters with undefined dropped, keys sorted and lists sorted and deduplicated. */
function normalizeFilters(filters: PageCursorFilters): string {
  const entries = Object.entries(filters)
    .filter((entry): entry is [string, string | readonly string[]] => entry[1] !== undefined)
    .map(([key, value]): [string, string | string[]] => [
      key,
      typeof value === "string" ? value : [...new Set(value)].sort(),
    ])
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  return JSON.stringify(entries);
}

function sign(feed: PageCursorFeed, scope: PageCursorScope, payload: string): Buffer {
  return createHmac("sha256", signingKey())
    .update(JSON.stringify([feed, scope.tenantId, normalizeFilters(scope.filters), payload]))
    .digest()
    .subarray(0, SIGNATURE_BYTES);
}

const invalidCursor = () =>
  new HttpError(
    400,
    INVALID_CURSOR_CODE,
    "cursor is not a cursor from this feed and these filters: start again from the first page.",
  );

export function encodePageCursor<F extends PageCursorFeed>(
  feed: F,
  scope: PageCursorScope,
  position: PageCursorPosition[F],
): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, p: position })).toString("base64url");
  return `${payload}.${sign(feed, scope, payload).toString("base64url")}`;
}

/** The position in `raw`, if it was issued for this feed, tenant and filters; otherwise 400 invalid_cursor. */
export function decodePageCursor<F extends PageCursorFeed>(
  feed: F,
  scope: PageCursorScope,
  raw: string,
): PageCursorPosition[F] {
  if (raw.length > MAX_CURSOR_LENGTH || !CURSOR_SHAPE.test(raw)) throw invalidCursor();

  const [payload, signature] = raw.split(".");
  const given = Buffer.from(signature, "base64url");
  // Only the exact encoding this module produces: Buffer.from ignores stray trailing bits.
  if (given.toString("base64url") !== signature || given.length !== SIGNATURE_BYTES) throw invalidCursor();
  if (!timingSafeEqual(given, sign(feed, scope, payload))) throw invalidCursor();

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  const envelope = payloadSchema.safeParse(parsed);
  if (!envelope.success) throw invalidCursor();
  const position = positionSchemas[feed].safeParse(envelope.data.p);
  if (!position.success) throw invalidCursor();
  return position.data;
}
