// Time handling for Microsoft Graph, which states event times as a wall-clock dateTime without an offset
// ("2026-12-03T14:00:00.0000000") plus a separate timeZone. The actions take and return RFC 3339 instants
// with an offset, like the Google Calendar actions, so these helpers convert between the two.

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
const HOUR_MS = 3_600_000;

// Graph's wall-clock form: no offset, up to seven fractional digits.
const GRAPH_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?$/;

function isCalendarDate(value: string): boolean {
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// An RFC 3339 time with its UTC offset ("2026-12-02T15:00:00-05:00").
export function isDateTime(value: string): boolean {
  const match = DATE_TIME.exec(value);
  return match !== null && isCalendarDate(match[1]) && !Number.isNaN(Date.parse(value));
}

// A date for an all-day event ("2026-12-02").
export function isAllDayDate(value: string): boolean {
  return isCalendarDate(value);
}

// Names Graph uses for UTC, with Prefer: outlook.timezone="UTC" or on events created in UTC.
const UTC_NAMES = new Set([
  "utc",
  "etc/utc",
  "etc/gmt",
  "gmt",
  "z",
  "tzone://microsoft/utc",
  "coordinated universal time",
]);

export function isUtcZone(timeZone: string): boolean {
  return UTC_NAMES.has(timeZone.trim().toLowerCase());
}

export function isIanaTimeZone(value: string): boolean {
  if (!/^[A-Za-z0-9_+\-/]+$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  // 0 = Sunday.
  weekday: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// The wall clock in `timeZone` (IANA) at `instant` (ms since the epoch).
export function wallClockAt(instant: number, timeZone: string): WallClock {
  if (isUtcZone(timeZone)) {
    const date = new Date(instant);
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      weekday: date.getUTCDay(),
    };
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: Number(part("year")),
    month: Number(part("month")),
    day: Number(part("day")),
    hour: Number(part("hour")) % 24,
    minute: Number(part("minute")),
    second: Number(part("second")),
    weekday: WEEKDAYS.indexOf(part("weekday")),
  };
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

export function wallDate(clock: Pick<WallClock, "year" | "month" | "day">): string {
  return `${pad(clock.year, 4)}-${pad(clock.month)}-${pad(clock.day)}`;
}

// Graph's dateTime for a wall clock: "2026-12-03T09:00:00".
export function graphDateTime(clock: WallClock): string {
  return `${wallDate(clock)}T${pad(clock.hour)}:${pad(clock.minute)}:${pad(clock.second)}`;
}

// The instant a Graph wall-clock dateTime in `timeZone` means. Throws for a zone this runtime does not
// know (a Windows zone name such as "Pacific Standard Time"), so a caller never guesses an offset.
export function instantOfGraphTime(dateTime: string, timeZone: string): number {
  const match = GRAPH_DATE_TIME.exec(dateTime);
  if (!match) throw new Error(`Not a Graph dateTime: ${dateTime.slice(0, 40)}`);
  const wall = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6] ?? "0"),
  );
  if (isUtcZone(timeZone)) return wall;
  if (!isIanaTimeZone(timeZone)) throw new Error(`Unknown time zone: ${timeZone.slice(0, 64)}`);
  // The zone's offset at the wall time, then once more at the result in case it crossed a DST change.
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const clock = wallClockAt(guess, timeZone);
    const asUtc = Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute, clock.second);
    guess = wall - (asUtc - guess);
  }
  return guess;
}

// An instant as RFC 3339 in UTC without milliseconds: "2026-12-03T14:00:00Z".
export function utcString(instant: number): string {
  return new Date(instant).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// The date an all-day event falls on, from the instant Graph gave for its local midnight and the zone
// the event was created in. Graph states every time in UTC (we ask it to), so an all-day event created
// in Berlin starts at 23:00 UTC the day before. With a zone this runtime knows, the date is exact.
// Otherwise (a Windows zone name such as "W. Europe Standard Time") local midnight is somewhere between
// 10:00 UTC the day before (UTC+14) and 12:00 UTC the same day (UTC-12); adding 11 hours lands on the
// right date for every zone from UTC-12 to UTC+11 and one day early for UTC+12 to UTC+14, which only
// makes "starts within N hours" err toward true.
export function allDayDate(instant: number, originalTimeZone: string | undefined): string {
  if (originalTimeZone && (isUtcZone(originalTimeZone) || isIanaTimeZone(originalTimeZone))) {
    return wallDate(wallClockAt(instant, originalTimeZone));
  }
  return new Date(instant + 11 * HOUR_MS).toISOString().slice(0, 10);
}

// A start or end as the actions see it: an instant (RFC 3339, UTC) or, for an all-day event, a date.
export interface EventTime {
  dateTime?: string;
  date?: string;
}

// An action argument (an RFC 3339 time or an all-day date) as an EventTime.
export function eventTimeOf(value: string): EventTime {
  return isAllDayDate(value) ? { date: value } : { dateTime: value };
}

// The earliest instant a start can mean. An all-day date starts at midnight wherever the calendar is,
// so it is read as midnight at UTC+14, the earliest time zone: "starts within N hours" errs toward true.
export function startInstant(time: EventTime): number {
  const instant = time.dateTime
    ? Date.parse(time.dateTime)
    : time.date
      ? Date.parse(`${time.date}T00:00:00+14:00`)
      : Number.NaN;
  if (Number.isNaN(instant)) throw new Error("Cannot derive facts from an event without a valid start");
  return instant;
}

// Whole hours from now until the start, rounded down (negative once it has started), so a rule such as
// "starts within 24 hours" (less than 24) errs toward applying.
export function hoursUntil(instant: number, now: number): number {
  return Math.floor((instant - now) / HOUR_MS);
}
