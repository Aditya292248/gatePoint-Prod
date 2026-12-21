// The time and recurrence helpers on their edges: DST, ambiguous and missing wall times, all-day dates
// in far-off zones, and RRULEs Graph cannot store. A wrong offset here moves starts_within_hours, or
// sends Graph a series on the wrong day.
import { describe, expect, it } from "vitest";

import { parseRecurrenceRule, toGraphRecurrence } from "./recurrence.js";
import { allDayDate, graphDateTime, instantOfGraphTime, isDateTime, wallClockAt } from "./time.js";

const iso = (instant: number) => new Date(instant).toISOString();

describe("instantOfGraphTime", () => {
  it("uses the offset in force on the day, on both sides of a DST change", () => {
    expect(iso(instantOfGraphTime("2026-03-07T09:00:00", "America/New_York"))).toBe("2026-03-07T14:00:00.000Z");
    expect(iso(instantOfGraphTime("2026-03-08T09:00:00", "America/New_York"))).toBe("2026-03-08T13:00:00.000Z");
    expect(iso(instantOfGraphTime("2026-03-29T09:00:00.0000000", "Europe/London"))).toBe("2026-03-29T08:00:00.000Z");
    expect(iso(instantOfGraphTime("2026-12-03T09:00:00.1234567", "Asia/Kolkata"))).toBe("2026-12-03T03:30:00.000Z");
  });

  it("reads a wall time that happens twice, or never, as the earlier instant", () => {
    // 01:30 on 2026-11-01 in New York happens at 05:30Z (EDT) and 06:30Z (EST).
    expect(iso(instantOfGraphTime("2026-11-01T01:30:00", "America/New_York"))).toBe("2026-11-01T05:30:00.000Z");
    // 02:30 on 2026-03-08 does not exist; it lands before the jump, never after it.
    expect(instantOfGraphTime("2026-03-08T02:30:00", "America/New_York")).toBeLessThanOrEqual(
      Date.parse("2026-03-08T07:00:00Z"),
    );
  });

  it("refuses a zone this runtime cannot place, and a dateTime with an offset", () => {
    expect(() => instantOfGraphTime("2026-12-03T09:00:00", "Pacific Standard Time")).toThrow(/Unknown time zone/);
    expect(() => instantOfGraphTime("2026-12-03T09:00:00Z", "UTC")).toThrow(/Not a Graph dateTime/);
  });
});

describe("wall clocks and all-day dates", () => {
  it("shows local midnight as 00:00 of the next day, and follows DST", () => {
    expect(graphDateTime(wallClockAt(Date.parse("2026-12-06T23:00:00Z"), "Europe/Berlin"))).toBe("2026-12-07T00:00:00");
    expect(graphDateTime(wallClockAt(Date.parse("2026-03-29T10:00:00Z"), "Europe/Berlin"))).toBe("2026-03-29T12:00:00");
  });

  it("an all-day date is exact for a known zone, and at worst a day early for an unknown one", () => {
    // Local midnight of 2026-12-07 in Auckland (UTC+13) is 11:00Z the day before.
    const auckland = Date.parse("2026-12-06T11:00:00Z");
    expect(allDayDate(auckland, "Pacific/Auckland")).toBe("2026-12-07");
    // Under its Windows name the date comes out a day early: "starts within N hours" errs toward true.
    expect(allDayDate(auckland, "New Zealand Standard Time")).toBe("2026-12-06");
    expect(allDayDate(Date.parse("2026-12-07T08:00:00Z"), "Pacific Standard Time")).toBe("2026-12-07");
    expect(allDayDate(Date.parse("2026-12-07T00:00:00Z"), undefined)).toBe("2026-12-07");
  });

  it("isDateTime takes RFC 3339 with an offset and nothing looser", () => {
    for (const ok of ["2026-12-02T10:00:00+14:00", "2026-12-02T10:00Z", "2026-12-02T10:00:00.123456789-12:00"]) {
      expect(isDateTime(ok), ok).toBe(true);
    }
    for (const bad of ["2026-12-02T24:00:00Z", "2026-12-02T23:59:60Z", "2026-02-30T10:00:00Z", "2026-12-02 10:00Z"]) {
      expect(isDateTime(bad), bad).toBe(false);
    }
  });
});

describe("recurrence", () => {
  it("refuses rules Graph cannot store exactly", () => {
    for (const line of [
      "rrule:freq=daily",
      "RRULE:FREQ=DAILY;",
      "RRULE:FREQ=DAILY;INTERVAL=0",
      "RRULE:FREQ=DAILY;COUNT=1000",
      "RRULE:FREQ=DAILY;BYDAY=MO",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,MO",
      "RRULE:FREQ=WEEKLY;UNTIL=20271301",
      "RRULE:FREQ=WEEKLY;UNTIL=20270230",
    ]) {
      expect(parseRecurrenceRule(line), line).toBeNull();
    }
  });

  it("a weekly rule without BYDAY repeats on the start's local weekday, not its UTC one", () => {
    // Monday 23:30 in New York is Tuesday 04:30 UTC.
    const zone = "America/New_York";
    const start = wallClockAt(Date.parse("2026-12-07T23:30:00-05:00"), zone);
    expect(toGraphRecurrence(parseRecurrenceRule("RRULE:FREQ=WEEKLY;WKST=MO;UNTIL=20270301")!, start, zone)).toEqual({
      pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday"], firstDayOfWeek: "monday" },
      range: { type: "endDate", startDate: "2026-12-07", endDate: "2027-03-01", recurrenceTimeZone: zone },
    });
  });

  it("monthly and yearly rules use the local day and month, with no end when none is given", () => {
    const start = wallClockAt(Date.parse("2026-12-31T23:00:00Z"), "Asia/Tokyo"); // 2027-01-01 08:00 local
    expect(toGraphRecurrence(parseRecurrenceRule("RRULE:FREQ=MONTHLY;INTERVAL=3")!, start, "Asia/Tokyo")).toEqual({
      pattern: { type: "absoluteMonthly", interval: 3, dayOfMonth: 1 },
      range: { type: "noEnd", startDate: "2027-01-01", recurrenceTimeZone: "Asia/Tokyo" },
    });
    expect(toGraphRecurrence(parseRecurrenceRule("RRULE:FREQ=YEARLY")!, start, "Asia/Tokyo").pattern).toEqual({
      type: "absoluteYearly",
      interval: 1,
      dayOfMonth: 1,
      month: 1,
    });
  });
});
