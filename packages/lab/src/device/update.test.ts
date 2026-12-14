import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type UpdateOffer } from "@openshrimp/protocol";
import * as ask from "./update.ts";
import {
  AGAIN_MS,
  type Around,
  calm,
  choiceAt,
  GOT_IT_MS,
  GUARD_MS,
  LATER_MS,
  mayOpen,
  NO_ASK,
  offered,
  open,
  QUIET_MS,
  quiet,
  seen,
  simulatorTick,
  type UpdateAsk,
} from "./update.ts";

// "Update?" in the simulator: the core's question (`shrimp_core::update::ask`), case for case
// from its vectors, and the simulator's own answer to Update (it takes no firmware: `slot`).

const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../../crates/shrimp-core/src/update/ask-vectors.json"),
    "utf8",
  ),
) as {
  quietMs: number;
  gotItMs: number;
  guardMs: number;
  laterMs: number;
  againMs: number;
  manifests: Record<string, string>;
  cases: { name: string; steps: { do: unknown[]; is: unknown; stage: string }[] }[];
};

const offerOf = (id: number, seed: number, origin: string): UpdateOffer => ({
  t: "update",
  id,
  manifest: vectors.manifests[String(seed)]!,
  origin,
});

/** One step of the core's vectors, run on the simulator's question. */
function run(s: UpdateAsk, step: unknown[]): { next: UpdateAsk; is: unknown } {
  const [op, ...a] = step as [string, ...(number | string | boolean)[]];
  const n = (i: number) => a[i] as number;
  switch (op) {
    case "offer": {
      const r = offered(s, offerOf(n(0), n(1), a[2] as string), n(3));
      return { next: r.next, is: r.out.kind };
    }
    case "mayOpen":
      return { next: s, is: mayOpen(s, n(0), a[1] as boolean, n(2)) };
    case "open": {
      const r = open(s);
      return { next: r.next, is: r.first };
    }
    case "seen":
      return { next: seen(s, n(0)), is: null };
    case "unseen":
      return { next: ask.unseen(s), is: null };
    case "accepts":
      return { next: s, is: ask.accepts(s, n(0)) };
    case "close":
      return { next: ask.close(s, n(0)), is: null };
    case "answer": {
      const r = ask.answer(s, a[0] as ask.Choice, n(1), a[2] as "hold" | "tap", n(3));
      if (!r) return { next: s, is: null };
      if (a[0] === "later")
        expect(r.reply).toEqual({
          t: "update-state",
          id: s.asked!.id,
          state: "refused",
          reason: "approval",
        });
      else expect(r.reply).toBeNull();
      return { next: r.next, is: a[0] };
    }
    case "tick": {
      const r = ask.tick(s, n(0));
      return { next: r.next, is: r.changed };
    }
    case "onScreen":
      return { next: s, is: ask.onScreen(s, n(0)) };
    case "chosen":
      return { next: s, is: ask.chosen(s, n(0)) };
    case "due":
      return { next: s, is: ask.due(s) };
    case "started":
      return { next: ask.started(s), is: null };
    case "linkLost":
      return { next: ask.linkLost(s, n(0)), is: null };
    case "linkBack":
      return { next: ask.linkBack(s, n(0)), is: null };
    case "cancel": {
      const r = ask.cancel(s, n(0));
      return { next: r.next, is: r.dropped };
    }
  }
  throw new Error(`no such step: ${op}`);
}

describe('"Update?" in the simulator', () => {
  test("the core's constants", () => {
    expect([QUIET_MS, GOT_IT_MS, GUARD_MS, LATER_MS, AGAIN_MS]).toEqual([
      vectors.quietMs,
      vectors.gotItMs,
      vectors.guardMs,
      vectors.laterMs,
      vectors.againMs,
    ]);
  });

  for (const c of vectors.cases)
    test(`the core's case: ${c.name}`, () => {
      let s = NO_ASK;
      for (const [i, step] of c.steps.entries()) {
        const r = run(s, step.do);
        s = r.next;
        expect({ step: i, do: step.do, is: r.is, stage: ask.stageName(s) }).toEqual({
          step: i,
          do: step.do,
          is: step.is,
          stage: step.stage,
        });
      }
    });

  test("Update: the simulator has no firmware slot, so it says `slot` once it is due", () => {
    let s = offered(NO_ASK, offerOf(7, 1, "auto"), 0).next;
    s = seen(open(s).next, 1_000);
    s = ask.answer(s, "update", 1_000 + GUARD_MS, "tap", 2_000)!.next;
    expect(simulatorTick(s, 2_000 + GOT_IT_MS - 1).reply).toBeNull();
    const r = simulatorTick(s, 2_000 + GOT_IT_MS);
    expect(r.reply).toEqual({ t: "update-state", id: 7, state: "refused", reason: "slot" });
    expect(r.next.asked).toBeNull();
  });

  test("a tap answers from its half of the top band", () => {
    expect(choiceAt(40, 20)).toBe("later");
    expect(choiceAt(200, 45)).toBe("update");
    expect(choiceAt(200, 46)).toBeNull();
  });

  test("the open shelf is not calm; a hold of left or the edge swipe under way is not quiet", () => {
    const still: Around = { scene: true, ask: false, shelf: false, held: false, touched: false };
    expect(calm(still) && quiet(still)).toBe(true);
    const shelf = { ...still, shelf: true };
    expect(calm(shelf) || quiet(shelf)).toBe(false);
    for (const a of [
      { ...still, held: true },
      { ...still, touched: true },
    ]) {
      expect(calm(a)).toBe(true);
      expect(quiet(a)).toBe(false);
    }
    // The release of the hold is an input: the minute counts from it.
    const s = offered(NO_ASK, offerOf(7, 1, "auto"), 0).next;
    expect(mayOpen(s, 2 * QUIET_MS, quiet(shelf), 0)).toBe(false);
    expect(mayOpen(s, 2 * QUIET_MS + 1_599, quiet(still), QUIET_MS + 1_600)).toBe(false);
    expect(mayOpen(s, 2 * QUIET_MS + 1_600, quiet(still), QUIET_MS + 1_600)).toBe(true);
  });
});
