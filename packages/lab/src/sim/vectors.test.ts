// The core's overlay vectors (crates/shrimp-core/tests/overlay-vectors.json, the review of
// round 8): the round-8 rules the lab copies by hand (the reply's clock and parts, the question
// guard and got it, the header and its cutting, the link drop with its one automatic listen),
// as scenarios the core ran. The lab replays every step and must give the same event, state
// and drawn words; a change in the core fails here until the lab follows.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Talk } from "@openshrimp/protocol";
import { estimateMeasure as M } from "../render/measure.ts";
import {
  begin,
  cover,
  createOverlay,
  ERROR_MIN_MS,
  GOT_MS,
  hear,
  hubTalk,
  isOpen,
  listen,
  LINK_WAIT_MS,
  LISTEN_CAP_MS,
  lost,
  overlayDraws,
  poll,
  press,
  QUESTION_GUARD_MS,
  RISE_MS,
  seenAll,
  showMs,
  welcome,
  visibleFrom,
  type OverlayEvent,
  type OverlayState,
} from "./overlay.ts";
import { LAYERS, screenCover, type Cover, type Panel } from "./screen.ts";

interface Step {
  at: number;
  hub?: Talk;
  press?: "top" | "middle" | "bottom";
  began?: number | null;
  poll?: true;
  begin?: true;
  listen?: true;
  cover?: Cover;
  visible?: number;
  hear?: boolean;
  lost?: true;
  welcome?: Talk | null;
}
interface Out {
  event: OverlayEvent | null;
  state: string;
  text: string | null;
  open: boolean;
  yes: boolean;
  texts: string[];
}
const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../../crates/shrimp-core/tests/overlay-vectors.json"),
    "utf8",
  ),
) as {
  constants: Record<string, number>;
  times: { text: string; showMs: number; errorMs: number }[];
  scenarios: { name: string; steps: Step[]; out: Out[] }[];
  covers: { panel: Panel; cover: Cover }[];
  order: string[];
};

function step(o: OverlayState, s: Step): [OverlayState, OverlayEvent | null] {
  if (s.hub) return hubTalk(o, s.hub, s.at, M);
  if (s.press) return press(o, s.press, s.at, s.began === undefined ? s.at : s.began);
  if (s.poll) return poll(o, s.at);
  if (s.begin) return begin(o, s.at);
  if (s.listen) return listen(o, s.at);
  if (s.cover) return cover(o, s.cover, s.at);
  if (s.visible !== undefined) return [visibleFrom(o, s.visible), null];
  if (s.hear !== undefined) return [hear(o, s.hear, s.at), null];
  if (s.lost) return [lost(o, s.at, M), null];
  if (s.welcome !== undefined) return [welcome(o, s.welcome, s.at, M), null];
  throw new Error(`a step: ${JSON.stringify(s)}`);
}

describe("the core's overlay vectors", () => {
  test("the constants agree", () => {
    expect(vectors.constants).toEqual({
      riseMs: RISE_MS,
      gotMs: GOT_MS,
      guardMs: QUESTION_GUARD_MS,
      linkWaitMs: LINK_WAIT_MS,
      listenCapMs: LISTEN_CAP_MS,
      errorMinMs: ERROR_MIN_MS,
    });
    for (const t of vectors.times) expect(showMs(t.text)).toBe(t.showMs);
  });

  test("whether the overlay can be seen, and the order, are the core's (shrimp_core::screen)", () => {
    for (const c of vectors.covers) expect({ ...c, cover: screenCover(c.panel) }).toEqual(c);
    expect(vectors.order).toEqual([...LAYERS]);
  });

  for (const sc of vectors.scenarios)
    test(sc.name, () => {
      let o = createOverlay();
      sc.steps.forEach((s, i) => {
        let e: OverlayEvent | null;
        [o, e] = step(o, s);
        const texts = overlayDraws(o, s.at).flatMap((d) => (d.kind === "text" ? [d.text] : []));
        const got: Out = {
          event: e,
          state: o.talk.state,
          text: o.talk.text ?? null,
          open: isOpen(o),
          yes: o.talk.state === "approval" && seenAll(o, s.at),
          texts,
        };
        expect({ step: i, ...got }).toEqual({ step: i, ...sc.out[i]! });
      });
    });
});
