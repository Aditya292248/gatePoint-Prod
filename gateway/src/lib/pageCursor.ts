// Opaque keyset cursors for the audit feeds (GET /v1/dashboard/audit, GET /v1/audit-logs).
//
// A cursor is base64url JSON { v: 1, f: feed, t: tenant tag, p: position }: where the next page
// starts, never an offset, so entries written between two page loads (or by the read itself)
// cannot shift a later page. The tenant tag is a hash of the tenant id, so a cursor names no
// tenant; a cursor for another tenant or the other feed is refused exactly like garbage (400
// invalid_cursor), so the error says nothing about where the cursor came from. Queries stay
// scoped by the request's own tenant whatever a cursor holds: the tag only turns a misplaced
// cursor into a clear error.
import { createHash } from "crypto";
import { z } from "zod";

import { HttpError } from "./errors";

export type PageCursorFeed = "decision-log" | "audit-log";

/** Where each feed's next page starts: strictly before this entry, newest first. */
export interface PageCursorPosition {
  "decision-log": { seq: string };
  "audit-log": { at: string; id: string };
}

const MAX_CURSOR_LENGTH = 512;

const positionSchemas: { [F in PageCursorFeed]: z.ZodType<PageCursorPosition[F]> } = {
  "decision-log": z.object({ seq: z.string().regex(/^(0|[1-9]\d{0,17})$/) }).strict(),
  "audit-log": z
    .object({
      at: z.string().datetime({ precision: 3 }),
      id: z.string().min(1).max(128),
    })
    .strict(),
};

const envelopeSchema = z.object({ v: z.literal(1), f: z.string(), t: z.string(), p: z.unknown() }).strict();

const tenantTag = (tenantId: string) => createHash("sha256").update(tenantId).digest("base64url").slice(0, 22);

const invalidCursor = () =>
  new HttpError(400, "invalid_cursor", "cursor is not a cursor from this feed: start again from the first page.");

export function encodePageCursor<F extends PageCursorFeed>(
  feed: F,
  tenantId: string,
  position: PageCursorPosition[F],
): string {
  return Buffer.from(JSON.stringify({ v: 1, f: feed, t: tenantTag(tenantId), p: position })).toString("base64url");
}

/** The position in `raw`, if it was issued for this feed and tenant; otherwise 400 invalid_cursor. */
export function decodePageCursor<F extends PageCursorFeed>(
  feed: F,
  tenantId: string,
  raw: string,
): PageCursorPosition[F] {
  if (!raw || raw.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) throw invalidCursor();

  const bytes = Buffer.from(raw, "base64url");
  // Only the exact encoding this module produces: Buffer.from ignores stray trailing bits.
  if (bytes.toString("base64url") !== raw) throw invalidCursor();

  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw invalidCursor();
  }

  const envelope = envelopeSchema.safeParse(parsed);
  if (!envelope.success || envelope.data.f !== feed || envelope.data.t !== tenantTag(tenantId)) {
    throw invalidCursor();
  }
  const position = positionSchemas[feed].safeParse(envelope.data.p);
  if (!position.success) throw invalidCursor();
  return position.data;
}
