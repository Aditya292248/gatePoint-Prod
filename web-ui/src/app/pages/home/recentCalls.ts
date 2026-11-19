// The latest tool calls for Home's "Recent" card, from the decision log (GET /v1/dashboard/audit).
import { fetchAuditPage } from '../../data/audit';
import { groupEntries, type AuditGroup } from '../activity/timeline';

/** Entries that belong to a tool call; rule and connection changes are left to the Activity page. */
const CALL_KINDS = [
  'call.requested',
  'policy.decided',
  'approval.requested',
  'approval.decided',
  'call.executed',
  'call.outcome_unknown',
].join(',');

const ENTRIES = 30;
export const RECENT_CALLS = 5;

/** The newest tool calls, newest first, each with where it ended up. */
export async function fetchRecentCalls(): Promise<AuditGroup[]> {
  const page = await fetchAuditPage({ kind: CALL_KINDS }, null, ENTRIES);
  const groups = groupEntries(page.entries).filter((group) => group.toolCallId);
  // With more entries behind this page, the oldest call may be cut off mid-way: leave it out.
  if (page.nextCursor && groups.length > 1) groups.pop();
  return groups.slice(0, RECENT_CALLS);
}
