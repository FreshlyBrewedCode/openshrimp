import { expect, test } from "bun:test";
import { fromWallTime, nextWallTime, offsetAt, timeLine, wallTime } from "./wallclock.ts";

const BERLIN = "Europe/Berlin";
const utc = (iso: string) => Date.parse(iso);
const at = (year: number, month: number, day: number, hour: number, minute = 0) => ({
  year,
  month,
  day,
  hour,
  minute,
  second: 0,
});

test("offsets and wall times", () => {
  expect(offsetAt(utc("2026-12-04T09:00:00Z"), BERLIN)).toBe(3_600_000);
  expect(offsetAt(utc("2026-07-04T09:00:00Z"), BERLIN)).toBe(7_200_000);
  expect(wallTime(utc("2026-12-04T23:30:00Z"), BERLIN)).toEqual(at(2026, 12, 5, 0, 30));
  expect(fromWallTime(at(2026, 12, 4, 19), BERLIN)).toBe(utc("2026-12-04T18:00:00Z"));
  expect(fromWallTime(at(2026, 12, 4, 19), "UTC")).toBe(utc("2026-12-04T19:00:00Z"));
});

test("spring forward: a skipped wall time moves forward by the gap", () => {
  // 2027-03-28 in Berlin: 02:00 → 03:00.
  expect(fromWallTime(at(2027, 3, 28, 2, 30), BERLIN)).toBe(utc("2027-03-28T01:30:00Z"));
  expect(wallTime(utc("2027-03-28T01:30:00Z"), BERLIN)).toEqual(at(2027, 3, 28, 3, 30));
});

test("fall back: a repeated wall time is the first of the two", () => {
  // 2027-10-31 in Berlin: 03:00 → 02:00; 02:30 happens at 00:30Z and 01:30Z.
  expect(fromWallTime(at(2027, 10, 31, 2, 30), BERLIN)).toBe(utc("2027-10-31T00:30:00Z"));
  // Once a day: after the first 02:30, the next one is the next day's.
  expect(nextWallTime(utc("2027-10-31T00:30:00Z"), 2, 30, BERLIN)).toBe(
    utc("2027-11-01T01:30:00Z"),
  );
});

test("nextWallTime: today if still ahead, else tomorrow; weekdays skip the weekend", () => {
  const friday10 = utc("2026-12-04T09:00:00Z"); // Friday, 10:00 in Berlin
  expect(nextWallTime(friday10, 19, 0, BERLIN)).toBe(utc("2026-12-04T18:00:00Z"));
  expect(nextWallTime(friday10, 9, 0, BERLIN)).toBe(utc("2026-12-05T08:00:00Z"));
  expect(nextWallTime(friday10, 9, 0, BERLIN, "weekdays")).toBe(utc("2026-12-07T08:00:00Z"));
  // Strictly after: at 19:00 exactly, the next is tomorrow's.
  expect(nextWallTime(utc("2026-12-04T18:00:00Z"), 19, 0, BERLIN)).toBe(
    utc("2026-12-05T18:00:00Z"),
  );
  // Across the year.
  expect(nextWallTime(utc("2026-12-31T22:00:00Z"), 8, 0, BERLIN)).toBe(utc("2027-01-01T07:00:00Z"));
});

test("timeLine: the weekday, the local date and time, the zone and its offset now", () => {
  expect(timeLine(Date.UTC(2026, 11, 11, 19, 24, 59), "Europe/Berlin")).toBe(
    "Friday 2026-12-11 20:24, Europe/Berlin, UTC+01:00",
  );
  // Summer time, and a day that is another one in UTC.
  expect(timeLine(Date.UTC(2026, 5, 30, 23, 5), "Europe/Berlin")).toBe(
    "Wednesday 2026-07-01 01:05, Europe/Berlin, UTC+02:00",
  );
  // West of UTC, and a half hour.
  expect(timeLine(Date.UTC(2026, 11, 11, 2, 0), "America/St_Johns")).toBe(
    "Thursday 2026-12-10 22:30, America/St_Johns, UTC-03:30",
  );
  expect(timeLine(Date.UTC(2026, 11, 11, 0, 0), "UTC")).toBe(
    "Friday 2026-12-11 00:00, UTC, UTC+00:00",
  );
});
