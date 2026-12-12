/**
 * Wall-clock times in a time zone (IANA name, e.g. `Europe/Berlin`), with `Intl` only.
 *
 * Over a DST change: a wall time that does not exist (the hour skipped in spring) moves forward
 * by the gap (02:30 → 03:30); a wall time that exists twice (the hour repeated in autumn) is the
 * first of the two. So "daily at 02:30" fires exactly once on both days.
 */

/** The hub's local zone (follows `TZ`). */
export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string): Intl.DateTimeFormat {
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formats.set(zone, f);
  }
  return f;
}

/** Throws for a zone `Intl` does not know. */
export function checkTimeZone(zone: string): string {
  format(zone);
  return zone;
}

export interface WallTime {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The wall-clock time at `ms` in `zone`. */
export function wallTime(ms: number, zone: string): WallTime {
  const p: Record<string, number> = {};
  for (const { type, value } of format(zone).formatToParts(new Date(ms)))
    if (type !== "literal") p[type] = Number(value);
  return {
    year: p.year!,
    month: p.month!,
    day: p.day!,
    hour: p.hour!,
    minute: p.minute!,
    second: p.second!,
  };
}

const asUtc = (w: WallTime) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);

/** The zone's offset from UTC at `ms`, in ms (Berlin in winter: +3 600 000). */
export function offsetAt(ms: number, zone: string): number {
  return asUtc(wallTime(ms, zone)) - Math.floor(ms / 1000) * 1000;
}

/** The instant a wall-clock time happens in `zone` (DST rules above). */
export function fromWallTime(w: WallTime, zone: string): number {
  const naive = asUtc(w);
  const DAY = 86_400_000;
  const before = offsetAt(naive - DAY, zone);
  const after = offsetAt(naive + DAY, zone);
  const fits = [naive - before, naive - after].filter((t) => asUtc(wallTime(t, zone)) === naive);
  if (fits.length) return Math.min(...fits);
  // In the gap: read the time with the offset from before the change, which lands after it.
  return naive - before;
}

/**
 * The first time after `after` (strictly) that the wall clock in `zone` shows `hh:mm`; on
 * weekdays only (Monday to Friday) if asked.
 */
export function nextWallTime(
  after: number,
  hour: number,
  minute: number,
  zone: string,
  days: "daily" | "weekdays" = "daily",
): number {
  const today = wallTime(after, zone);
  for (let i = 0; i < 9; i++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const weekday = date.getUTCDay();
    if (days === "weekdays" && (weekday === 0 || weekday === 6)) continue;
    const t = fromWallTime(
      {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        hour,
        minute,
        second: 0,
      },
      zone,
    );
    if (t > after) return t;
  }
  throw new Error("unreachable: no matching day within a week");
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const two = (n: number) => String(n).padStart(2, "0");

/**
 * The time the brain gets with every sentence (talk.ts, the context line): the weekday, the
 * local date and time to the minute, the zone and its offset now, e.g.
 * `Friday 2026-12-11 20:24, Europe/Berlin, UTC+01:00`. With it the brain answers "what time is
 * it" and computes a timer's end without asking to run a command (the spoken playtest).
 */
export function timeLine(ms: number, zone: string): string {
  const w = wallTime(ms, zone);
  const off = Math.round(offsetAt(ms, zone) / 60_000);
  const sign = off < 0 ? "-" : "+";
  const abs = Math.abs(off);
  const weekday = WEEKDAYS[new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay()];
  return `${weekday} ${w.year}-${two(w.month)}-${two(w.day)} ${two(w.hour)}:${two(w.minute)}, ${zone}, UTC${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}
