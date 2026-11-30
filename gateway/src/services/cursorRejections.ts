// Reads a page cursor for an audit feed, and records a refused one as audit_log.cursor_rejected in
// the reader's own ops log: a cursor that is not this tenant's, or was edited, can be a probe.
// It can also be harmless (a page left open across a ROOT_ADMIN_TOKEN change), so one row per
// reader, feed and window is enough, and the cursor itself is never stored. The window is kept
// per gateway process, so with several instances each records at most one row per window.
import type { Request } from "express";

import { HttpError } from "../lib/errors";
import {
  INVALID_CURSOR_CODE,
  decodePageCursor,
  type PageCursorFeed,
  type PageCursorPosition,
  type PageCursorScope,
} from "../lib/pageCursor";
import type { TenantContext } from "../middleware/requireTenantRole";
import { AUDIT_EVENTS, extractAuditContext, logAuditEvent } from "./auditLog";

export const CURSOR_REJECTION_WINDOW_MS = 10 * 60 * 1000;
const MAX_TRACKED_READERS = 10_000;

/** When each reader/feed last had a refusal recorded. */
const lastRecorded = new Map<string, number>();

function shouldRecord(key: string, now: number): boolean {
  const last = lastRecorded.get(key);
  if (last !== undefined && now - last < CURSOR_REJECTION_WINDOW_MS) return false;
  if (lastRecorded.size >= MAX_TRACKED_READERS) {
    for (const [tracked, at] of lastRecorded) {
      if (now - at >= CURSOR_REJECTION_WINDOW_MS) lastRecorded.delete(tracked);
    }
    // Still full: forget the oldest half rather than grow without bound.
    if (lastRecorded.size >= MAX_TRACKED_READERS) {
      let drop = Math.floor(lastRecorded.size / 2);
      for (const tracked of lastRecorded.keys()) {
        if (drop-- <= 0) break;
        lastRecorded.delete(tracked);
      }
    }
  }
  lastRecorded.set(key, now);
  return true;
}

/** decodePageCursor for the request's tenant, recording a refusal before the 400 goes out. */
export async function readPageCursor<F extends PageCursorFeed>(
  req: Request,
  tenant: TenantContext,
  feed: F,
  filters: PageCursorScope["filters"],
  raw: string,
): Promise<PageCursorPosition[F]> {
  try {
    return decodePageCursor(feed, { tenantId: tenant.id, filters }, raw);
  } catch (error) {
    if (error instanceof HttpError && error.code === INVALID_CURSOR_CODE) {
      const key = JSON.stringify([tenant.id, tenant.actor.kind, tenant.actor.userId ?? null, feed]);
      if (shouldRecord(key, Date.now())) {
        await logAuditEvent(
          AUDIT_EVENTS.AUDIT_LOG_CURSOR_REJECTED,
          {
            tenantId: tenant.id,
            userId: tenant.actor.userId,
            success: false,
            errorCode: INVALID_CURSOR_CODE,
            metadata: { feed, actorKind: tenant.actor.kind, role: tenant.role },
          },
          extractAuditContext(req),
        );
      }
    }
    throw error;
  }
}
