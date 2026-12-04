import { defineDirective, type DirectiveDefinition } from "@json-render/core";
import { z } from "zod";

/**
 * Time bindings: the only logic the device runs (principle 3). Each is sent once with an
 * absolute timestamp; the device computes it every frame from its own clock, so it keeps
 * ticking when the link drops. This module is the TypeScript reference the design lab uses;
 * the device implements the same three natively.
 */

/** ISO 8601 date-time with a zone (`Z` or `+01:00`), e.g. `2026-12-04T09:20:00Z`. */
export const Timestamp = z.iso.datetime({ offset: true });

export const TimeFormat = z.enum(["clock", "short"]);
export type TimeFormat = z.infer<typeof TimeFormat>;

/** Time left until a moment, never below zero. Default format `clock` (`12:40`). */
export const Countdown = z.strictObject({
  $countdown: Timestamp,
  format: TimeFormat.optional(),
});
/** Time since a moment, never below zero. Default format `short` (`3m 12s`). */
export const Elapsed = z.strictObject({
  $elapsed: Timestamp,
  format: TimeFormat.optional(),
});
/** Progress between two moments, 0 to 1 (or 1 to 0 with `remaining: true`). */
export const Progress = z.strictObject({
  $progress: Timestamp,
  to: Timestamp,
  remaining: z.boolean().optional(),
});

export type Countdown = z.infer<typeof Countdown>;
export type Elapsed = z.infer<typeof Elapsed>;
export type Progress = z.infer<typeof Progress>;
export type TimeText = Countdown | Elapsed;
export type TimeDirective = Countdown | Elapsed | Progress;

export const TIME_DIRECTIVE_KEYS = ["$countdown", "$elapsed", "$progress"] as const;

export function isTimeDirective(value: unknown): value is TimeDirective {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    TIME_DIRECTIVE_KEYS.some((k) => k in value)
  );
}

const ms = (iso: string): number => Date.parse(iso);

/** `12:40`, `0:05`, `1:02:03`. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** `45s`, `3m 12s`, `1h 5m`, `2d 3h`: two units at most, the way the boards write durations. */
export function formatShort(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

const format = (seconds: number, f: TimeFormat): string =>
  f === "clock" ? formatClock(seconds) : formatShort(seconds);

/**
 * Evaluate one time directive at `now` (ms since the epoch). Text directives return a string,
 * `$progress` a number in [0, 1]. A countdown rounds up (it shows `0:01` until the last second
 * is over), elapsed time rounds down.
 */
export function evaluateTime(directive: Countdown | Elapsed, now: number): string;
export function evaluateTime(directive: Progress, now: number): number;
export function evaluateTime(directive: TimeDirective, now: number): string | number;
export function evaluateTime(directive: TimeDirective, now: number): string | number {
  if ("$countdown" in directive) {
    const left = Math.max(0, Math.ceil((ms(directive.$countdown) - now) / 1000));
    return format(left, directive.format ?? "clock");
  }
  if ("$elapsed" in directive) {
    const since = Math.max(0, Math.floor((now - ms(directive.$elapsed)) / 1000));
    return format(since, directive.format ?? "short");
  }
  const from = ms(directive.$progress);
  const span = ms(directive.to) - from;
  const done = span <= 0 ? 1 : Math.min(1, Math.max(0, (now - from) / span));
  return directive.remaining ? 1 - done : done;
}

/**
 * The three time bindings as json-render custom directives, bound to a clock. Pass them to
 * `resolveElementProps` (via `createDirectiveRegistry`) or to `catalog.prompt({ directives })`.
 */
export function timeDirectives(now: () => number): DirectiveDefinition[] {
  return [
    defineDirective({
      name: "$countdown",
      description:
        "time left until a moment; shows 12:40 (format clock, default) or 3m 12s (short)",
      schema: Countdown,
      resolve: (v) => evaluateTime(v, now()),
    }),
    defineDirective({
      name: "$elapsed",
      description: "time since a moment; shows 3m 12s (format short, default) or 12:40 (clock)",
      schema: Elapsed,
      resolve: (v) => evaluateTime(v, now()),
    }),
    defineDirective({
      name: "$progress",
      description: "0..1 between two moments, for Bar and EdgeGauge; remaining: true counts down",
      schema: Progress,
      resolve: (v) => evaluateTime(v, now()),
    }),
  ];
}
