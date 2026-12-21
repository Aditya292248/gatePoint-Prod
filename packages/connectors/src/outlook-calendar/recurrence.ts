// The iCalendar RRULE subset the create action accepts, and its translation to Graph's
// patternedRecurrence. The argument is an RRULE line, as on the Google Calendar connector, so an agent
// (and a rule on `is_recurring`) sees the same shape on both calendars. Graph has no RRULE input, and
// only some rules have a Graph equivalent, so anything outside this subset is refused at validation
// rather than approximated.
import type { OutlookRecurrence } from "./client.js";
import { wallDate, type WallClock } from "./time.js";

export interface RecurrenceRule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count?: number;
  // The last date an occurrence may fall on ("2027-03-31").
  until?: string;
  // Weekly only: the days it repeats on.
  byDay?: string[];
  weekStart?: string;
}

const DAYS: Record<string, string> = {
  SU: "sunday",
  MO: "monday",
  TU: "tuesday",
  WE: "wednesday",
  TH: "thursday",
  FR: "friday",
  SA: "saturday",
};
const GRAPH_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const UNTIL = /^(\d{4})(\d{2})(\d{2})(?:T\d{6}Z?)?$/;

// Parses "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10". Null for anything else: other line types
// (EXDATE, RDATE), unknown or repeated parts, BYDAY outside a weekly rule, COUNT with UNTIL.
export function parseRecurrenceRule(line: string): RecurrenceRule | null {
  const match = /^RRULE:([A-Z0-9=;,]{1,300})$/.exec(line);
  if (!match) return null;
  const parts = new Map<string, string>();
  for (const part of match[1].split(";")) {
    const [key, value, extra] = part.split("=");
    if (!key || !value || extra !== undefined || parts.has(key)) return null;
    parts.set(key, value);
  }
  const allowed = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "WKST"]);
  if ([...parts.keys()].some((key) => !allowed.has(key))) return null;

  const freq = parts.get("FREQ");
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") return null;
  const rule: RecurrenceRule = { freq, interval: 1 };

  const interval = parts.get("INTERVAL");
  if (interval !== undefined) {
    if (!/^[1-9]\d{0,2}$/.test(interval)) return null;
    rule.interval = Number(interval);
  }
  const count = parts.get("COUNT");
  const until = parts.get("UNTIL");
  if (count !== undefined && until !== undefined) return null;
  if (count !== undefined) {
    if (!/^[1-9]\d{0,2}$/.test(count)) return null;
    rule.count = Number(count);
  }
  if (until !== undefined) {
    const date = UNTIL.exec(until);
    if (!date) return null;
    const iso = `${date[1]}-${date[2]}-${date[3]}`;
    // Date.parse rolls an impossible day over ("2027-02-30" is March 2), so the date must round-trip.
    const parsed = Date.parse(`${iso}T00:00:00Z`);
    if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== iso) return null;
    rule.until = iso;
  }
  const byDay = parts.get("BYDAY");
  if (byDay !== undefined) {
    if (freq !== "WEEKLY") return null;
    const days = byDay.split(",");
    if (days.some((day) => !(day in DAYS)) || new Set(days).size !== days.length) return null;
    rule.byDay = days.map((day) => DAYS[day]);
  }
  const weekStart = parts.get("WKST");
  if (weekStart !== undefined) {
    if (!(weekStart in DAYS)) return null;
    rule.weekStart = DAYS[weekStart];
  }
  return rule;
}

// Graph's recurrence for `rule`, starting on the event's first start as a wall clock in `timeZone`.
export function toGraphRecurrence(rule: RecurrenceRule, start: WallClock, timeZone: string): OutlookRecurrence {
  const startDate = wallDate(start);
  const pattern: OutlookRecurrence["pattern"] =
    rule.freq === "DAILY"
      ? { type: "daily", interval: rule.interval }
      : rule.freq === "WEEKLY"
        ? {
            type: "weekly",
            interval: rule.interval,
            daysOfWeek: rule.byDay ?? [GRAPH_DAYS[start.weekday]],
            firstDayOfWeek: rule.weekStart ?? "sunday",
          }
        : rule.freq === "MONTHLY"
          ? { type: "absoluteMonthly", interval: rule.interval, dayOfMonth: start.day }
          : { type: "absoluteYearly", interval: rule.interval, dayOfMonth: start.day, month: start.month };
  const range: OutlookRecurrence["range"] =
    rule.count !== undefined
      ? { type: "numbered", startDate, numberOfOccurrences: rule.count, recurrenceTimeZone: timeZone }
      : rule.until !== undefined
        ? { type: "endDate", startDate, endDate: rule.until, recurrenceTimeZone: timeZone }
        : { type: "noEnd", startDate, recurrenceTimeZone: timeZone };
  return { pattern, range };
}
