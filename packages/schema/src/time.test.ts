import { createDirectiveRegistry, resolvePropValue } from "@json-render/core";
import { describe, expect, test } from "bun:test";
import { evaluateTime, formatClock, formatShort, timeDirectives } from "./time.ts";

const T = (iso: string) => Date.parse(iso);
const now = T("2026-12-04T18:00:00Z");

describe("formats", () => {
  test("clock", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(5)).toBe("0:05");
    expect(formatClock(760)).toBe("12:40");
    expect(formatClock(3723)).toBe("1:02:03");
  });
  test("short", () => {
    expect(formatShort(45)).toBe("45s");
    expect(formatShort(192)).toBe("3m 12s");
    expect(formatShort(3900)).toBe("1h 5m");
    expect(formatShort(2 * 86400 + 3 * 3600 + 59)).toBe("2d 3h");
  });
});

describe("evaluateTime", () => {
  test("$countdown rounds up and stops at zero", () => {
    expect(evaluateTime({ $countdown: "2026-12-04T18:12:40Z" }, now)).toBe("12:40");
    expect(evaluateTime({ $countdown: "2026-12-04T18:12:40Z" }, now + 500)).toBe("12:40");
    expect(evaluateTime({ $countdown: "2026-12-04T18:00:01Z" }, now + 1)).toBe("0:01");
    expect(evaluateTime({ $countdown: "2026-12-04T17:00:00Z" }, now)).toBe("0:00");
    expect(evaluateTime({ $countdown: "2026-12-04T18:12:40Z", format: "short" }, now)).toBe(
      "12m 40s",
    );
  });
  test("$elapsed rounds down, never negative, honours offsets", () => {
    expect(evaluateTime({ $elapsed: "2026-12-04T17:56:48Z" }, now)).toBe("3m 12s");
    expect(evaluateTime({ $elapsed: "2026-12-04T17:56:48Z" }, now + 999)).toBe("3m 12s");
    expect(evaluateTime({ $elapsed: "2026-12-04T18:56:48+01:00" }, now)).toBe("3m 12s");
    expect(evaluateTime({ $elapsed: "2026-12-04T19:00:00Z" }, now)).toBe("0s");
    expect(evaluateTime({ $elapsed: "2026-12-04T17:47:20Z", format: "clock" }, now)).toBe("12:40");
  });
  test("$progress clamps to [0, 1] and can count down", () => {
    const p = { $progress: "2026-12-04T17:50:00Z", to: "2026-12-04T18:10:00Z" };
    expect(evaluateTime(p, now)).toBe(0.5);
    expect(evaluateTime(p, T("2026-12-04T17:00:00Z"))).toBe(0);
    expect(evaluateTime(p, T("2026-12-04T19:00:00Z"))).toBe(1);
    expect(evaluateTime({ ...p, remaining: true }, T("2026-12-04T17:55:00Z"))).toBe(0.75);
  });
});

test("the directives plug into json-render's resolver", () => {
  const directives = createDirectiveRegistry(timeDirectives(() => now));
  const value = resolvePropValue(
    ["npm test", { $elapsed: "2026-12-04T17:56:48Z" }, { $state: "/calls" }],
    { stateModel: { calls: "14 calls" }, directives },
  );
  expect(value).toEqual(["npm test", "3m 12s", "14 calls"]);
});
