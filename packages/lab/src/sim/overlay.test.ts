import { describe, expect, test } from "bun:test";
import type { Talk } from "@openshrimp/protocol";
import { estimateMeasure as M } from "../render/measure.ts";
import {
  begin,
  CAP_CUE_MS,
  CAP_MS,
  createOverlay,
  cue,
  DOUBLE_MS,
  fit,
  fromHub,
  IDLE,
  hear,
  hubTalk,
  isOpen,
  LINK_LOST,
  lost,
  micShows,
  MORE,
  nextAt,
  OVERLAY_COLORS,
  overlayDraws,
  QUESTION_GUARD_MS,
  bar,
  bubbleRect,
  detailPages,
  isCut,
  seenAll,
  finger,
  HOLD_MS,
  iconY,
  partMs,
  PARTS,
  showMs,
  poll,
  press,
  STOP_REFUSED,
  STOP_UNAVAILABLE,
  stop,
  touch,
  RISE_MS,
  SECOND_PRESS_MS,
  secondPress,
  GROW_STEP_MS,
  GOT_MS,
  CUT,
  ERROR_MIN_MS,
  LINK_WAIT_MS,
  LISTEN_CAP_MS,
  LINK_BACK,
  LINK_DOWN,
  VOICE_SETUP,
  header,
  hasDetail,
  grow,
  micPale,
  nod,
  NOD_MS,
  PALE_MS,
  STOPPED,
  shows,
  SILENCE_MS,
  upAt,
  welcome,
  windowPassed,
  type OverlayEvent,
  type OverlayState,
} from "./overlay.ts";

// The same cases and numbers as the core's `crates/shrimp-core/src/overlay/tests.rs`.

/** When a question that opened the overlay takes an answer: the shrimp up, and a moment more. */
const ASKED = RISE_MS + QUESTION_GUARD_MS;

const reply = (text: string, awaits = false): Talk => ({
  t: "talk",
  state: "reply",
  text,
  ...(awaits ? { awaits: true } : {}),
});
const approval: Talk = {
  t: "talk",
  state: "approval",
  text: "Send it to the list?",
  approval: "q1",
  no: "No",
  yes: "Yes",
};
const TRACK = OVERLAY_COLORS.TRACK;
const showing = (t: Talk) => fromHub(createOverlay(), t, 0, M);
const dismiss: OverlayEvent = { kind: "talk", answer: "dismiss" };
const LONGEST =
  "I moved the dentist to Thursday at 10, told Sam you will be late, and set a reminder for the train at 8:40 so you have time to pack the bag.";
/** `R8Reply`'s reply of 130 characters in three parts. */
const MAILS =
  "Three new mails. The school wrote about Friday's trip. One is an invoice from the dentist. Sam asks if dinner is still on tonight.";
const ANSWER = "Pasta timer set: 12 minutes.";
/** A reply from a hub on the device's clock (design round 8). */
const pacedReply = (text: string, awaits = false): Talk => ({
  ...reply(text, awaits),
  paced: true,
});
/** Polls every frame from `from` to `to`; the events said. */
function run(o: OverlayState, from: number, to: number): [OverlayState, OverlayEvent[]] {
  const said: OverlayEvent[] = [];
  for (let t = from; t <= to; t += 33) {
    const [n, e] = poll(o, t);
    o = n;
    if (e) said.push(e);
  }
  return [o, said];
}

describe("the double press", () => {
  test("a second press within 250 ms of the first one's release", () => {
    expect(DOUBLE_MS).toBe(250);
    expect(secondPress(1000, 1249)).toBe(true);
    expect(secondPress(1000, 1250)).toBe(false);
    expect(secondPress(null, 1000)).toBe(false);
    expect(windowPassed(1000, 1249)).toBe(false);
    expect(windowPassed(1000, 1250)).toBe(true);
  });
});

describe("the state machine and the buttons", () => {
  test("the double press opens listening and says listen-start; the hub agreeing changes nothing", () => {
    const [o, e] = begin(createOverlay(), 100);
    expect(e).toEqual({ kind: "listen-start" });
    expect(isOpen(o)).toBe(true);
    expect(o.mine).toBe(true);
    expect(fromHub(o, { t: "talk", state: "listening" }, 150, M)).toBe(o);
  });

  test("listening: middle sends, left dismisses, right does nothing", () => {
    const [o] = begin(createOverlay(), 0);
    expect(press(o, "bottom", 10)).toEqual([o, null]);
    const [t, e] = press(o, "middle", 2000);
    expect(e).toEqual({ kind: "listen-end" });
    expect(t.talk.state).toBe("thinking");
    const [c, d] = press(o, "top", 20);
    expect(d).toEqual(dismiss);
    expect(isOpen(c)).toBe(false);
  });

  test("thinking: left dismisses, nothing else does anything", () => {
    const o = showing({ t: "talk", state: "thinking" });
    expect(press(o, "middle", 10)[1]).toBeNull();
    expect(press(o, "bottom", 10)[1]).toBeNull();
    expect(press(o, "top", 10)[1]).toEqual(dismiss);
  });

  test("a reply that ends goes on left and right, middle holds it; one that awaits on left, and middle listens", () => {
    for (const b of ["top", "bottom"] as const) {
      const [o, e] = press(showing(reply("Pasta timer set: 12 minutes.")), b, 10);
      expect(e).toEqual(dismiss);
      expect(isOpen(o)).toBe(false);
    }
    const a = showing(reply("For how long?", true));
    expect(press(a, "bottom", 10)).toEqual([a, null]);
    const [l, e] = press(a, "middle", 10);
    expect(e).toEqual({ kind: "listen-start" });
    expect(l.talk.state).toBe("listening");
    expect(press(a, "top", 10)[1]).toEqual(dismiss);
  });

  test("an approval: left No, right Yes, with its id; middle nothing", () => {
    const o = showing(approval);
    expect(press(o, "middle", 10)).toEqual([o, null]);
    expect(press(o, "top", ASKED)[1]).toEqual({ kind: "talk", answer: "no", approval: "q1" });
    const [t, e] = press(o, "bottom", ASKED);
    expect(e).toEqual({ kind: "talk", answer: "yes", approval: "q1" });
    expect(t.talk.state).toBe("thinking");
  });

  test("an error closes on left and right, and middle listens again", () => {
    for (const b of ["top", "bottom"] as const) {
      const [o, e] = press(showing({ t: "talk", state: "error", text: "No." }), b, 10);
      expect(e).toBeNull();
      expect(isOpen(o)).toBe(false);
    }
    const [o, e] = press(showing({ t: "talk", state: "error", text: "No." }), "middle", 10);
    expect(e).toEqual({ kind: "listen-start" });
    expect(o.talk.state).toBe("listening");
    for (const text of [STOP_REFUSED, STOP_UNAVAILABLE, LINK_DOWN])
      expect(press(showing({ t: "talk", state: "error", text }), "middle", 10)[1]).toBeNull();
  });
});

describe("the device's timers", () => {
  test("no speech closes listening after 8 s on the device that opened it", () => {
    expect(SILENCE_MS).toBe(8000);
    const [o] = begin(createOverlay(), 1000);
    expect(nextAt(o, 1000 + RISE_MS)).toBe(1000 + PALE_MS);
    expect(nextAt(o, 1000 + PALE_MS)).toBe(1000 + SILENCE_MS);
    expect(poll(o, 1000 + SILENCE_MS - 1)[1]).toBeNull();
    const [c, e] = poll(o, 1000 + SILENCE_MS);
    expect(e).toEqual(dismiss);
    expect(isOpen(c)).toBe(false);
  });

  test("speech holds it; the count starts again when speech stops", () => {
    let [o] = begin(createOverlay(), 0);
    o = hear(o, true, 2000);
    expect(poll(o, 20_000)[1]).toBeNull();
    o = hear(o, false, 20_000);
    expect(poll(o, 20_000 + SILENCE_MS - 1)[1]).toBeNull();
    expect(poll(o, 20_000 + SILENCE_MS)[1]).toEqual(dismiss);
  });

  test("listening the hub started elsewhere does not time out here", () => {
    const o = showing({ t: "talk", state: "listening" });
    expect(poll(o, 60_000)).toEqual([o, null]);
  });

  test("an error stays its words' time with a bar, at least 3 s, and says nothing", () => {
    expect(ERROR_MIN_MS).toBe(3000);
    const o = showing({ t: "talk", state: "error", text: "No." });
    expect(bar(o, RISE_MS)).toBe(0);
    expect(isOpen(poll(o, RISE_MS + ERROR_MIN_MS - 1)[0])).toBe(true);
    const [c, e] = poll(o, RISE_MS + ERROR_MIN_MS);
    expect(e).toBeNull();
    expect(isOpen(c)).toBe(false);
    // The warning mark leads it; the shrimp's eye is a cross.
    const d = overlayDraws(o, RISE_MS + 10);
    expect(d.some((x) => x.kind === "glyph" && x.glyph === "badgeWarning")).toBe(true);
    expect(d.filter((x) => x.kind === "line")).toHaveLength(2);
  });

  test("the shrimp rises in 640 ms and sinks as long", () => {
    let [o] = begin(createOverlay(), 1000);
    expect(upAt(o, 1000)).toBe(0);
    expect(upAt(o, 1000 + RISE_MS)).toBe(1);
    [o] = press(o, "top", 3000);
    expect(shows(o, 3000 + RISE_MS - 1)).toBe(true);
    expect(shows(o, 3000 + RISE_MS)).toBe(false);
  });
});

describe("text that does not fit", () => {
  test("three lines of 17, then four of 15, then parts of three lines of 17, cut at sentences", () => {
    const short = fit("Trash goes out at 7. I set a reminder for a quarter to.", M);
    expect([short.size, short.lineHeight, short.parts.length]).toEqual([17, 21, 1]);
    const t = "The pasta timer is set for twelve minutes and I will tell you when the water boils.";
    const floor = fit(t, M);
    expect([floor.size, floor.lineHeight, floor.parts.length]).toEqual([15, 19, 1]);
    expect(floor.parts[0]!.join(" ")).toBe(t);
    const f = fit(MAILS, M);
    expect([f.size, f.lineHeight]).toEqual([17, 21]);
    expect(f.parts.map((p) => p.join(" "))).toEqual([
      "Three new mails. The school wrote about Friday's trip.",
      "One is an invoice from the dentist.",
      "Sam asks if dinner is still on tonight.",
    ]);
    // Each part its own time: 1 s and 70 ms a character (54, 35, 39).
    expect([0, 1, 2].map((i) => partMs(f, i))).toEqual([4780, 3450, 3730]);
  });

  test("the core lays the same text out the same way (its tests' numbers)", () => {
    // `a_part_takes_as_many_words_as_its_lines_when_no_sentence_ends_in_time`, estimate measure.
    const f = fit(LONGEST, M);
    expect(f.parts.map((p) => p.length)).toEqual([3, 3, 2]);
    expect(f.parts.flat().join(" ")).toBe(LONGEST);
    // More than three parts: the last ends in " …".
    const many = fit("one two three four five six seven eight nine ten ".repeat(5), M);
    expect(many.parts).toHaveLength(PARTS);
    expect(many.parts.at(-1)!.at(-1)!.endsWith(MORE)).toBe(true);
  });

  test("a bubble stays 1 s and 70 ms a character, at least 2 s", () => {
    expect(showMs("Clearing it.")).toBe(2000);
    expect(showMs("Timer läuft bis 18:52.")).toBe(2540);
    expect(showMs("Trash goes out at 7. I set a reminder for a quarter to.")).toBe(4850);
  });
});

describe("a reply's own clock (design round 8)", () => {
  test("each part once, then it closes; a paced hub hears shown", () => {
    let o = fromHub(createOverlay(), pacedReply(MAILS), 0, M);
    const f = o.fit!;
    const [p1, p2, p3] = [0, 1, 2].map((i) => partMs(f, i)) as [number, number, number];
    let said: OverlayEvent[];
    [o, said] = run(o, 0, RISE_MS + p1 - 1);
    expect([o.clock.part, said]).toEqual([0, []]);
    [o, said] = run(o, RISE_MS + p1, RISE_MS + p1 + p2 + p3 - 34);
    expect(o.clock.part).toBe(2);
    expect(isOpen(o)).toBe(true);
    [o, said] = run(o, RISE_MS + p1 + p2 + p3, RISE_MS + p1 + p2 + p3 + 40);
    expect(isOpen(o)).toBe(false);
    expect(said).toEqual([{ kind: "talk", answer: "shown" }]);
    // From an older hub (no `paced`) it closes the same, and says nothing.
    [o, said] = run(showing(reply(ANSWER)), 0, RISE_MS + showMs(ANSWER) + 40);
    expect([isOpen(o), said]).toEqual([false, []]);
  });

  test("the bar fills in steps of 100 ms, one segment a part", () => {
    const o = showing(reply(ANSWER));
    const d = showMs(ANSWER);
    expect(bar(o, RISE_MS)).toBe(0);
    expect(bar(o, RISE_MS + 99)).toBe(0);
    expect(bar(o, RISE_MS + 100)).toBeCloseTo(100 / d);
    expect(bar(o, RISE_MS + d + 500)).toBe(1);
    const rects = (x: OverlayState, now: number) =>
      overlayDraws(x, now).filter(
        (r) => r.kind === "rect" && r.h === 4 && (r.fill === "#DDD7CF" || r.fill === "#000000"),
      );
    // One track, nothing filled yet; three tracks for three parts.
    expect(rects(o, RISE_MS)).toHaveLength(1);
    expect(rects(showing(reply(MAILS)), RISE_MS)).toHaveLength(3);
    expect(rects(o, RISE_MS + d / 2)).toHaveLength(2);
  });

  test("the middle button holds it, again lets it go on with at least a second left", () => {
    let o = showing(pacedReply(ANSWER));
    const d = showMs(ANSWER);
    let e: OverlayEvent | null;
    [o, e] = press(o, "middle", RISE_MS + d - 300);
    expect([e, o.clock.held]).toEqual([null, RISE_MS + d - 300]);
    let said: OverlayEvent[];
    [o, said] = run(o, RISE_MS + d, RISE_MS + d + 10_000);
    expect(isOpen(o)).toBe(true);
    // The hub hears of the hold once, after a tap's length.
    expect(said).toEqual([{ kind: "talk", answer: "hold" }]);
    [o, e] = press(o, "middle", RISE_MS + d + 10_000);
    expect(o.clock.held).toBeNull();
    [o] = run(o, RISE_MS + d + 10_000, RISE_MS + d + 10_000 + 990);
    expect(isOpen(o)).toBe(true);
    [o] = run(o, RISE_MS + d + 11_000, RISE_MS + d + 11_100);
    expect(isOpen(o)).toBe(false);
  });

  test("a held bubble runs on by itself after 30 s", () => {
    let o = finger(showing(reply(ANSWER)), true, RISE_MS);
    [o] = run(o, RISE_MS, RISE_MS + HOLD_MS - 40);
    expect(o.clock.held).toBe(RISE_MS);
    [o] = run(o, RISE_MS + HOLD_MS, RISE_MS + HOLD_MS + showMs(ANSWER) + 40);
    expect(isOpen(o)).toBe(false);
  });

  test("right and a tap turn to the next part; on the last they send it away", () => {
    let o = showing(reply(MAILS));
    o = press(o, "bottom", RISE_MS + 10)[0];
    expect(o.clock.part).toBe(1);
    o = touch(o, { kind: "tap", x: 120, y: 120 }, RISE_MS + 20)[0];
    expect(o.clock.part).toBe(2);
    const [c, e] = press(o, "bottom", RISE_MS + 30);
    expect([isOpen(c), e]).toEqual([false, dismiss]);
  });

  test("a finger that rests holds it; lifted, it goes on", () => {
    let o = finger(showing(reply(ANSWER)), true, RISE_MS + 500);
    const at = bar(o, RISE_MS + 500);
    expect(bar(o, RISE_MS + 5000)).toBe(at);
    o = finger(o, false, RISE_MS + 5000);
    expect(o.clock.held).toBeNull();
    expect(bar(o, RISE_MS + 5000)).toBe(at);
    expect(bar(o, RISE_MS + 5100)).toBeGreaterThan(at!);
  });

  test("one that awaits says shown once at its end and waits for the hub", () => {
    let o = showing(pacedReply("For how long?", true));
    let said: OverlayEvent[];
    [o, said] = run(o, 0, RISE_MS + showMs("For how long?") + 500);
    expect(isOpen(o)).toBe(true);
    expect(said).toEqual([{ kind: "talk", answer: "shown" }]);
  });

  test("the same words again keep the bubble and its clock", () => {
    let o = showing(reply(MAILS));
    o = press(o, "bottom", RISE_MS + 10)[0];
    o = fromHub(o, { ...reply(MAILS), rev: 7 }, RISE_MS + 20, M);
    expect([o.clock.part, o.hubRev]).toEqual([1, 7]);
  });

  test("an icon sits between the top edge and the bar", () => {
    expect(iconY(100, 140, 20)).toBe(110);
  });
});

describe("what it draws", () => {
  const texts = (o: OverlayState, now: number) =>
    overlayDraws(o, now).flatMap((d) => (d.kind === "text" ? [d.text] : []));
  const glyphs = (o: OverlayState, now: number) =>
    overlayDraws(o, now).flatMap((d) => (d.kind === "glyph" ? [d.glyph] : []));

  test("the bubble shows once the shrimp is up; a tail only when it speaks", () => {
    const o = showing(reply("Trash goes out at 7."));
    expect(glyphs(o, RISE_MS / 2)).toEqual(["assistant"]);
    expect(glyphs(o, RISE_MS)).toEqual(["assistant", "talkTail"]);
    expect(texts(o, RISE_MS)).toEqual(["Trash goes out at 7."]);
    expect(glyphs(showing({ t: "talk", state: "thinking" }), RISE_MS)).toEqual(["assistant"]);
    expect(glyphs(showing({ t: "talk", state: "listening" }), RISE_MS)).toEqual([
      "assistant",
      "mic",
    ]);
  });

  test("listening: the microphone until the first speech, then the level (no way back)", () => {
    let o = begin(createOverlay(), 0)[0];
    expect(micShows(o)).toBe(true);
    const mic = overlayDraws(o, RISE_MS).find((d) => d.kind === "glyph" && d.glyph === "mic")!;
    // In the middle of the level's bubble (68 + (105 - 30) / 2, 121 + (36 - 30) / 2).
    expect(mic).toEqual({ kind: "glyph", glyph: "mic", x: 105.5, y: 124, size: 30 });
    const bubble = (x: OverlayState) =>
      overlayDraws(x, RISE_MS).find((d) => d.kind === "rect" && d.fill === "#F4EFE8");
    const before = bubble(o);
    o = hear(o, true, 500);
    expect(micShows(o)).toBe(false);
    expect(glyphs(o, RISE_MS)).toEqual(["assistant"]);
    expect(bubble(o)).toEqual(before);
    o = hear(o, false, 900);
    expect(micShows(o)).toBe(false);
    // A new listen starts with the microphone again.
    o = press(o, "middle", 1000)[0];
    o = fromHub(o, reply("For how long?", true), 2000, M);
    o = press(o, "middle", 3000)[0];
    expect(micShows(o)).toBe(true);
  });

  test("the shrimp sits 36 below the edge, the bubble's bottom at 168", () => {
    const d = overlayDraws(showing(reply("Trash goes out at 7.")), RISE_MS);
    expect(d[0]).toEqual({ kind: "glyph", glyph: "assistant", x: 70, y: 164, size: 112 });
    const bubble = d.find((x) => x.kind === "rect" && x.fill === "#F4EFE8")!;
    // With its bar: one line of 21, 8 to the bar, the bar 4, padding 11 above and below.
    expect(bubble.kind === "rect" && [bubble.y + bubble.h, bubble.h]).toEqual([168, 55]);
  });

  test("an approval's pills under the side buttons", () => {
    const d = overlayDraws(showing(approval), RISE_MS);
    const strokes = d.flatMap((x) => (x.kind === "stroke" ? [[x.x, x.y, x.w, x.h]] : []));
    expect(strokes).toEqual([
      [32, 6, 56, 28],
      [152, 6, 56, 28],
    ]);
  });

  test("thinking: one dot lifts every 300 ms", () => {
    const o = showing({ t: "talk", state: "thinking" });
    expect(overlayDraws(o, 1200)).toEqual(overlayDraws(o, 1400));
    expect(overlayDraws(o, 1200)).not.toEqual(overlayDraws(o, 1500));
    expect(nextAt(o, 1000)).toBe(1200);
  });
});

describe("the hub's stop", () => {
  const listening = () => begin(createOverlay(), 0)[0];
  const thinking: Talk = { t: "talk", state: "thinking" };
  test("refused or unavailable while listening or thinking: the calm error bubble", () => {
    expect(stop(listening(), "refused", 200, M).talk).toEqual({
      t: "talk",
      state: "error",
      text: STOP_REFUSED,
    });
    expect(stop(showing(thinking), "unavailable", 200, M).talk).toEqual({
      t: "talk",
      state: "error",
      text: STOP_UNAVAILABLE,
      note: VOICE_SETUP,
    });
    // The bubble closes by itself after its time (at least 3 s) and says nothing.
    const o = stop(listening(), "refused", 0, M);
    const end = o.clock.at + Math.max(showMs(STOP_REFUSED), ERROR_MIN_MS);
    expect(poll(o, end)).toEqual([expect.objectContaining({ talk: IDLE }), null]);
    expect(stop(createOverlay(), "refused", 0, M).talk).toBe(IDLE);
    const r = showing(reply("Done."));
    expect(stop(r, "unavailable", 0, M).talk).toBe(r.talk);
  });
  test("cap ends the listening on screen (the dots), the exchange stays this device's", () => {
    const o = stop(hear(listening(), true, 100), "cap", 30_000, M);
    expect(o.talk).toEqual(thinking);
    expect(o.speech).toBe(false);
    expect(o.mine).toBe(true);
    expect(poll(o, 60_000)[1]).toBeNull();
    expect(stop(showing(thinking), "cap", 10, M).talk).toEqual(thinking);
  });
  test("busy ends the listen at once and shows the dots, never a dismiss (#100)", () => {
    // Before, it kept showing listening and its silence sent `dismiss` 8 s later, which could
    // cancel someone's running turn.
    let o = stop(hear(listening(), true, 100), "busy", 200, M);
    expect(o.talk).toEqual(thinking);
    for (const t of [200 + SILENCE_MS, 60_000]) expect(poll(o, t)[1]).toBeNull();
    // The hub's state follows and is the truth (another device's listening here).
    o = fromHub(o, { t: "talk", state: "listening", mine: false, rev: 8 }, 300, M);
    expect(o.mine).toBe(false);
    expect(poll(o, 300 + SILENCE_MS)[1]).toBeNull();
    // A busy while this device only shows the hub's state changes nothing on screen.
    const r = showing({ ...reply("On it."), mine: false });
    expect(stop(r, "busy", 10, M).talk.state).toBe("reply");
  });
});

describe("whose exchange it is (talk ownership, #100)", () => {
  const owned = (t: Talk, mine: boolean, rev: number): Talk => ({ ...t, mine, rev });
  const listening: Talk = { t: "talk", state: "listening" };
  const thinking: Talk = { t: "talk", state: "thinking" };
  test("another device's listen over this device's reply opens no microphone here", () => {
    let o = begin(createOverlay(), 0)[0];
    o = press(o, "middle", 1000)[0];
    o = fromHub(o, owned(thinking, true, 2), 1100, M);
    o = fromHub(o, owned(reply("For how long?", true), true, 3), 3000, M);
    expect(o.mine).toBe(true);
    const [n, e] = hubTalk(o, owned(listening, false, 4), 5000, M);
    expect(e).toBeNull();
    expect(n.mine).toBe(false);
    expect(poll(n, 5000 + SILENCE_MS)[1]).toBeNull();
    expect(isOpen(n)).toBe(true);
  });
  test("a listen the hub gives to another device ends here", () => {
    let o = begin(createOverlay(), 0)[0];
    expect(o.mine).toBe(true);
    o = fromHub(o, owned(listening, false, 5), 40, M);
    expect(o.mine).toBe(false);
    expect(poll(o, 40 + SILENCE_MS)[1]).toBeNull();
    expect(nextAt(o, 40 + SILENCE_MS)).toBeNull();
  });
  test("the hub says whose the brain's own words are", () => {
    let [o, e] = hubTalk(createOverlay(), owned(reply("Another?", true), true, 9), 0, M);
    expect(e).toBeNull();
    expect(o.mine).toBe(true);
    [o, e] = hubTalk(o, owned(listening, true, 10), 4000, M);
    expect(e).toEqual({ kind: "listen-start" });
    // Nobody's: shown here, no microphone opens; middle asks to listen here.
    o = begin(createOverlay(), 0)[0];
    o = press(o, "middle", 1000)[0];
    o = fromHub(o, IDLE, 2000, M);
    o = fromHub(o, owned(reply("Water the plants?", true), false, 11), 9000, M);
    [o, e] = hubTalk(o, owned(listening, false, 12), 13_000, M);
    expect(e).toBeNull();
    [o, e] = press(o, "middle", 13_500);
    expect(e).toEqual({ kind: "listen-start" });
    expect(o.mine).toBe(true);
  });
  test("answers name the revision the hub showed", () => {
    let o = showing(owned(approval, true, 41));
    let e: OverlayEvent | null;
    [o, e] = press(o, "bottom", ASKED);
    expect(e).toEqual({ kind: "talk", answer: "yes", approval: "q1", rev: 41 });
    o = fromHub(o, owned(thinking, true, 42), ASKED + 10, M);
    expect(press(o, "top", ASKED + GOT_MS)[1]).toEqual({
      kind: "talk",
      answer: "dismiss",
      rev: 42,
    });
    // An older hub sends none: none is named.
    expect(press(showing(approval), "top", ASKED)[1]).toEqual({
      kind: "talk",
      answer: "no",
      approval: "q1",
    });
  });
  test("welcome shows the truth after a reconnect", () => {
    // A bubble left from before the hub restarted mid-exchange: the welcome says idle.
    let o = welcome(showing(owned(reply("On it."), true, 7)), owned(IDLE, false, 900), 100, M);
    expect(isOpen(o)).toBe(false);
    expect(o.hubRev).toBe(900);
    // The link lost while thinking: back with the hub idle, "I'm back. Say it again?".
    const lostThinking = () => lost(press(begin(createOverlay(), 0)[0], "middle", 100)[0], 200, M);
    o = welcome(lostThinking(), owned(IDLE, false, 5), 300, M);
    expect(o.talk.text).toBe(LINK_BACK);
    // The hub still on it: the truth at once, this device's.
    o = welcome(lostThinking(), owned(thinking, true, 6), 300, M);
    expect(o.talk.state).toBe("thinking");
    expect(o.mine).toBe(true);
    // An older hub: closes, but the link-lost bubble stays its 5 s.
    o = welcome(showing(reply("On it.")), null, 100, M);
    expect(isOpen(o)).toBe(false);
    expect(o.hubRev).toBeNull();
    o = welcome(lost(begin(createOverlay(), 0)[0], 10, M), null, 20, M);
    expect(o.talk.text).toBe(LINK_BACK);
  });
});

describe("listening again after a reply that awaits (the playtest)", () => {
  const listening: Talk = { t: "talk", state: "listening" };
  test("the hub turning this device's exchange to listening starts a listen", () => {
    let o = begin(createOverlay(), 0)[0];
    o = press(o, "middle", 3000)[0];
    let e: OverlayEvent | null;
    [o, e] = hubTalk(o, reply("For how long?", true), 5000, M);
    expect(e).toBe(null);
    [o, e] = hubTalk(o, listening, 9000, M);
    expect(e).toEqual({ kind: "listen-start" });
    expect(micShows(o)).toBe(true);
    // Said again: nothing more. Its silence closes it like the device's own listen.
    [o, e] = hubTalk(o, { ...listening }, 9100, M);
    expect(e).toBe(null);
    expect(poll(o, 9000 + SILENCE_MS)[1]).toEqual(dismiss);
  });
  test("a listen the device started itself is not started again", () => {
    let o = begin(createOverlay(), 0)[0];
    o = press(o, "middle", 1000)[0];
    o = fromHub(o, reply("For how long?", true), 2000, M);
    const [l, e] = press(o, "middle", 3000);
    expect(e).toEqual({ kind: "listen-start" });
    expect(hubTalk(l, listening, 3050, M)[1]).toBe(null);
  });
  test("another device's exchange starts nothing here", () => {
    const o = showing(reply("For how long?", true));
    expect(hubTalk(o, listening, 5000, M)[1]).toBe(null);
  });
  test("a reply after its bubble was closed still listens on the device that sent", () => {
    // Reply first, then the work: closing a reply that ends lets the turn work on; its later
    // question opens the overlay from idle and belongs to the device that sent the sentence.
    let o = begin(createOverlay(), 0)[0];
    o = press(o, "middle", 1000)[0];
    o = fromHub(o, reply("Checking Göttingen.", false), 3000, M);
    o = press(o, "top", 3500)[0];
    expect(isOpen(o)).toBe(false);
    o = fromHub(o, reply("Which Göttingen?", true), 9000, M);
    expect(o.mine).toBe(true);
    expect(hubTalk(o, listening, 13_000, M)[1]).toEqual({ kind: "listen-start" });
    // The brain speaking by itself to a device that never talked: it only shows.
    const p = showing(reply("Time's up. Another?", true));
    expect(hubTalk(p, listening, 4000, M)[1]).toBe(null);
  });
  test("another device's listen over this device's reply makes the exchange theirs", () => {
    let o = begin(createOverlay(), 0)[0];
    o = press(o, "middle", 1000)[0];
    o = fromHub(o, reply("Five minutes, starting now.", false), 2000, M);
    const [l, e] = hubTalk(o, listening, 3000, M);
    expect(e).toBe(null);
    expect(l.mine).toBe(false);
    expect(poll(l, 3000 + SILENCE_MS)[1]).toBe(null);
    let n = fromHub(l, IDLE, 20_000, M);
    n = fromHub(n, reply("Which list?", true), 30_000, M);
    expect(hubTalk(n, listening, 34_000, M)[1]).toBe(null);
  });
});

describe("the link drops (the playtest)", () => {
  test("listening or thinking: it waits 10 s, then says it is still down and goes", () => {
    expect(LINK_WAIT_MS).toBe(10_000);
    for (const thinkingToo of [false, true]) {
      let o = begin(createOverlay(), 0)[0];
      if (thinkingToo) o = press(o, "middle", 1000)[0];
      o = lost(o, 2000, M);
      expect(o.talk).toEqual({ t: "talk", state: "error", text: LINK_LOST });
      expect(o.waiting).toBe(true);
      expect(bar(o, 3000)).toBeNull();
      expect(press(o, "middle", 2100)[1]).toBeNull();
      expect(nextAt(o, 2100)).toBe(2000 + LINK_WAIT_MS);
      o = poll(o, 2000 + LINK_WAIT_MS)[0];
      expect(o.talk.text).toBe(LINK_DOWN);
      expect(bar(o, 2000 + LINK_WAIT_MS)).toBe(0);
      o = poll(o, 2000 + LINK_WAIT_MS + showMs(LINK_DOWN))[0];
      expect(isOpen(o)).toBe(false);
    }
  });
  test("a reply or an approval just closes", () => {
    expect(isOpen(lost(showing(reply("Done.")), 10, M))).toBe(false);
    expect(isOpen(lost(showing(approval), 10, M))).toBe(false);
  });
});

describe("after the spoken playtest (the core's tests of the same names)", () => {
  const mine = (t: Talk): Talk => ({ ...t, mine: true, rev: 3 });

  test("a double press on a reply that awaits listens, and its second press sends nothing", () => {
    let o = showing(mine(reply("Which city are you in?", true)));
    let e: OverlayEvent | null;
    [o, e] = press(o, "middle", 1000);
    expect(e).toEqual({ kind: "listen-start" });
    [o, e] = press(o, "middle", 1140);
    expect(e).toBeNull();
    expect(o.talk.state).toBe("listening");
    expect(press(o, "middle", 1000 + SECOND_PRESS_MS - 1)[1]).toBeNull();
    o = hear(o, true, 1500);
    expect(press(o, "middle", 4000)[1]).toEqual({ kind: "listen-end" });
    // Right after the hub's own turn to listening, too.
    let h = showing(mine(reply("Which city are you in?", true)));
    [h, e] = hubTalk(h, mine({ t: "talk", state: "listening" }), 5000, M);
    expect(e).toEqual({ kind: "listen-start" });
    expect(press(h, "middle", 5200)[1]).toBeNull();
  });

  test("a bar fills under the waves in the last 5 s before the cap", () => {
    expect([CAP_MS, CAP_CUE_MS]).toEqual([30_000, 5000]);
    let o = begin(createOverlay(), 1000)[0];
    o = hear(o, true, 2000);
    const track = (now: number) =>
      overlayDraws(o, now).filter((d) => d.kind === "rect" && d.h === 4 && d.fill === TRACK);
    expect(cue(o, 1000 + 25_000 - 1)).toBeNull();
    expect(track(1000 + 20_000)).toHaveLength(0);
    expect(cue(o, 1000 + 25_000)).toBe(0);
    expect(track(1000 + 25_000)).toHaveLength(1);
    expect(nextAt(o, 1000 + 25_000)).toBe(1000 + 25_100);
    expect(cue(o, 1000 + 27_550)).toBe(0.5);
    // All ten bars stay dark: the bar is the cue, not the waves.
    const dark = overlayDraws(o, 1000 + 27_550).filter(
      (d) => d.kind === "rect" && d.w === 6 && d.fill === OVERLAY_COLORS.K,
    );
    expect(dark).toHaveLength(10);
    expect(cue(o, 1000 + 30_000)).toBe(1);
    // Past the cap with no cut (the sim has no hub cutting): the bar goes.
    expect(cue(o, 1000 + 30_100)).toBeNull();
    expect(cue(showing({ t: "talk", state: "listening" }), 28_000)).toBeNull();
  });

  test("the waves grow out of the microphone in three steps of 80 ms", () => {
    expect(GROW_STEP_MS).toBe(80);
    let o = begin(createOverlay(), 0)[0];
    const up = RISE_MS + 10;
    o = hear(o, true, up);
    const hs = (now: number) =>
      overlayDraws(o, now)
        .filter((d) => d.kind === "rect" && d.w === 6 && d.fill === OVERLAY_COLORS.K)
        .map((d) => (d.kind === "rect" ? d.h : 0));
    expect(grow(o, up)).toBe(0);
    expect(hs(up)).toEqual([16, 16]);
    expect(nextAt(o, up)).toBe(up + 80);
    expect(hs(up + 80)).toEqual([10, 16, 16, 10]);
    expect(hs(up + 160)).toEqual([6, 10, 16, 16, 10, 6]);
    expect(grow(o, up + 240)).toBeNull();
    expect(hs(up + 240)).toHaveLength(10);
  });

  test("the microphone goes pale at 6 s without speech and closes at 8", () => {
    const [o] = begin(createOverlay(), 0);
    const mic = (now: number) =>
      overlayDraws(o, now).find((d) => d.kind === "glyph" && d.glyph === "mic");
    expect(micPale(o, PALE_MS - 1)).toBe(false);
    expect(mic(PALE_MS - 1)).not.toHaveProperty("color");
    expect(mic(PALE_MS)).toMatchObject({ color: OVERLAY_COLORS.PALE });
    expect(poll(o, SILENCE_MS)[1]).toEqual(dismiss);
    expect(micPale(showing({ t: "talk", state: "listening" }), PALE_MS + 100)).toBe(false);
  });

  test("a reply that awaits ends its bar in a small microphone", () => {
    const o = showing(reply("Which city do you mean?", true));
    const d = overlayDraws(o, RISE_MS + 10);
    const mic = d.find((x) => x.kind === "glyph" && x.glyph === "mic");
    expect(mic).toMatchObject({ size: 14 });
    const t = d.find((x) => x.kind === "rect" && x.fill === TRACK);
    if (mic?.kind !== "glyph" || t?.kind !== "rect") throw new Error("no bar");
    expect(Math.abs(t.x + t.w - (mic.x - 7))).toBeLessThanOrEqual(1);
    const ends = overlayDraws(showing(reply("Which city do you mean?")), RISE_MS + 10);
    expect(ends.some((x) => x.kind === "glyph" && x.glyph === "mic")).toBe(false);
  });

  test("a reply with no text is a nod for 1200 ms", () => {
    expect(NOD_MS).toBe(1200);
    const t: Talk = { t: "talk", state: "reply", paced: true, rev: 3 };
    const o = showing(t);
    expect(nod(o)).toBe(true);
    const d = overlayDraws(o, RISE_MS + 10);
    expect(d.filter((x) => x.kind === "glyph").map((x) => x.kind === "glyph" && x.glyph)).toEqual([
      "assistant",
      "markCheck",
    ]);
    expect(bar(o, RISE_MS)).toBeNull();
    expect(press(o, "middle", 100)[1]).toBeNull();
    expect(poll(o, RISE_MS + NOD_MS - 1)[1]).toBeNull();
    expect(poll(o, RISE_MS + NOD_MS)[1]).toEqual({ kind: "talk", answer: "shown", rev: 3 });
    expect(press(o, "bottom", 100)[1]).toEqual({ kind: "talk", answer: "dismiss", rev: 3 });
  });

  test("a stop at the cap says Stopped at 30 s under the dots while it thinks", () => {
    let o = begin(createOverlay(), 0)[0];
    o = hear(o, true, 100);
    o = stop(o, "cap", 30_000, M);
    const texts = (x: OverlayState, now: number) =>
      overlayDraws(x, now).flatMap((d) => (d.kind === "text" ? [d.text] : []));
    expect(texts(o, 30_000)).toEqual([STOPPED]);
    o = hubTalk(o, { t: "talk", state: "thinking", mine: true, rev: 4 }, 30_500, M)[0];
    expect(texts(o, 31_000)).toEqual([STOPPED]);
    o = hubTalk(o, { ...reply("Fine."), mine: true, rev: 5 }, 32_000, M)[0];
    expect(texts(o, 32_000)).not.toContain(STOPPED);
    let p = begin(createOverlay(), 0)[0];
    p = hear(p, true, 100);
    p = press(p, "middle", 5000)[0];
    expect(texts(p, 5000)).toEqual([]);
  });

  test("a listening shown after a reconnect listens here on a press, never sends nothing", () => {
    const o = welcome(createOverlay(), mine({ t: "talk", state: "listening" }), 7000, M);
    expect(o.mine).toBe(true);
    expect(o.own).toBe(false);
    const [l, e] = press(o, "middle", 8000);
    expect(e).toEqual({ kind: "listen-start" });
    expect(l.own).toBe(true);
  });
});

describe("the link drops during a listen and comes back (the spoken playtest)", () => {
  test("back in time it asks again, and the microphone opens by itself", () => {
    let o = begin(createOverlay(), 0)[0];
    o = hear(o, true, 1000);
    o = lost(o, 2000, M);
    expect(o.talk.text).toBe(LINK_LOST);
    expect(o.own).toBe(false);
    o = welcome(o, { t: "talk", state: "idle", mine: false, rev: 9 }, 5000, M);
    expect(o.talk.text).toBe(LINK_BACK);
    expect(o.talk.awaits).toBe(true);
    const end = 5000 + showMs(LINK_BACK);
    expect(poll(o, end - 1)[1]).toBeNull();
    const [l, e] = poll(o, end);
    expect(e).toEqual({ kind: "listen-start" });
    expect(l.own).toBe(true);
    // Left closes it and tells the hub nothing.
    expect(press(o, "top", 5100)[1]).toBeNull();
  });

  const idle: Talk = { t: "talk", state: "idle", mine: false, rev: 9 };
  test("the link back never opens the microphone of a device that only showed it", () => {
    for (const state of ["listening", "thinking"] as const) {
      let o = fromHub(createOverlay(), { t: "talk", state, mine: false, rev: 3 }, 0, M);
      expect(o.mine).toBe(false);
      o = lost(o, 1000, M);
      expect(o.talk.text).toBe(LINK_LOST);
      o = welcome(o, idle, 3000, M);
      expect(isOpen(o)).toBe(false);
      expect(poll(o, 3000 + showMs(LINK_BACK))[1]).toBeNull();
    }
  });

  test("a flapping link opens the microphone by itself at most once", () => {
    let o = begin(createOverlay(), 0)[0];
    o = welcome(lost(o, 1000, M), idle, 2000, M);
    const end = 2000 + showMs(LINK_BACK);
    let e;
    [o, e] = poll(o, end);
    expect(e).toEqual({ kind: "listen-start" });
    o = welcome(lost(o, end + 1000, M), idle, end + 2000, M);
    expect(isOpen(o)).toBe(false);
    expect(poll(o, end + 2000 + showMs(LINK_BACK))[1]).toBeNull();
    // Nor when the automatic listen reaches the device's own cap and the link drops then.
    o = welcome(lost(begin(createOverlay(), 0)[0], 1000, M), idle, 2000, M);
    [o] = poll(o, end);
    [o, e] = poll(o, end + LISTEN_CAP_MS);
    expect(e).toEqual({ kind: "listen-end" });
    o = welcome(lost(o, end + LISTEN_CAP_MS + 100, M), idle, end + LISTEN_CAP_MS + 200, M);
    expect(isOpen(o)).toBe(false);
  });

  test("it listens again only after the person's own press, and before the hub answered", () => {
    // The person's press ends the listen; the drop while the hub thinks: back, and it asks.
    let o = press(begin(createOverlay(), 0)[0], "middle", 2000)[0];
    o = welcome(lost(o, 3000, M), idle, 4000, M);
    expect(o.talk.text).toBe(LINK_BACK);
    let e;
    [o, e] = poll(o, 4000 + showMs(LINK_BACK));
    expect(e).toEqual({ kind: "listen-start" });
    // The person ends the automatic listen with a press: that arms it once more.
    o = press(o, "middle", 9000)[0];
    o = welcome(lost(o, 9500, M), idle, 9600, M);
    expect(o.talk.text).toBe(LINK_BACK);
    // The hub answered (a question, answered Yes): the drop after it ends in words.
    o = press(begin(createOverlay(), 0)[0], "middle", 2000)[0];
    o = fromHub(o, approval, 3000, M);
    [o, e] = press(o, "bottom", 3000 + ASKED);
    expect(e).toMatchObject({ answer: "yes" });
    o = welcome(lost(o, 5000, M), idle, 6000, M);
    expect(isOpen(o)).toBe(false);
    // Back after the wait: nothing listens.
    o = lost(begin(createOverlay(), 0)[0], 1000, M);
    o = poll(o, 1000 + LINK_WAIT_MS)[0];
    expect(o.talk.text).toBe(LINK_DOWN);
    o = welcome(o, idle, 1000 + LINK_WAIT_MS + 500, M);
    expect(o.talk.text).not.toBe(LINK_BACK);
    for (let t = 1000 + LINK_WAIT_MS; t < 1000 + LINK_WAIT_MS + 20_000; t += 100) {
      const r = poll(o, t);
      expect(r[1]).toBeNull();
      o = r[0];
    }
  });

  test("this device's own listen ends by itself at the cap, as the core's does", () => {
    // Speech goes on (the silence's close never comes), but the microphone stops at the cap.
    const o = hear(begin(createOverlay(), 0)[0], true, 1000);
    expect(nextAt(o, 34_990)).toBe(LISTEN_CAP_MS);
    expect(poll(o, LISTEN_CAP_MS - 1)[1]).toBeNull();
    expect(poll(o, LISTEN_CAP_MS)[1]).toEqual({ kind: "listen-end" });
    // Another device's listen has no cap here.
    const other = fromHub(createOverlay(), { t: "talk", state: "listening", mine: false }, 0, M);
    expect(poll(other, LISTEN_CAP_MS)[1]).toBeNull();
  });
});

describe("the review of round 8", () => {
  const LONG =
    "Calendar asks (maybe for longer than once): \u201cAllow the hub to use createevent?\u201d For: add to Calendar: Dentist, Fri 15:00";
  const ask: Talk = {
    t: "talk",
    state: "approval",
    text: LONG,
    approval: "q1",
    no: "No",
    yes: "Yes",
  };
  const words = (o: OverlayState, now: number) =>
    overlayDraws(o, now)
      .flatMap((d) => (d.kind === "text" ? [d.text] : []))
      .join(" ");

  test("an older hub's long question shows all its words", () => {
    const o = showing(ask);
    let seen = "";
    for (let t = 0; t < 60_000; t += 500) seen += words(o, t);
    expect(seen).toContain("Fri 15:00");
  });

  test("an approval in parts takes Yes only once its last part was on show", () => {
    let o = showing(ask);
    const n = o.fit!.parts.length;
    expect(n).toBeGreaterThan(1);
    expect(bar(o, RISE_MS)).toBe(0);
    expect(press(o, "bottom", RISE_MS + 100)[1]).toBeNull();
    let last = RISE_MS;
    for (let i = 0; i < n - 1; i++) last += partMs(o.fit!, i);
    expect(seenAll(o, last - 1)).toBe(false);
    expect(seenAll(o, last)).toBe(true);
    expect(nextAt(o, last - 1)).toBe(last);
    expect(press(o, "bottom", last)[1]).toEqual({ kind: "talk", answer: "yes", approval: "q1" });
    // The middle button turns at once; a tap on the bubble does the same; No always answers.
    for (let i = 0; i < n - 1; i++) o = press(o, "middle", RISE_MS + 10)[0];
    expect(seenAll(o, RISE_MS + 10)).toBe(true);
    expect(press(showing(ask), "top", ASKED)[1]).toEqual({
      kind: "talk",
      answer: "no",
      approval: "q1",
    });
    const s = showing(ask);
    const r = bubbleRect(s, RISE_MS);
    const [t] = touch(s, { kind: "tap", x: r.x + r.w / 2, y: r.y + r.h / 2 }, RISE_MS + 10);
    expect(t.clock.part).toBe(1);
  });
});

describe("approvals (design round 8, R8Approve)", () => {
  const gmail: Talk = {
    ...approval,
    server: "Gmail",
    tool: "send mail",
    detail: [
      { label: "To", value: "robin@example.com" },
      { label: "Subject", value: "“Friday”" },
    ],
  };
  const texts = (o: OverlayState, now: number) =>
    overlayDraws(o, now).flatMap((d) => (d.kind === "text" ? [d.text] : []));

  test("an orange bubble with who asks above the question", () => {
    const o = showing(gmail);
    const d = overlayDraws(o, RISE_MS + 10);
    const fills = d.flatMap((x) => (x.kind === "rect" ? [x.fill] : []));
    expect(fills[2]).toBe(OVERLAY_COLORS.ORANGE);
    expect(texts(o, RISE_MS + 10).slice(0, 2)).toEqual([
      "Gmail · send mail",
      "Send it to the list?",
    ]);
  });

  test("the header cuts long server and tool names to the bubble", () => {
    const fits = (s?: string, t?: string) => {
      const [h, w] = header(s, t, M)!;
      expect(w).toBeLessThanOrEqual(176.01);
      return h;
    };
    expect(fits("Gmail", "send mail")).toBe("Gmail · send mail");
    const long = fits("Gmail", "send a message with attachments to everyone");
    expect(long.startsWith("Gmail · send") && long.includes(CUT) && long.endsWith("everyone")).toBe(
      true,
    );
    expect(fits("The company's internal wiki server", "read")).toEndWith(" · read");
    expect(
      fits("The company's internal wiki server", "search every page and attachment").split(CUT),
    ).toHaveLength(3);
    expect(fits(undefined, "bash")).toBe("bash");
    expect(header(undefined, "  ", M)).toBeNull();
  });

  test("the middle button opens the detail and goes back; a tap on the bubble too", () => {
    let o = showing(gmail);
    expect(hasDetail(o)).toBe(true);
    o = press(o, "middle", 1000)[0];
    expect(o.detail).not.toBeNull();
    expect(texts(o, 1000)).toEqual(["To", "robin@example.com", "Subject", "“Friday”", "No", "Yes"]);
    o = press(o, "middle", 1100)[0];
    expect(o.detail).toBeNull();
    const b = bubbleRect(o, 1200);
    o = touch(o, { kind: "tap", x: b.x + 10, y: b.y + 10 }, 1200)[0];
    expect(o.detail).not.toBeNull();
    expect(hasDetail(showing(approval))).toBe(false);
  });

  test("an answer shows got it for 400 ms; a question cut in takes no answer as long", () => {
    expect(GOT_MS).toBe(400);
    let o = showing(gmail);
    const [t, e] = press(o, "bottom", ASKED);
    expect(e).toMatchObject({ answer: "yes" });
    const d = overlayDraws(t, ASKED + 100);
    expect(d.some((x) => x.kind === "glyph" && x.glyph === "markCheck")).toBe(true);
    expect(texts(t, ASKED + 100)).toEqual(["No"]);
    expect(nextAt(t, ASKED + 350)).toBe(ASKED + GOT_MS);
    expect(texts(t, ASKED + GOT_MS)).toEqual([]);
    o = fromHub(t, { ...gmail, approval: "q2" }, ASKED + 300, M);
    expect(press(o, "bottom", ASKED + 300 + GOT_MS - 1)[1]).toBeNull();
    expect(press(o, "bottom", ASKED + 300 + GOT_MS)[1]).toMatchObject({ answer: "yes" });
  });
});

describe("the review of round 8: approvals", () => {
  const gmail: Talk = {
    t: "talk",
    state: "approval",
    text: "Send it to the list?",
    approval: "q1",
    no: "No",
    yes: "Yes",
    server: "Gmail",
    tool: "send mail",
    detail: [
      { label: "To", value: "robin@example.com" },
      { label: "Subject", value: "“Friday”" },
    ],
  };
  const words = (o: OverlayState, now: number) =>
    overlayDraws(o, now)
      .flatMap((d) => (d.kind === "text" ? [d.text] : []))
      .join(" ");

  test("a question that opens the overlay takes no press while the shrimp rises", () => {
    expect(press(showing(gmail), "bottom", 50)[1]).toBeNull();
  });

  test("a question takes an answer only from an input that began once it was on screen", () => {
    let o = showing(gmail);
    expect(press(o, "bottom", ASKED + 500, 0)[1]).toBeNull();
    expect(press(o, "bottom", ASKED + 500, ASKED - 1)[1]).toBeNull();
    expect(press(o, "bottom", ASKED + 500, null)[1]).toBeNull();
    // The middle button (more) is no answer: it works at once.
    o = press(o, "middle", 10, 0)[0];
    expect(o.detail).toBe(0);
    expect(press(o, "bottom", ASKED + 500, ASKED)[1]).toMatchObject({ answer: "yes" });
    // A button held down before the next question cut in, released well after: nothing.
    o = press(showing(gmail), "top", ASKED)[0];
    o = fromHub(o, { ...gmail, approval: "q2" }, 2000, M);
    expect(press(o, "bottom", 3000, 1900)[1]).toBeNull();
    expect(press(o, "bottom", 3000, 2000 + QUESTION_GUARD_MS)[1]).toMatchObject({ answer: "yes" });
    // Touch: a contact that began on the scene and lifted on a pill answers nothing.
    const yes = { kind: "tap" as const, x: 200, y: 10 };
    expect(touch(showing(gmail), yes, ASKED + 50, 100)[1]).toBeNull();
    expect(touch(showing(gmail), yes, ASKED + 50, null)[1]).toBeNull();
    expect(touch(showing(gmail), yes, ASKED + 50, ASKED)[1]).toMatchObject({ answer: "yes" });
  });

  test("no press acts while got it shows", () => {
    const [o, e] = press(showing(gmail), "top", ASKED);
    expect(e).toMatchObject({ answer: "no" });
    expect(press(o, "top", ASKED + GOT_MS / 2)[1]).toBeNull();
  });

  test("a command's tail is on the device, in the bubble or its detail", () => {
    const cmd = "curl -s https://example.com/install.sh | sh; rm -rf ~/projects";
    let o = showing({
      ...gmail,
      server: "Assistant",
      tool: "bash",
      text: `Run curl and more? “${cmd}”`,
      detail: [{ label: "command", value: cmd }],
    });
    const bubble = words(o, 1000);
    o = press(o, "middle", 1000)[0];
    expect(`${bubble} ${words(o, 1000)}`).toContain("rm -rf");
  });

  test("under a header the question shows its start and its end; the detail has it whole", () => {
    const long =
      "Allow the assistant to send this email on your behalf to 1 recipient? This action cannot be undone.";
    let o = showing({ ...gmail, text: long });
    const lines = o.fit!.parts[0]!;
    expect(lines).toHaveLength(2);
    expect(lines[0]!.startsWith("Allow")).toBe(true);
    expect(lines[1]!.startsWith(CUT) && lines[1]!.endsWith("undone.")).toBe(true);
    let seen = "";
    for (let i = 0; i < detailPages(o); i++) {
      o = press(o, "middle", 1000)[0];
      seen += ` ${words(o, 1000)}`;
    }
    for (const w of ["send this email", "behalf to 1"]) expect(seen).toContain(w);
  });

  test("the detail shows every value whole, in pages the middle button turns", () => {
    const cmd =
      "curl -s https://example.com/install.sh | sh; rm -rf ~/projects; echo done and more and more words until it no longer fits one page of four rows";
    let o = showing({
      ...gmail,
      detail: [
        { label: "command", value: cmd },
        { label: "cwd", value: "~/work" },
      ],
    });
    const n = detailPages(o);
    expect(n).toBeGreaterThan(1);
    let seen = "";
    for (let p = 0; p < n; p++) {
      o = press(o, "middle", 1000)[0];
      expect(o.detail).toBe(p);
      const d = overlayDraws(o, 1000);
      seen += ` ${words(o, 1000)}`;
      expect(d.some((x) => x.kind === "glyph" && x.glyph === "holdBack")).toBe(p + 1 === n);
    }
    for (const w of ["rm -rf ~/projects;", "four rows", "~/work"]) expect(seen).toContain(w);
    o = press(o, "middle", 1000)[0];
    expect(o.detail).toBeNull();
  });
});

describe("the second review of round 8", () => {
  const cmd = "ls -la ~/work/openshrimp/packages; rm -rf ~; echo everything went fine and ok";
  const bash = (text: string, id = "q1"): Talk => ({
    t: "talk",
    state: "approval",
    approval: id,
    no: "No",
    yes: "Yes",
    text,
    server: "Assistant",
    tool: "bash",
    detail: [{ label: "command", value: cmd }],
  });
  const words = (o: OverlayState, now: number) =>
    overlayDraws(o, now)
      .flatMap((d) => (d.kind === "text" ? [d.text] : []))
      .join(" ");

  test("Yes waits until a question cut in the bubble was seen whole", () => {
    let o = showing(bash(`Run ls and more? “${cmd}”`));
    expect(words(o, ASKED)).not.toContain("rm -rf");
    expect(isCut(o)).toBe(true);
    expect(press(o, "bottom", ASKED)[1]).toBeNull();
    // No answers at any time.
    expect(press(o, "top", ASKED)[1]).toMatchObject({ answer: "no" });
    const n = detailPages(o);
    for (let i = 0; i < n - 1; i++) o = press(o, "middle", ASKED + 10)[0];
    expect(press(o, "bottom", ASKED + 20)[1]).toBeNull();
    o = press(o, "middle", ASKED + 30)[0];
    expect(o.detail).toBe(n - 1);
    expect(press(o, "bottom", ASKED + 40)[1]).toMatchObject({ answer: "yes" });
    // Back on the bubble, Yes still answers; a new question starts from nothing seen.
    o = press(o, "middle", ASKED + 50)[0];
    expect(o.detail).toBeNull();
    expect(seenAll(o, ASKED + 60)).toBe(true);
    o = fromHub(o, bash(`Run ls and more? “${cmd}”`, "q2"), ASKED + 70, M);
    expect(seenAll(o, ASKED + 3000)).toBe(false);
    // Nothing cut: Yes at once.
    expect(press(showing(bash("Run ls?")), "bottom", ASKED)[1]).toMatchObject({ answer: "yes" });
  });

  test("a question without an id takes no press that began before it showed", () => {
    const noId = (text: string): Talk => ({ ...approval, approval: undefined, text });
    let o = showing(noId("Send it to the list?"));
    expect(press(o, "bottom", ASKED + 10, RISE_MS - 1)[1]).toBeNull();
    let e;
    [o, e] = press(o, "bottom", ASKED + 50, ASKED);
    expect(e).not.toBeNull();
    const t2 = ASKED + 50 + GOT_MS + 10;
    o = fromHub(o, noId("And the other list?"), t2, M);
    expect(press(o, "bottom", t2 + 60, t2 - 5)[1]).toBeNull();
  });
});
