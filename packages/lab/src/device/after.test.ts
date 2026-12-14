import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as a from "./after.ts";

// After the restart (#266): the lab's mirror of `shrimp_core::update::after`, case for case from
// the core's vectors.

const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../../crates/shrimp-core/src/update/after-vectors.json"),
    "utf8",
  ),
) as {
  stripMs: number;
  guardMs: number;
  retryMs: number;
  tried: string;
  still: string;
  table: {
    ended: a.Ended;
    reason: string;
    word: string | null;
    line: string | null;
    short: string | null;
  }[];
  cases: { name: string; steps: { do: unknown[]; is: unknown }[] }[];
};

describe("after the restart: the core's rules", () => {
  test("the constants are the core's", () => {
    expect([a.STRIP_MS, a.GUARD_MS, a.RETRY_MS]).toEqual([
      vectors.stripMs,
      vectors.guardMs,
      vectors.retryMs,
    ]);
  });

  test("the round's table, reason by reason", () => {
    for (const row of vectors.table) {
      const l: unknown[] | null = a.line(row.ended, row.reason, vectors.tried);
      expect([row.ended, row.reason, l]).toEqual([
        row.ended,
        row.reason,
        row.word === null ? null : [row.word, row.line, row.short],
      ]);
    }
  });

  for (const c of vectors.cases)
    test(c.name, () => {
      let m = a.NONE;
      const { tried, still } = vectors;
      for (const step of c.steps) {
        const [op, ...args] = step.do as [string, ...unknown[]];
        const n = (i: number) => args[i] as number;
        let is: unknown = null;
        switch (op) {
          case "wentBack":
            [m, is] = a.wentBack(m, args[0] as string, tried, still);
            break;
          case "stopped":
            [m, is] = a.stopped(m, n(0), args[1] as a.Ended, args[2] as string, tried, still, n(3));
            break;
          case "offered":
            m = a.offered(m, n(0));
            break;
          case "started":
            m = a.started(m);
            break;
          case "card":
            is = a.card(m, n(0))?.line ?? null;
            break;
          case "shown":
            is = a.shown(m);
            break;
          case "mayOpen":
            is = a.mayOpen(m, n(0), args[1] as boolean);
            break;
          case "open":
            m = a.open(m);
            break;
          case "close":
            m = a.close(m);
            break;
          case "seen":
            m = a.seen(m, n(0));
            break;
          case "unseen":
            m = a.unseen(m);
            break;
          case "accepts":
            is = a.accepts(m, n(0));
            break;
          case "press":
            [m, is] = a.press(m, n(0));
            break;
          case "proven":
            m = a.proven(m, args[0] as a.Way, args[1] as string);
            break;
          case "strip": {
            const s = a.strip(m, n(0));
            is = s ? a.stripText(s.back, s.version) : null;
            break;
          }
          case "stripSeen":
            m = a.stripSeen(m, n(0));
            break;
          case "tick":
            [m, is] = a.tick(m, n(0));
            break;
          default:
            throw new Error(`no such step: ${op}`);
        }
        expect([step.do, is]).toEqual([step.do, step.is]);
      }
    });

  test("the strip's words fall back to shorter ones as the core's do", () => {
    // A measure at about the core's 15 / 600 advance (8.2 units a character).
    const w = (s: string) => s.length * 8.2;
    expect(a.stripWords(false, "0.3.0", w)).toBe("Updated to 0.3.0");
    expect(a.stripWords(true, "0.2.0", w)).toBe("Back on 0.2.0");
    expect(a.stripWords(null, "0.3.0", w)).toBe("Now on 0.3.0");
    expect(a.stripWords(false, "0.4.0-pre.123456", w)).toBe("0.4.0-pre.123456");
  });

  test("the way is known only from two different orders, as the core's after::way", () => {
    expect(a.way(3, 2)).toBe(false);
    expect(a.way(2, 3)).toBe(true);
    expect(a.way(3, null)).toBe(null);
    expect(a.way(3, 3)).toBe(null);
  });
});
