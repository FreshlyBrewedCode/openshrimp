// The hub's bubble times against the core's (crates/shrimp-core/tests/overlay-vectors.json): a
// note or an error must never leave a device before the device's own clock has run out.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ERROR_MIN_MS,
  errorMs,
  QUESTION_GUARD_MS,
  QUESTION_TAKES_MS,
  RISE_MS,
  showMs,
} from "./bubble-time.ts";
import { noteMs, STALE_REFUSED, UNNAMED_YES_REFUSED } from "./hub.ts";
import { BUBBLES, ERROR_MS, errorTime } from "./talk.ts";

const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../crates/shrimp-core/tests/overlay-vectors.json"),
    "utf8",
  ),
) as {
  constants: Record<string, number>;
  times: { text: string; showMs: number; errorMs: number }[];
};

describe("bubble times", () => {
  test("show and error times are the core's", () => {
    expect(vectors.constants.riseMs).toBe(RISE_MS);
    expect(vectors.constants.errorMinMs).toBe(ERROR_MIN_MS);
    // The hub's backstop for the question guard: the rise and the guard, as the device's.
    expect(vectors.constants.guardMs).toBe(QUESTION_GUARD_MS);
    expect(QUESTION_TAKES_MS).toBe(vectors.constants.riseMs! + vectors.constants.guardMs!);
    for (const t of vectors.times) {
      expect(showMs(t.text)).toBe(t.showMs);
      expect(errorMs(t.text)).toBe(t.errorMs);
    }
  });

  test("a note to one device stays as long as the device shows it", () => {
    for (const text of [STALE_REFUSED, UNNAMED_YES_REFUSED, BUBBLES.elsewhere, BUBBLES.notNow])
      expect(noteMs(text)).toBeGreaterThanOrEqual(errorMs(text));
    // The review of round 8: 2.5 s cut this one's bar (4.6 s on the device).
    expect(noteMs(UNNAMED_YES_REFUSED)).toBe(RISE_MS + showMs(UNNAMED_YES_REFUSED));
  });

  test("an error stays the device's time, and never less than older firmware's 5 s", () => {
    for (const text of [BUBBLES.failed, BUBBLES.voiceFailed, BUBBLES.resting, BUBBLES.noBrain]) {
      expect(errorTime(text)).toBeGreaterThanOrEqual(errorMs(text));
      expect(errorTime(text)).toBeGreaterThanOrEqual(ERROR_MS);
    }
  });
});
