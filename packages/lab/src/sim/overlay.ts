import type { StopMessage, Talk } from "@openshrimp/protocol";
import { color } from "@openshrimp/schema";
import type { Measure } from "../render/measure.ts";
import { P } from "../render/tokens.ts";
import { ease } from "./frame.ts";
import type { Above, Cover, Layer } from "./screen.ts";
import { pillAreas, type Gesture } from "./touch.ts";

/**
 * The shrimp overlay (#118, epic #101; round 5's "Stage", `R5dStage`, `R5dTalkFlow`) as the
 * device draws it (`shrimp_core::overlay`, the same numbers from `metrics.Overlay`): the hub's
 * talk state over the dimmed scene, the buttons while it is open, the double press that opens
 * it, the device's own timers (no speech for 8 s closes listening on the device that opened it;
 * an error bubble closes after 5 s) and text that does not fit (17, then the floor of 15, then
 * parts of three lines of 17). A reply keeps its own clock (design round 8, `R8Reply`): 1 s and
 * 70 ms a character, at least 2 s, each part once, with a bar that fills (one segment a part); a
 * finger on the glass or the middle button holds it; right turns to the next part. Listening shows a microphone until the first speech (the typed sentence), then the
 * level; the hub turning this device's exchange to listening starts a listen (`hubTalk`); a
 * `stop` ends a listen at once (`cap` and `busy` show the dots); the link dropping while it
 * listens or thinks says so (`lost`); `welcome` shows the truth (`welcome`). A hub that says whose
 * the exchange is (`mine`, talk ownership, #100) is believed, and answers name its revision
 * (`rev`). Pure: the state goes in with the time and comes out new, so the simulator and the
 * tests replay it. `Overlay.tsx` draws `overlayDraws`.
 */

type Num =
  | "shrimp"
  | "shrimpX"
  | "shrimpBelow"
  | "rise"
  | "riseMs"
  | "viewBox"
  | "eyeX"
  | "eyeY"
  | "eyeTalk"
  | "eyeListen"
  | "dim"
  | "bubbleBottom"
  | "padX"
  | "padY"
  | "radius"
  | "ring"
  | "textWidth"
  | "weight"
  | "tail"
  | "tailX"
  | "tailTop"
  | "dot"
  | "dotGap"
  | "dotsW"
  | "dotsH"
  | "dotLift"
  | "dotStepMs"
  | "levelBar"
  | "levelStep"
  | "levelH"
  | "mic"
  | "pillW"
  | "pillH"
  | "pillTop"
  | "pillBorder"
  | "pillPad"
  | "doubleMs"
  | "silenceMs"
  | "capMs"
  | "capCueMs"
  | "errorMs"
  | "readMs"
  | "charMs"
  | "minMs"
  | "parts"
  | "barH"
  | "barGap"
  | "barMinW"
  | "partGap"
  | "barStepMs"
  | "holdMs"
  | "holdLeftMs"
  | "growStepMs"
  | "paleMs"
  | "micSmall"
  | "micGap"
  | "nodMs"
  | "nodW"
  | "nodH"
  | "nodCheck"
  | "noteGap"
  | "askGap"
  | "quoteLines"
  | "moreW"
  | "moreX"
  | "moreDot"
  | "moreDotGap"
  | "pillMark"
  | "gotMs"
  | "detailLines"
  | "detailGap"
  | "detailRowGap"
  | "errorMinMs"
  | "linkWaitMs"
  | "warn"
  | "warnGap"
  | "errorTextW"
  | "oopsArm"
  | "oopsW";
type List = "textSizes" | "lineHeights" | "lines" | "level" | "pillX" | "grow";
export const O = P.metrics.Overlay as Record<Num, number> & Record<List, number[]>;

export const DOUBLE_MS = O.doubleMs;
export const SILENCE_MS = O.silenceMs;
/**
 * This device's own listen ends here by itself, speech or not, should the hub's cap (`stop`
 * `cap` at 30 s) never come (`shrimp_core::overlay::LISTEN_CAP_MS`; the core's vectors check
 * the two agree).
 */
export const LISTEN_CAP_MS = 35_000;
/** The hub's cap on a listen (30 s of audio), counted here from this device's listen's start. */
export const CAP_MS = O.capMs;
/** The last stretch before the cap: the level's bars go pale one by one from the right. */
export const CAP_CUE_MS = O.capCueMs;
/** A middle press this soon after this device's listen began is a double press's second one. */
export const SECOND_PRESS_MS = 2 * O.doubleMs;
export const ERROR_MS = O.errorMs;
/** An error stays its words' time with a bar, at least this long (design round 8). */
export const ERROR_MIN_MS = O.errorMinMs;
/** The link dropped while it listened or thought: the device waits this long for it. */
export const LINK_WAIT_MS = O.linkWaitMs;
export const RISE_MS = O.riseMs;
export const DOT_STEP_MS = O.dotStepMs;
export const FRAME_MS = 33;
export const READ_MS = O.readMs;
export const CHAR_MS = O.charMs;
export const MIN_MS = O.minMs;
/** A reply in parts has at most this many. */
export const PARTS = O.parts;
export const BAR_STEP_MS = O.barStepMs;
/** A held bubble runs on by itself after this long. */
export const HOLD_MS = O.holdMs;
/** Let go, a bubble has at least this long left. */
export const HOLD_LEFT_MS = O.holdLeftMs;
/** A hold is told to the hub after a tap's length (`shrimp_core::touch::TAP_MS`). */
export const HOLD_SAID_MS = 500;
/** The microphone becomes the waves (M2): three steps this long, then the live level. */
export const GROW_STEP_MS = O.growStepMs;
/** No speech this long: the microphone goes pale (H2), before it closes at `SILENCE_MS`. */
export const PALE_MS = O.paleMs;
/** A reply with no text is a nod (N1): the check, this long. */
export const NOD_MS = O.nodMs;
/** Under the thinking dots after the hub's cap cut the listen. */
export const STOPPED = "Stopped at 30 s";
/** An approval answered: "got it" this long; a question cut in takes no answer as long. */
export const GOT_MS = O.gotMs;
/** What a cut header part or detail line ends with. */
export const CUT = "…";
/** What a last part that cannot hold the rest ends with. */
export const MORE = " …";

const W = color("warmWhite");
const K = color("black");
const PALE = color("pale");
const TRACK = color("trackOnWhite");
const DIM_ON_WHITE = color("dimOnWhite");
const ORANGE = color("orange");
const ORANGE_HALF = color("orangeHalf");
const OFF = color("dimOnWhite");
const DIM = color("dim");
const SCREEN = P.canvas.width;

/** How long a text stays on screen: 1 s and 70 ms a character, at least 2 s (each part its own). */
export function showMs(text: string): number {
  return Math.max(MIN_MS, READ_MS + CHAR_MS * [...text].length);
}

/** Where an icon `size` high sits: centred between the bubble's top edge and its bar's top. */
export function iconY(top: number, below: number, size: number): number {
  return (top + below - size) / 2;
}

// ---------- the double press ----------

/** The release of a single middle press waiting for the window, or null. */
export type DoublePress = number | null;

/** The middle button went down at `at`: is it the second press of a double press? */
export function secondPress(first: DoublePress, at: number): boolean {
  return first !== null && at - first < DOUBLE_MS;
}

/** Has the window of a waiting single press passed at `now` (it acts now)? */
export function windowPassed(first: DoublePress, now: number): boolean {
  return first !== null && now - first >= DOUBLE_MS;
}

// ---------- text that fits the bubble ----------

export interface Fit {
  size: number;
  lineHeight: number;
  /** Parts of lines (one when it fits one bubble). */
  parts: string[][];
  widths: number[][];
  /** The widest line of all parts (the bubble keeps it from part to part). */
  w: number;
}

/** The lines of the part with the most. */
export const fitLines = (f: Fit) => Math.max(0, ...f.parts.map((p) => p.length));
/** How long part `i` stays. */
export const partMs = (f: Fit, i: number) => (f.parts[i] ? showMs(f.parts[i]!.join(" ")) : 0);

const measured = (m: Measure, size: number) => (s: string) => m(s, size, O.weight, 0);

/** Greedy word wrap; line `i` may be `max(i)` wide; a word wider than its line breaks. */
function wrap(text: string, width: (s: string) => number, max: (i: number) => number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const cand = cur ? `${cur} ${word}` : word;
    if (width(cand) <= max(lines.length)) {
      cur = cand;
      continue;
    }
    if (cur) lines.push(cur);
    cur = "";
    let rest = [...word];
    while (width(rest.join("")) > max(lines.length)) {
      let cut = 1;
      for (let i = 2; i < rest.length; i++) {
        if (width(rest.slice(0, i).join("")) > max(lines.length)) break;
        cut = i;
      }
      lines.push(rest.slice(0, cut).join(""));
      rest = rest.slice(cut);
    }
    cur = rest.join("");
  }
  if (cur) lines.push(cur);
  return lines;
}

/** A word that ends a sentence (a closing quote or bracket may follow its mark). */
const endsSentence = (w: string) => /[.!?…]["'”’)]*$/.test(w);

/**
 * Three lines of 17 in 176 units; else four of 15 (the floor); else parts of three lines of 17
 * (round 8's F2), at most `PARTS`. A part ends where a sentence ends when the rest still fits the
 * parts that are left; else it holds as many words as its three lines take. A last part that
 * cannot hold the rest ends in `MORE` (`shrimp_core::overlay::fit`).
 */
export function fit(text: string, m: Measure): Fit {
  return fitWidth(text, m, O.textWidth);
}

/** `fit` within `width` (an error's words beside its mark: 146). */
export function fitWidth(text: string, m: Measure, maxW: number): Fit {
  const done = (i: number, parts: string[][]): Fit => {
    const width = measured(m, O.textSizes[i]!);
    const widths = parts.map((p) => p.map(width));
    return {
      size: O.textSizes[i]!,
      lineHeight: O.lineHeights[i]!,
      parts,
      widths,
      w: Math.max(0, ...widths.flat()),
    };
  };
  for (let i = 0; i < O.textSizes.length; i++) {
    const l = wrap(text, measured(m, O.textSizes[i]!), () => maxW);
    if (l.length <= O.lines[i]!) return done(i, [l]);
  }
  const per = O.lines[0]!;
  const width = measured(m, O.textSizes[0]!);
  const words = text.split(/\s+/).filter(Boolean);
  const linesOf = (w: string[]) => wrap(w.join(" "), width, () => maxW);
  const parts: string[][] = [];
  let i = 0;
  while (i < words.length) {
    const rest = words.slice(i);
    const all = linesOf(rest);
    if (all.length <= per) {
      parts.push(all);
      break;
    }
    if (parts.length + 1 >= PARTS) {
      // The last part: as much as three lines hold, then " …".
      const more = width(MORE);
      const l = wrap(rest.join(" "), width, (k) => (k + 1 === per ? maxW - more : maxW)).slice(
        0,
        per,
      );
      l[l.length - 1] += MORE;
      parts.push(l);
      break;
    }
    // The most words its lines take…
    let k = 1;
    for (let j = rest.length - 1; j >= 1; j--)
      if (linesOf(rest.slice(0, j)).length <= per) {
        k = j;
        break;
      }
    // …or fewer, to the end of a sentence, when the rest still fits the parts left.
    const left = (PARTS - parts.length - 1) * per;
    for (let j = k; j >= 1; j--)
      if (endsSentence(rest[j - 1]!) && linesOf(rest.slice(j)).length <= left) {
        k = j;
        break;
      }
    parts.push(linesOf(rest.slice(0, k)));
    i += k;
  }
  return done(0, parts);
}

// ---------- the state ----------

export interface OverlayState {
  talk: Talk;
  /** When the content on show began (the dots, the pages and the timers count from here). */
  since: number;
  fit: Fit | null;
  pills: [{ label: string; w: number }, { label: string; w: number }] | null;
  /** The approval's header and detail, laid out (design round 8, S2). */
  ask: Ask | null;
  /** The approval's detail page on show (the middle button, a tap on the bubble), or null. */
  detail: number | null;
  /** An approval was just answered: Yes or No, and when ("got it"). */
  got: { yes: boolean; at: number } | null;
  /**
   * The question on show was on screen from then: it takes an answer only from an input that
   * began `QUESTION_GUARD_MS` after (I2, the review of round 8; `QuestionGuard`).
   */
  askedAt: number;
  /**
   * How many of the detail's pages have been on show for the question on screen (the second
   * review of round 8: Yes waits for the last when the bubble cut the question).
   */
  seenPages: number;
  /** The link-lost bubble waits for the link (`LINK_LOST`, no bar). */
  waiting: boolean;
  /**
   * The person's own press started a listen here or ended one, and the hub has not answered
   * since: a link drop may then end in `LINK_BACK` and one listen by itself (the review of round
   * 8). The automatic listen arms nothing: at most one per press.
   */
  armed: boolean;
  /** The link dropped while armed: back within the wait, the device asks and listens. */
  back: boolean;
  /** The device's own reply that awaits (`LINK_BACK`): at its end it listens by itself. */
  local: boolean;
  /** `LINK_BACK`'s automatic listen holds until then (`Overlay::listen_by`): covered at or
   * after it, it lapses and the words wait for a press; undefined: lapsed, or none. */
  listenBy?: number;
  /** An error's dim line, laid out. */
  note: [string, number] | null;
  /** `LINK_DOWN` laid out when the link dropped. */
  downFit?: Fit | null;
  /** The shrimp: from (0 down, 1 up) to, starting at. */
  rise: { from: number; to: number; at: number };
  /** This device opened the conversation or sent last: its silence closes the listening. */
  mine: boolean;
  /**
   * This device sent the last sentence (or answer) the hub has, even after its overlay closed: a
   * reply that opens the overlay later belongs to it. Another device's listen or sentence clears
   * it (`shrimp_core::overlay::Overlay::last`).
   */
  last: boolean;
  /** Speech is heard (the typed sentence stands in). */
  speech: boolean;
  /** Speech was heard since this listen began: the level shows, not the microphone. */
  heard: boolean;
  /**
   * The listening on show is this device's own listen (its double press, a press, or the hub's
   * turn to listening it followed); false for one it only shows (another device's, or the hub's
   * after a reconnect): a middle press there listens here (`shrimp_core::overlay::Overlay::own`).
   */
  own: boolean;
  /** When this device's listen began (the cap's bar counts from here). */
  listenAt: number;
  /** When the first speech of this listen was heard (the waves grow out of the microphone). */
  heardAt: number;
  /** The hub's cap cut this device's listen: "Stopped at 30 s" while it thinks (its width). */
  capped: number | null;
  /** The revision of the hub's last `talk` (#100): answers name it. Null from an older hub. */
  hubRev: number | null;
  /** A reply's clock (design round 8): its parts, its bar, the hold. */
  clock: Clock;
  /** Whether it can be seen (`cover`, decided by `screen.ts`'s `screenCover`). */
  cover: Cover;
  /** The approval the hub was told this device cannot show (`unshown`); undefined: none. */
  unshown?: string | null;
  /** Since when it is on screen for input (it opened, or was seen again after a cover): an
   * input begun before never reaches it (`Overlay::seen_from`). */
  seenFrom?: number;
}

/** A bubble's own clock (`shrimp_core::overlay::Clock`). */
export interface Clock {
  /** The part on show. */
  part: number;
  /** When the part's time began (moved on by a hold). */
  at: number;
  /** Held since then, or null. */
  held: number | null;
  /** A finger rests on the glass. */
  finger: boolean;
  /** The middle button holds it. */
  button: boolean;
  /** The hub was told of this hold (`hold`). */
  holdSaid: boolean;
  /** The hub was told the reply was shown (`shown`). */
  said: boolean;
  /** An approval in parts: its last part has been on show (Yes answers from then on). */
  seen: boolean;
  /**
   * Something else is on screen instead (`cover`): it holds the clock for as long as it lasts
   * (no 30 s run-on), and the bar runs on with at least `HOLD_LEFT_MS` once it shows again.
   */
  covered?: boolean;
}

const CLOCK: Clock = {
  part: 0,
  at: 0,
  held: null,
  finger: false,
  button: false,
  holdSaid: false,
  said: false,
  seen: false,
};

/** What the device sends the hub. */
export type OverlayEvent =
  | { kind: "listen-start" }
  | { kind: "listen-end" }
  | {
      kind: "talk";
      answer: "yes" | "no" | "dismiss" | "shown" | "hold";
      approval?: string;
      rev?: number;
    }
  | {
      kind: "talk";
      answer: "unshown";
      approval?: string;
      why: Above;
      rev?: number;
    };

export const IDLE: Talk = { t: "talk", state: "idle" };

export function createOverlay(): OverlayState {
  return {
    talk: IDLE,
    since: 0,
    fit: null,
    pills: null,
    ask: null,
    detail: null,
    got: null,
    askedAt: 0,
    seenPages: 0,
    waiting: false,
    armed: false,
    back: false,
    local: false,
    note: null,
    rise: { from: 0, to: 0, at: 0 },
    mine: false,
    last: false,
    speech: false,
    heard: false,
    own: false,
    listenAt: 0,
    heardAt: 0,
    capped: null,
    hubRev: null,
    clock: CLOCK,
    cover: "seen",
  };
}

export const isOpen = (o: OverlayState) => o.talk.state !== "idle";

function linear(o: OverlayState, now: number): number {
  const { from, to, at } = o.rise;
  const span = Math.abs(to - from);
  if (span <= 0) return to;
  const k = Math.min(1, Math.max(0, (now - at) / (RISE_MS * span)));
  return from + (to - from) * k;
}

/** How far the shrimp is up at `now`, eased (0…1). */
export const upAt = (o: OverlayState, now: number) => ease(linear(o, now));
/** Anything to draw (open, or the shrimp still sinking). */
export const shows = (o: OverlayState, now: number) => isOpen(o) || linear(o, now) > 0;

const same = (a: Talk, b: Talk) => JSON.stringify(a) === JSON.stringify(b);

function set(o: OverlayState, t: Talk, now: number, m?: Measure): OverlayState {
  if (same(t, o.talk)) return o;
  // The same words again (a new revision, the turn's end, `mine` changing): the bubble and its
  // clock go on as they are.
  const words = t.state === "reply" || t.state === "approval" || t.state === "error";
  if (
    words &&
    t.state === o.talk.state &&
    t.text === o.talk.text &&
    !!t.awaits === !!o.talk.awaits &&
    t.approval === o.talk.approval &&
    (o.fit !== null || !m || !t.text)
  )
    return { ...o, talk: t };
  const was = isOpen(o);
  const textual = t.state !== "listening" && t.state !== "thinking";
  const stays = o.talk.state === "listening" && t.state === "listening";
  const pillW = m ? measured(m, O.textSizes[0]!) : () => 0;
  // S2: under the header the question is quoted on two lines, its start and its end; a
  // question cut so is whole in the detail.
  const head = t.state === "approval" && m ? header(t.server, t.tool, m) : null;
  const quote = head && t.text && m ? fitEnds(t.text, m, O.quoteLines) : null;
  const plain = t.text && m && textual && !quote ? fit(t.text, m) : null;
  // Without the header a question past three parts ends in … (an older hub's): its whole is in
  // the detail too.
  const more = plain?.parts.at(-1)?.at(-1)?.endsWith(MORE) ?? false;
  const cut = quote?.[1] || (t.state === "approval" && !head && more);
  const ask = t.state === "approval" && m ? askOf(t, head, cut ? (t.text ?? null) : null, m) : null;
  // A new question: another id, or (a hub that names none) another state before it or other
  // words (the second review of round 8).
  const asks =
    t.state === "approval" &&
    (o.talk.state !== "approval" || o.talk.approval !== t.approval || o.talk.text !== t.text);
  const newQuestion = t.state !== "approval" || asks;
  const next: OverlayState = {
    ...o,
    talk: t,
    since: now,
    heard: stays ? o.heard : false,
    own: stays ? o.own : false,
    capped: o.talk.state === "thinking" && t.state === "thinking" ? o.capped : null,
    fit:
      t.text && m && textual
        ? t.state === "error"
          ? fitWidth(t.text, m, O.errorTextW)
          : quote
            ? quote[0]
            : plain
        : null,
    ask,
    waiting: false,
    back: false,
    // The hub answered (or the device says something itself): the press is spent.
    armed: t.state === "reply" || t.state === "approval" || t.state === "error" ? false : o.armed,
    local: false,
    note:
      t.state === "error" && t.note && m
        ? cutTo(t.note, O.textWidth, measured(m, O.textSizes[1]!))
        : null,
    detail: newQuestion ? null : o.detail,
    seenPages: asks ? 0 : o.seenPages,
    got: t.state === "thinking" ? o.got : null,
    pills:
      t.state === "approval" && m
        ? [
            { label: t.no ?? "No", w: pillW(t.no ?? "No") },
            { label: t.yes ?? "Yes", w: pillW(t.yes ?? "Yes") },
          ]
        : null,
  };
  const open = isOpen(next);
  if (open !== was) next.rise = { from: linear(o, now), to: open ? 1 : 0, at: now };
  if (!open) next.mine = false;
  if (!was && open) next.seenFrom = Math.max(o.seenFrom ?? 0, now);
  // The clock starts once the bubble shows (the shrimp up).
  const { from, to, at } = next.rise;
  const rising = to > 0 && linear(next, now) !== to;
  next.clock = { ...CLOCK, at: rising ? at + Math.floor(RISE_MS * (1 - from)) : now };
  // A question takes an answer only from an input that began once it was on screen for a
  // moment (the bubble up, or the one it cut into).
  if (asks) next.askedAt = next.clock.at;
  // New words while something else is on screen wait for it as the old ones did.
  return next.cover !== "seen" ? waitCovered(next, now) : next;
}

/** Covered at `now`: a question counts as on screen once it shows again, a timed bubble holds. */
function waitCovered(o: OverlayState, now: number): OverlayState {
  let n = o.talk.state === "approval" ? { ...o, askedAt: Math.max(o.askedAt, now) } : o;
  if (timed(n) && !n.clock.covered)
    n = {
      ...n,
      clock: {
        ...n.clock,
        covered: true,
        ...(n.clock.held === null ? { held: now, holdSaid: false } : {}),
      },
    };
  return n;
}

/** Where the overlay stands in the order of who holds the screen (`Overlay::layer`). */
export function overlayLayer(o: OverlayState): Layer | null {
  if (o.talk.state === "idle") return null;
  return o.talk.state === "approval" ? "approval" : "talk";
}

/**
 * The panel fades up from dark: what the overlay shows counts as on screen from `at`, the fade's
 * end (`Overlay::visible_from`): a question's guard, an approval's parts and any input.
 */
export function visibleFrom(o: OverlayState, at: number): OverlayState {
  if (!isOpen(o)) return o;
  o = { ...o, seenFrom: Math.max(o.seenFrom ?? 0, at) };
  if (o.talk.state !== "approval") return o;
  o = { ...o, askedAt: Math.max(o.askedAt, at) };
  if (paged(o) && !o.clock.seen) o = { ...o, clock: { ...o.clock, at: Math.max(o.clock.at, at) } };
  return o;
}

/**
 * Whether the overlay can be seen this round (`shrimp_core::overlay::Overlay::cover`; the
 * decision is `screenCover`'s): covered, a listen of this device ends (`dismiss`), none starts,
 * no press or touch reaches it, a timed bubble holds (`hold` once to a paced hub), a question
 * counts from when it shows again, and under a card above approvals an approval says `unshown`.
 */
export function cover(o: OverlayState, c: Cover, now: number): [OverlayState, OverlayEvent | null] {
  const was = o.cover;
  // "I'm back" not on show by its time: the automatic listen lapses.
  if (o.listenBy !== undefined && now >= o.listenBy && (c !== "seen" || was !== "seen"))
    o = { ...o, listenBy: undefined };
  // What of an approval in parts was on screen stays seen; nothing counts while covered.
  if (c !== "seen" && was === "seen" && paged(o) && partsSeen(o, now))
    o = { ...o, clock: { ...o.clock, seen: true } };
  o = { ...o, cover: c };
  if (c === "seen") {
    if (was !== "seen") o = { ...o, seenFrom: Math.max(o.seenFrom ?? 0, now) };
    // Seen again: an approval in parts not yet seen whole starts its cycle afresh.
    if (was !== "seen" && paged(o) && !o.clock.seen)
      o = { ...o, clock: { ...o.clock, part: 0, at: Math.max(o.clock.at, now) } };
    if (was !== "seen" && o.clock.covered)
      o = holdOff({ ...o, clock: { ...o.clock, covered: false } }, now);
    // The hub was told this approval could not show (`unshown`): it shows now.
    if (
      was !== "seen" &&
      o.talk.state === "approval" &&
      o.unshown !== undefined &&
      o.unshown === (o.talk.approval ?? null)
    ) {
      const approval = o.talk.approval;
      return [
        { ...o, unshown: undefined },
        {
          kind: "talk",
          answer: "shown",
          ...(approval !== undefined ? { approval } : {}),
          ...named(o),
        },
      ];
    }
    return [o, null];
  }
  if (o.talk.state === "listening" && o.mine) return dismiss(o, now);
  o = waitCovered(o, now);
  if (c !== "hidden" && o.talk.state === "approval" && o.unshown !== (o.talk.approval ?? null)) {
    const approval = o.talk.approval;
    return [
      { ...o, unshown: approval ?? null },
      {
        kind: "talk",
        answer: "unshown",
        ...(approval !== undefined ? { approval } : {}),
        why: c,
        ...named(o),
      },
    ];
  }
  return [o, null];
}

/** The double press: a listen opens (`begin`), unless the overlay is covered: then nothing. */
export const listen = (o: OverlayState, now: number): [OverlayState, OverlayEvent | null] =>
  o.cover === "seen" ? begin(o, now) : [o, null];

// ---------- a reply's clock (design round 8) ----------

/** A reply with no text: the nod (N1). */
export const nod = (o: OverlayState) => o.talk.state === "reply" && !o.talk.text;
/** The bubble goes on by itself: a reply with words (with its bar), or the nod. */
export const timed = (o: OverlayState) =>
  o.talk.state === "reply"
    ? o.fit !== null || nod(o)
    : o.talk.state === "error" && o.fit !== null && !o.waiting;
const parts = (o: OverlayState) => o.fit?.parts.length ?? 0;
const partNow = (o: OverlayState) =>
  o.talk.state === "error"
    ? Math.max(showMs(o.talk.text ?? ""), ERROR_MIN_MS)
    : o.fit
      ? partMs(o.fit, o.clock.part)
      : NOD_MS;
const elapsed = (o: OverlayState, now: number) => Math.max(0, (o.clock.held ?? now) - o.clock.at);

/** How far the bar of the part on show has filled at `now` (0…1, in 100 ms steps), or null. */
export function bar(o: OverlayState, now: number): number | null {
  if (paged(o)) {
    const [p, at] = page(o, now);
    const d = o.fit ? partMs(o.fit, p) : 0;
    const e = Math.min(d, Math.floor(Math.max(0, now - at) / BAR_STEP_MS) * BAR_STEP_MS);
    return d > 0 ? e / d : 1;
  }
  if (!timed(o) || nod(o)) return null;
  const d = partNow(o);
  const e = Math.min(d, Math.floor(elapsed(o, now) / BAR_STEP_MS) * BAR_STEP_MS);
  return d > 0 ? e / d : 1;
}

/**
 * An approval longer than one bubble (an older hub's, without the header; the review of round
 * 8): its parts turn by themselves, each its time on screen and then from the first again; the
 * middle button (a tap on the bubble) turns at once. Yes answers only once the last part has
 * been on show; No always (`shrimp_core::overlay::Overlay::paged`).
 */
export const paged = (o: OverlayState) => o.talk.state === "approval" && parts(o) > 1;

/** The approval's part on show at `now`, and when it began. */
export function page(o: OverlayState, now: number): [number, number] {
  let p = o.clock.part;
  let at = o.clock.at;
  const f = o.fit;
  if (!f || !paged(o)) return [p, at];
  const n = f.parts.length;
  let cycle = 0;
  for (let i = 0; i < n; i++) cycle += partMs(f, i);
  if (cycle <= 0) return [p, at];
  if (now - at >= cycle) at += Math.floor((now - at) / cycle) * cycle;
  for (;;) {
    const d = partMs(f, p);
    if (now < at + d) return [p, at];
    at += d;
    p = (p + 1) % n;
  }
}

/**
 * Everything the approval on show says has been on screen by `now`: each part, and when the
 * bubble cut the question the detail to its last page (`shrimp_core::overlay::Overlay::seen_all`).
 */
export function seenAll(o: OverlayState, now: number): boolean {
  return partsSeen(o, now) && (!isCut(o) || o.seenPages >= detailPages(o));
}

/** The bubble cut the question: Yes waits for the detail's last page. */
export const isCut = (o: OverlayState) => o.ask?.cut ?? false;

/** Every part of the approval on show has been on screen by `now` (one part: always). */
function partsSeen(o: OverlayState, now: number): boolean {
  const f = o.fit;
  if (!f || !paged(o) || o.clock.seen) return true;
  if (o.cover !== "seen") return false;
  let toLast = 0;
  for (let i = o.clock.part; i < f.parts.length - 1; i++) toLast += partMs(f, i);
  return now >= o.clock.at + toLast;
}

/** The person turns the approval to its next part. */
function turn(o: OverlayState, now: number): OverlayState {
  const seen = partsSeen(o, now);
  const n = parts(o);
  const part = (page(o, now)[0] + 1) % n;
  return { ...o, clock: { ...o.clock, part, at: now, seen: seen || part + 1 === n } };
}

/** An answer only a hub that runs on the device's clock reads (`paced`). */
const paced = (o: OverlayState, answer: "shown" | "hold"): OverlayEvent | null =>
  o.talk.paced ? { kind: "talk", answer, ...named(o) } : null;

const holdOn = (o: OverlayState, now: number): OverlayState =>
  o.clock.held === null && timed(o)
    ? { ...o, clock: { ...o.clock, held: now, holdSaid: false } }
    : o;

/** Lets go unless something still holds it: the bar runs on with at least a second left. */
function holdOff(o: OverlayState, now: number): OverlayState {
  const c = o.clock;
  if (c.finger || c.button || c.covered || c.held === null) return o;
  let at = c.at + now - c.held;
  if (partNow(o) - (now - at) < HOLD_LEFT_MS) at = now + HOLD_LEFT_MS - partNow(o);
  return { ...o, clock: { ...c, held: null, at } };
}

/**
 * A finger came down on the glass (`true`) or left it: while a bubble with a bar shows, a finger
 * that rests holds it (`shrimp_core::overlay::Overlay::finger`).
 */
export function finger(o: OverlayState, down: boolean, now: number): OverlayState {
  if (down && o.cover !== "seen") return o;
  if (down && timed(o) && !nod(o) && o.talk.state === "reply")
    return holdOn({ ...o, clock: { ...o.clock, finger: true } }, now);
  if (!down && o.clock.finger) return holdOff({ ...o, clock: { ...o.clock, finger: false } }, now);
  return o;
}

const nextPart = (o: OverlayState, now: number): OverlayState => ({
  ...o,
  clock: {
    ...o.clock,
    part: o.clock.part + 1,
    at: now,
    button: false,
    held: o.clock.finger ? now : null,
    holdSaid: false,
  },
});

/** The reply's clock at `now` (`shrimp_core::overlay::Overlay::tick`). */
function tick(o: OverlayState, now: number): [OverlayState, OverlayEvent | null] {
  const h = o.clock.held;
  if (h !== null) {
    if (now - h >= HOLD_MS && !o.clock.covered)
      o = holdOff({ ...o, clock: { ...o.clock, finger: false, button: false } }, now);
    else if (!o.clock.holdSaid && now - h >= HOLD_SAID_MS)
      return [{ ...o, clock: { ...o.clock, holdSaid: true } }, paced(o, "hold")];
    else return [o, null];
  }
  const d = partNow(o);
  if (elapsed(o, now) < d) return [o, null];
  if (o.clock.part + 1 < parts(o)) return [nextPart(o, o.clock.at + d), null];
  // An error goes, saying nothing; the device's own "I'm back" opens the microphone itself.
  if (o.talk.state === "error") return [set(o, IDLE, now), null];
  if (o.local) {
    // Not on show in time: the words wait for a press.
    if (o.listenBy === undefined) return [{ ...o, clock: { ...o.clock, said: true } }, null];
    // Once: the automatic listen arms nothing.
    const [b, e] = begin({ ...o, listenBy: undefined }, now);
    return [{ ...b, armed: false }, e];
  }
  if (o.talk.awaits) {
    if (o.clock.said) return [o, null];
    return [{ ...o, clock: { ...o.clock, said: true } }, paced(o, "shown")];
  }
  return [set(o, IDLE, now), paced(o, "shown")];
}

/** When the reply's clock changes the picture or the state next. */
function tickAt(o: OverlayState, now: number): number | null {
  const h = o.clock.held;
  if (h !== null && o.clock.covered) return o.clock.holdSaid ? null : h + HOLD_SAID_MS;
  if (h !== null) return o.clock.holdSaid ? h + HOLD_MS : Math.min(h + HOLD_SAID_MS, h + HOLD_MS);
  const d = partNow(o);
  const e = elapsed(o, now);
  if (e >= d) return o.talk.awaits && o.clock.said ? null : now;
  const at = Math.max(o.clock.at, now - e);
  return Math.min(at + (Math.floor(e / BAR_STEP_MS) + 1) * BAR_STEP_MS, at + d);
}

/** The hub's `talk` (what `hubTalk` does, without its event). */
export const fromHub = (o: OverlayState, t: Talk, now: number, m: Measure) =>
  hubTalk(o, t, now, m)[0];

/**
 * The hub's `talk`, and a `listen-start` when the hub turned the exchange this device owns to
 * listening (a reply that awaits, after its time) and the device did not start that listen
 * itself: it listens as after its own double press (`shrimp_core::overlay::Overlay::hub`). A
 * device that only shows the exchange starts nothing.
 */
export function hubTalk(
  o: OverlayState,
  t: Talk,
  now: number,
  m: Measure,
): [OverlayState, OverlayEvent | null] {
  const next = set(o, t, now, m);
  if (next === o) return [o, null];
  if (t.rev !== undefined) next.hubRev = t.rev;
  const from = o.talk.state;
  const to = next.talk.state;
  // Only the hub's own turn from a reply that awaits to listening starts a listen; a listening
  // or thinking this device did not cause is another device's (or a typed sentence's).
  const follows = from === "reply" && !!o.talk.awaits && to === "listening";
  const ours = from === "listening" || from === "thinking";
  if (t.mine !== undefined) {
    // A hub that says whose the exchange is (#100): no guessing; a listen it gives to another
    // device is not this one's any more.
    next.mine = t.mine && isOpen(next);
    next.last = t.mine;
  } else if ((to === "listening" || to === "thinking") && !ours && !follows) {
    next.mine = false;
    next.last = false;
  } else if (!isOpen(o) && isOpen(next)) next.mine = next.last;
  if (!next.mine) {
    next.own = false;
    next.armed = false;
  }
  // Covered, no listen starts: the listening ends at the next `cover` (`dismiss`).
  const starts = next.mine && follows && next.cover === "seen";
  if (starts) {
    next.own = true;
    next.listenAt = now;
  }
  return [next, starts ? { kind: "listen-start" } : null];
}

/** The bubble when the link drops while the shrimp listens or thinks: it waits for the link. */
export const LINK_LOST = "I lost the connection. One moment.";
/** The link came back in time: a reply that awaits, then the microphone opens by itself. */
export const LINK_BACK = "I'm back. Say it again?";
/** The link stayed down: an error that goes by itself. */
export const LINK_DOWN = "Still no connection. Try again later.";

/**
 * The link to the hub dropped (`shrimp_core::overlay::Overlay::lost`): listening or thinking,
 * the bubble says so and waits `LINK_WAIT_MS` (no bar); then `LINK_DOWN` (`poll`), or
 * `LINK_BACK` when the link is back in time (`welcome`). Anything else closes.
 */
export function lost(o: OverlayState, now: number, m: Measure): OverlayState {
  const s = o.talk.state;
  if (s === "listening" || s === "thinking")
    return {
      ...set({ ...o, speech: false }, { t: "talk", state: "error", text: LINK_LOST }, now, m),
      mine: false,
      // Only the device whose own press the drop interrupted asks and listens when it is back.
      back: o.mine && o.armed,
      waiting: true,
      downFit: fitWidth(LINK_DOWN, m, O.errorTextW),
    };
  return set({ ...o, speech: false }, IDLE, now, m);
}

/**
 * The hub's `welcome` (`shrimp_core::overlay::Overlay::welcome`), with the talk state it carries
 * (#100; null from an older hub): the truth at once, also over a bubble from before a hub
 * restart; only the link-lost bubble stays its 5 s when the hub says idle. An older hub's welcome
 * closes the overlay but for that bubble. Never a listen.
 */
export function welcome(o: OverlayState, t: Talk | null, now: number, m: Measure): OverlayState {
  const lost = o.talk.state === "error";
  const base = { ...o, hubRev: t?.rev ?? null };
  const idle = !t || t.state === "idle";
  // Back within the wait on a device that only showed the exchange, or after its one automatic
  // listen: the words go, no microphone nobody pressed for (the review of round 8).
  if (o.waiting && !o.back && idle) return set(base, IDLE, now, m);
  // Back within the wait, the hub with nothing on: "I'm back. Say it again?", then the mic.
  if (o.waiting && idle)
    return {
      ...set(base, { t: "talk", state: "reply", text: LINK_BACK, awaits: true }, now, m),
      local: true,
      mine: true,
      listenBy: now + LINK_WAIT_MS,
    };
  if (t && !(lost && t.state === "idle")) return hubTalk(base, t, now, m)[0];
  if (t || lost) return base;
  return hubTalk(base, IDLE, now, m)[0];
}

/** The double press: the overlay opens listening and says `listen-start`. */
export function begin(o: OverlayState, now: number): [OverlayState, OverlayEvent] {
  return [
    {
      ...set(o, { t: "talk", state: "listening" }, now),
      armed: true,
      mine: true,
      last: true,
      own: true,
      listenAt: now,
    },
    { kind: "listen-start" },
  ];
}

/** The bubble for a `stop` `refused` (the hub's `TALK_REFUSED`, `shrimp_core::overlay`). */
export const STOP_REFUSED = "I can't talk over this link yet.";
/** The bubble for a `stop` `unavailable` (the hub's `voiceOff`), `VOICE_SETUP` under it. */
export const STOP_UNAVAILABLE = "Voice isn't set up yet.";
/** Where to set voice up: the dim line under `STOP_UNAVAILABLE`. */
export const VOICE_SETUP = "openshrimp voice setup";

/**
 * The hub's `stop` (voice, epic #102; `shrimp_core::overlay::Overlay::stop`): every reason ends a
 * listen of this device at once. A listen the hub refuses (`refused`: this link may not talk;
 * `unavailable`: voice is not set up) shows the calm error bubble, which closes after `ERROR_MS`
 * by itself; `cap` (30 s heard: the hub transcribes what it has) and `busy` (the hub refused the
 * listen: the shrimp is on the last sentence, or another device holds the exchange, #100) show
 * the dots until the hub's state follows: never a listening whose silence would send `dismiss`.
 */
export function stop(
  o: OverlayState,
  reason: StopMessage["reason"],
  now: number,
  m: Measure,
): OverlayState {
  const quiet = { ...o, speech: false };
  const s = o.talk.state;
  if (reason === "cap" || reason === "busy") {
    if (s !== "listening" || !o.mine) return quiet;
    const thinking = set(quiet, { t: "talk", state: "thinking" }, now, m);
    // The cap: what was said goes as it is, and the bubble says so.
    return reason === "cap"
      ? { ...thinking, capped: measured(m, O.textSizes[1]!)(STOPPED) }
      : thinking;
  }
  const text = reason === "refused" ? STOP_REFUSED : STOP_UNAVAILABLE;
  if (s !== "listening" && s !== "thinking") return quiet;
  const note = reason === "unavailable" ? { note: VOICE_SETUP } : {};
  return set(quiet, { t: "talk", state: "error", text, ...note }, now, m);
}

/** Speech heard or not (the typed sentence); when it stops, the silence counts again. */
export function hear(o: OverlayState, speech: boolean, now: number): OverlayState {
  if (speech === o.speech) return o;
  const listening = o.talk.state === "listening";
  const since = o.speech && !speech && listening ? now : o.since;
  const first = listening && speech && !o.heard;
  return { ...o, speech, since, heard: o.heard || first, heardAt: first ? now : o.heardAt };
}

/** The step of the waves growing out of the microphone (M2): 0 to 2, null once they are live. */
export function grow(o: OverlayState, now: number): number | null {
  if (o.talk.state !== "listening" || !o.heard) return null;
  const g = now - o.heardAt;
  return g >= 0 && g < O.grow.length * GROW_STEP_MS ? Math.floor(g / GROW_STEP_MS) : null;
}

/** The microphone is pale (H2): no speech for `PALE_MS` on the device whose silence closes it. */
export const micPale = (o: OverlayState, now: number) =>
  micShows(o) && o.mine && !o.speech && now - o.since >= PALE_MS;

/** The bubble shows the microphone (listening, no speech yet in this listen). */
export const micShows = (o: OverlayState) => o.talk.state === "listening" && !o.heard;

/**
 * The cap's bar at `now` (`shrimp_core::overlay::Overlay::cue`, C1): how far it has filled
 * (0…1, in 100 ms steps) in the last `CAP_CUE_MS` before the cap of this device's own listen;
 * null before, or before any speech.
 */
export function cue(o: OverlayState, now: number): number | null {
  if (o.talk.state !== "listening" || !o.own || !o.heard) return null;
  const into = now - o.listenAt - (CAP_MS - CAP_CUE_MS);
  // Past the cap with no cut (no hub cuts here, and the sim has no 35 s backstop): the bar
  // goes rather than stay full. The core keeps it full until its backstop ends the listen.
  if (into < 0 || into > CAP_CUE_MS) return null;
  return (Math.floor(into / BAR_STEP_MS) * BAR_STEP_MS) / CAP_CUE_MS;
}

/** When the cap's bar steps next after `now`, if it does. */
function cueStepAfter(o: OverlayState, now: number): number | null {
  if (o.talk.state !== "listening" || !o.own || !o.heard) return null;
  const start = o.listenAt + CAP_MS - CAP_CUE_MS;
  if (now >= o.listenAt + CAP_MS) return null;
  if (now < start) return start;
  return start + (Math.floor((now - start) / BAR_STEP_MS) + 1) * BAR_STEP_MS;
}

/** The hub's revision of what showed, for an answer (none from an older hub). */
const named = (o: OverlayState) => (o.hubRev !== null ? { rev: o.hubRev } : {});

const dismiss = (o: OverlayState, now: number): [OverlayState, OverlayEvent] => [
  set(o, IDLE, now),
  { kind: "talk", answer: "dismiss", ...named(o) },
];

export type Button = "top" | "middle" | "bottom";

/** How long a question is on screen before an input that begins takes it (`QuestionGuard::MS`). */
export const QUESTION_GUARD_MS = GOT_MS;

/** "Got it" shows: an answer was just given (no press acts meanwhile). */
export const gotShows = (o: OverlayState, now: number) =>
  o.talk.state === "thinking" && o.got !== null && now - o.got.at < GOT_MS;

/**
 * A short press while open, released at `now` (`began`: when it went down, null if not known;
 * a click began at `now`): what it does at once, and what goes to the hub. A question answers
 * only a press that began once it was on screen for a moment; while "got it" shows, no press
 * acts (`shrimp_core::overlay::Overlay::press_from`).
 */
export function press(
  o: OverlayState,
  b: Button,
  now: number,
  began: number | null = now,
): [OverlayState, OverlayEvent | null] {
  const { state, awaits, approval } = o.talk;
  // Covered, or begun before it was on screen: nothing reaches it (a press then was meant for
  // what covered it, or for the scene under a closed overlay).
  if (o.cover !== "seen" || (began !== null && began < (o.seenFrom ?? 0))) return [o, null];
  if (gotShows(o, now)) return [o, null];
  switch (state) {
    case "idle":
      return [o, null];
    case "listening":
      if (b === "top") return dismiss(o, now);
      // A listening this device only shows (another device's, #100, or the hub's after a
      // reconnect): middle asks to listen here, as the double press; never `listen-end`, which
      // would close it ("nothing heard": nothing was recorded here).
      if (b === "middle" && !o.own) return begin(o, now);
      // The second press of a double press (on a reply that awaits): the listen goes on.
      if (b === "middle" && now - o.listenAt < SECOND_PRESS_MS) return [o, null];
      if (b === "middle")
        return [
          { ...set(o, { t: "talk", state: "thinking" }, now), armed: true, mine: true, last: true },
          { kind: "listen-end" },
        ];
      return [o, null];
    case "thinking":
      return b === "top" ? dismiss(o, now) : [o, null];
    case "reply":
      // The device's own "I'm back": nothing to tell the hub.
      if (b === "top" && o.local) return [set(o, IDLE, now), null];
      if (b === "top") return dismiss(o, now);
      if (awaits) return b === "middle" ? begin(o, now) : [o, null];
      // The nod: left and right send it away, middle does nothing.
      if (b === "middle" && nod(o)) return [o, null];
      // Design round 8: the middle button holds a reply (again: it goes on)…
      if (b === "middle" && timed(o)) {
        const button = !o.clock.button;
        const c = { ...o, clock: { ...o.clock, button } };
        return [button ? holdOn(c, now) : holdOff(c, now), null];
      }
      // …and right turns to the next part while there is one.
      if (b === "bottom" && o.clock.part + 1 < parts(o)) return [nextPart(o, now), null];
      return dismiss(o, now);
    case "approval": {
      // The middle button opens the detail, turns its pages and goes back (only when there is
      // one); an approval in parts without one turns to its next part.
      if (b === "middle") {
        if (hasDetail(o)) {
          const last = detailPages(o) - 1;
          const page = o.detail === null ? 0 : o.detail < last ? o.detail + 1 : null;
          const seenPages = page === null ? o.seenPages : Math.max(o.seenPages, page + 1);
          return [{ ...o, detail: page, seenPages }, null];
        }
        return [paged(o) ? turn(o, now) : o, null];
      }
      // A question takes no answer from a press that began before it was on screen for a
      // moment (meant for the scene, or for the last question).
      if (began === null || began < o.askedAt + QUESTION_GUARD_MS) return [o, null];
      // Yes answers only once the last part of a question in parts has been on show.
      if (b === "bottom" && !seenAll(o, now)) return [o, null];
      const thinking = set(o, { t: "talk", state: "thinking" }, now);
      return [
        {
          ...thinking,
          // Got it: the chosen pill fills with a check over the dots for a moment.
          pills: o.pills,
          got: { yes: b === "bottom", at: now },
          mine: true,
          last: true,
        },
        {
          kind: "talk",
          answer: b === "bottom" ? "yes" : "no",
          ...(approval ? { approval } : {}),
          ...named(o),
        },
      ];
    }
    case "error":
      // Middle listens again, but while the link-lost bubble waits or where listening cannot
      // work; left and right close.
      if (b === "middle") return listensAgain(o) ? begin(o, now) : [o, null];
      return [set(o, IDLE, now), null];
  }
}

/** The middle button listens again on this error (`shrimp_core::overlay`). */
const listensAgain = (o: OverlayState) =>
  !o.waiting && ![STOP_REFUSED, STOP_UNAVAILABLE, LINK_DOWN].includes(o.talk.text ?? "");

/** The bubble while listening (its rectangle without the ring): a tap on it sends. */
export function listeningBubble(capBar = false): { x: number; y: number; w: number; h: number } {
  const w = Math.round(levelW()) + 2 * O.padX;
  const h = O.levelH + 2 * O.padY + (capBar ? O.barGap + O.barH : 0);
  return { x: Math.round(SCREEN / 2 - w / 2), y: SCREEN - O.bubbleBottom - h, w, h };
}

/**
 * A gesture while the overlay is open (`shrimp_core::overlay::Overlay::touch`): a pill answers
 * from its half of the top band, the bubble sends while listening, a flick down dismisses (not
 * an approval: a flick never answers), a tap anywhere sends away a reply that ends or closes an
 * error (a part with more to come: a tap turns to the next). A reply that awaits listens again
 * only from the button.
 */
export function touch(
  o: OverlayState,
  g: Gesture,
  now: number,
  began: number | null = now,
): [OverlayState, OverlayEvent | null] {
  if (o.cover !== "seen" || (began !== null && began < (o.seenFrom ?? 0))) return [o, null];
  const down = g.kind === "flick" && g.dir === "down";
  const tap = g.kind === "tap" ? g : null;
  const inside = (r: { x: number; y: number; w: number; h: number }) =>
    !!tap && tap.x >= r.x && tap.x < r.x + r.w && tap.y >= r.y && tap.y < r.y + r.h;
  let b: Button | null = null;
  switch (o.talk.state) {
    case "idle":
      break;
    case "approval": {
      const [no, yes] = pillAreas();
      // The middle pill and the bubble: more / back (the halves keep the rest); a tap on the
      // bubble of an approval in parts turns to the next part.
      const onBubble = inside(bubbleRect(o, now));
      const more =
        (hasDetail(o) &&
          (inside({ x: O.moreX - O.moreW / 2, y: 0, w: O.moreW, h: no.h }) || onBubble)) ||
        (paged(o) && onBubble);
      b = more ? "middle" : inside(no) ? "top" : inside(yes) ? "bottom" : null;
      break;
    }
    case "listening":
      b = inside(listeningBubble(cue(o, now) !== null)) ? "middle" : down ? "top" : null;
      break;
    case "thinking":
      b = down ? "top" : null;
      break;
    case "reply":
      b = o.talk.awaits
        ? down
          ? "top"
          : null
        : tap && o.clock.part + 1 < parts(o)
          ? "bottom"
          : down || tap
            ? "top"
            : null;
      break;
    case "error":
      b = down || tap ? "top" : null;
      break;
  }
  return b ? press(o, b, now, began) : [o, null];
}

/**
 * The device's timers: no speech closes listening (dismiss), an error bubble closes, a reply's
 * clock runs (its parts, its end: `shown` to a paced hub).
 */
export function poll(o: OverlayState, now: number): [OverlayState, OverlayEvent | null] {
  // This device's own listen ends by itself at the cap, as the middle press ends it (but nobody
  // pressed: it arms nothing).
  if (o.talk.state === "listening" && o.own && now - o.listenAt >= LISTEN_CAP_MS) {
    const [n, e] = press(o, "middle", now);
    return [{ ...n, armed: o.armed }, e];
  }
  if (o.talk.state === "listening" && o.mine && !o.speech && now - o.since >= SILENCE_MS)
    return dismiss(o, now);
  if (o.talk.state === "error" && o.waiting && now - o.since >= LINK_WAIT_MS) {
    const down = set(o, { t: "talk", state: "error", text: LINK_DOWN }, now);
    return [{ ...down, fit: o.downFit ?? null }, null];
  }
  if (o.talk.state === "error" && !o.waiting && !timed(o) && now - o.since >= partNow(o))
    return [set(o, IDLE, now), null];
  if (timed(o)) return tick(o, now);
  return [o, null];
}

/** When the picture or the state changes next. */
export function nextAt(o: OverlayState, now: number): number | null {
  if (linear(o, now) !== o.rise.to) return now + FRAME_MS;
  const t = now - o.since;
  switch (o.talk.state) {
    case "idle":
      return null;
    case "thinking": {
      const dots = o.since + (Math.floor(t / DOT_STEP_MS) + 1) * DOT_STEP_MS;
      const got = o.got && o.got.at + GOT_MS > now ? o.got.at + GOT_MS : null;
      return got !== null ? Math.min(got, dots) : dots;
    }
    case "listening": {
      const g = grow(o, now);
      const times = [
        o.mine && !o.speech ? o.since + SILENCE_MS : null,
        o.own ? o.listenAt + LISTEN_CAP_MS : null,
        micShows(o) && o.mine && !o.speech && now < o.since + PALE_MS ? o.since + PALE_MS : null,
        cueStepAfter(o, now),
        g !== null ? o.heardAt + (g + 1) * GROW_STEP_MS : null,
      ];
      const due = times.filter((x): x is number => x !== null);
      return due.length ? Math.min(...due) : null;
    }
    case "error":
      return o.waiting ? o.since + LINK_WAIT_MS : timed(o) ? tickAt(o, now) : o.since + partNow(o);
    default:
      if (paged(o)) {
        const [p, at] = page(o, now);
        const d = o.fit ? partMs(o.fit, p) : 0;
        const e = Math.max(0, now - at);
        return Math.min(at + (Math.floor(e / BAR_STEP_MS) + 1) * BAR_STEP_MS, at + d);
      }
      return timed(o) ? tickAt(o, now) : null;
  }
}

// ---------- what it draws ----------

/** A draw in design units, in paint order. */
export type OverlayDraw =
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; width: number }
  | {
      kind: "glyph";
      glyph: "assistant" | "talkTail" | "mic" | "markCheck" | "holdBack" | "badgeWarning";
      x: number;
      y: number;
      size: number;
      /** The microphone's colour when not black (pale). */
      color?: string;
    }
  | { kind: "rect"; x: number; y: number; w: number; h: number; r: number; fill: string }
  | {
      kind: "stroke";
      x: number;
      y: number;
      w: number;
      h: number;
      r: number;
      width: number;
      color?: string;
    }
  | {
      kind: "text";
      text: string;
      x: number;
      y: number;
      size: number;
      lineHeight: number;
      color: string;
    };

const levelW = () => O.level.length * O.levelStep - (O.levelStep - O.levelBar);

/** What the overlay draws at `now` over the dimmed scene (`shrimp_core::overlay::push`). */
export function overlayDraws(o: OverlayState, now: number): OverlayDraw[] {
  const out: OverlayDraw[] = [];
  if (!shows(o, now)) return out;
  const up = upAt(o, now);
  const k = O.shrimp / O.viewBox;
  const snap = (v: number) => Math.round(v * 2) / 2;
  const top = snap(SCREEN + O.shrimpBelow - O.shrimp + O.rise * (1 - up));
  if (top < SCREEN) {
    out.push({ kind: "glyph", glyph: "assistant", x: O.shrimpX, y: top, size: O.shrimp });
    const r = k * (o.talk.state === "listening" ? O.eyeListen : O.eyeTalk);
    const cx = O.shrimpX + O.eyeX * k;
    const cy = top + O.eyeY * k;
    if (o.talk.state === "error") {
      // Oops (E3): the eye is the kit's cross.
      const [a, lw] = [O.oopsArm * k, O.oopsW * k];
      out.push({ kind: "line", x1: cx - a, y1: cy - a, x2: cx + a, y2: cy + a, width: lw });
      out.push({ kind: "line", x1: cx + a, y1: cy - a, x2: cx - a, y2: cy + a, width: lw });
    } else out.push({ kind: "rect", x: cx - r, y: cy - r, w: 2 * r, h: 2 * r, r, fill: K });
  }
  if (!isOpen(o) || up < 1) return out;

  const t = now - o.since;
  const state = o.talk.state;
  const nodding = nod(o);
  const withBar = (timed(o) && !nodding) || paged(o);
  const capBar = cue(o, now);
  const [cw, ch] = content(o, now);
  const { x, y, w, h } = bubbleRect(o, now);
  const bottom = SCREEN - O.bubbleBottom;
  // An approval asks: the orange bubble (design round 8).
  const surface = state === "approval" ? ORANGE : W;
  const r = Math.min(O.radius, h / 2);
  const ring = O.ring;
  out.push({
    kind: "rect",
    x: x - ring,
    y: y - ring,
    w: w + 2 * ring,
    h: h + 2 * ring,
    r: r + ring,
    fill: K,
  });
  if ((state === "reply" && !nodding) || state === "approval" || state === "error")
    out.push({
      kind: "glyph",
      glyph: "talkTail",
      x: O.tailX,
      y: bottom + O.tailTop,
      size: O.tail,
      ...(surface !== W ? { color: surface } : {}),
    });
  out.push({ kind: "rect", x, y, w, h, r, fill: surface });
  const ix = x + O.padX;
  const iy = y + O.padY;
  if (state === "listening" && !o.heard) {
    // No speech yet in this listen: the microphone, in the middle of the level's bubble (the
    // icon rule: between the top edge and the bottom edge, no bar).
    // Pale for the last 2 s before it closes for want of speech (H2).
    out.push({
      kind: "glyph",
      glyph: "mic",
      x: ix + (levelW() - O.mic) / 2,
      y: iconY(y, y + h, O.mic),
      size: O.mic,
      ...(micPale(o, now) ? { color: PALE } : {}),
    });
  } else if (state === "listening") {
    // The waves grow out of the microphone (M2): the middle pair, then the rings out.
    const g = grow(o, now);
    const n = O.level.length;
    O.level.forEach((bar, i) => {
      const ring = i < n / 2 ? n / 2 - 1 - i : i - n / 2;
      if (g !== null && ring > g) return;
      const bh = g !== null ? O.grow[ring]! : o.speech ? bar : O.levelBar;
      out.push({
        kind: "rect",
        x: ix + i * O.levelStep,
        y: iy + (O.levelH - bh) / 2,
        w: O.levelBar,
        h: bh,
        r: O.levelBar / 2,
        fill: K,
      });
    });
    // The cap coming (C1): a bar fills under the waves.
    if (capBar !== null) segments(out, ix, iy + O.levelH + O.barGap, cw, 1, 0, capBar);
  } else if (state === "thinking") {
    const step = Math.floor(t / DOT_STEP_MS) % 4;
    const dx = ix + (cw - O.dotsW) / 2;
    for (let i = 0; i < 3; i++) {
      const on = i === step;
      const d = O.dot;
      const cx = dx + d + 1 + i * O.dotGap;
      const cy = iy + O.dotsH / 2 - (on ? O.dotLift : 0);
      out.push({
        kind: "rect",
        x: cx - d,
        y: cy - d,
        w: 2 * d,
        h: 2 * d,
        r: d,
        fill: on ? K : PALE,
      });
    }
    if (o.capped !== null)
      out.push({
        kind: "text",
        text: STOPPED,
        x: ix + (cw - o.capped) / 2,
        y: iy + O.dotsH + O.noteGap,
        size: O.textSizes[1]!,
        lineHeight: O.lineHeights[1]!,
        color: DIM_ON_WHITE,
      });
  } else if (state === "error" && o.fit) {
    // E2: the warning mark leads the words, centred between the top edge and the bar (the
    // bottom edge while it waits).
    const f = o.fit;
    const tx = ix + O.warn + O.warnGap;
    f.parts[0]!.forEach((text, i) =>
      out.push({
        kind: "text",
        text,
        x: tx,
        y: iy + i * f.lineHeight,
        size: f.size,
        lineHeight: f.lineHeight,
        color: K,
      }),
    );
    let below = iy + fitLines(f) * f.lineHeight;
    if (o.note) {
      below += O.askGap;
      const [size, lh] = [O.textSizes[1]!, O.lineHeights[1]!];
      out.push({
        kind: "text",
        text: o.note[0],
        x: ix,
        y: below,
        size,
        lineHeight: lh,
        color: DIM_ON_WHITE,
      });
      below += lh;
    }
    const barTop = withBar ? below + O.barGap : y + h;
    out.push({
      kind: "glyph",
      glyph: "badgeWarning",
      x: ix,
      y: iconY(y, barTop, O.warn),
      size: O.warn,
    });
    if (withBar) segments(out, ix, barTop, cw, 1, 0, bar(o, now) ?? 0);
  } else if (state === "approval" && o.detail !== null && o.ask) {
    // The detail: every labelled line whole at 15, wrapped, in pages of four rows; a bar counts
    // the pages (the middle button turns them, then goes back).
    const [size, lh] = [O.textSizes[1]!, O.lineHeights[1]!];
    (o.ask.pages[o.detail] ?? []).forEach((row, i) => {
      const ly = iy + i * (lh + O.detailRowGap);
      let vx = ix;
      if (row.label) {
        const [label, lw] = row.label;
        out.push({
          kind: "text",
          text: label,
          x: ix,
          y: ly,
          size,
          lineHeight: lh,
          color: ORANGE_HALF,
        });
        vx += lw + O.detailGap;
      }
      out.push({ kind: "text", text: row.text, x: vx, y: ly, size, lineHeight: lh, color: K });
    });
    const n = detailPages(o);
    if (n > 1) segments(out, ix, y + h - O.padY - O.barH, cw, n, o.detail, 1);
  } else if (state === "approval" && o.ask?.header) {
    // S2: who asks (server · tool) in the quiet colour at 15, then the question.
    const [size, lh] = [O.textSizes[1]!, O.lineHeights[1]!];
    const [hs] = o.ask.header;
    out.push({ kind: "text", text: hs, x: ix, y: iy, size, lineHeight: lh, color: ORANGE_HALF });
    const f = o.fit;
    f?.parts[0]?.forEach((text, i) =>
      out.push({
        kind: "text",
        text,
        x: ix,
        y: iy + lh + O.askGap + i * f.lineHeight,
        size: f.size,
        lineHeight: f.lineHeight,
        color: K,
      }),
    );
    // The bubble cut the question: its bar says there is more (the bubble's segment full, one
    // per page of the detail, full once on show); the middle pill is the way, Yes waits.
    if (f && isCut(o)) {
      const by = iy + lh + O.askGap + fitLines(f) * f.lineHeight + O.barGap;
      segments(out, ix, by, cw, 1 + detailPages(o), 1 + o.seenPages, 0);
    }
  } else if (nodding) {
    // The nod: a check in the dots' box, centred (the icon rule, no bar).
    const s = O.nodCheck;
    out.push({
      kind: "glyph",
      glyph: "markCheck",
      x: ix + (cw - s) / 2,
      y: iconY(y, y + h, s),
      size: s,
    });
  } else if (o.fit) {
    const f = o.fit;
    const p = Math.min(paged(o) ? page(o, now)[0] : o.clock.part, f.parts.length - 1);
    const lines = f.parts[p]!;
    // The text at the top when it has a bar (the bubble keeps its largest part's size, so the
    // bar stays where it is); without one a shorter text sits in the middle.
    const py = withBar ? iy : iy + (ch - lines.length * f.lineHeight) / 2;
    lines.forEach((text, i) =>
      out.push({
        kind: "text",
        text,
        x: ix,
        y: py + i * f.lineHeight,
        size: f.size,
        lineHeight: f.lineHeight,
        color: K,
      }),
    );
    if (withBar) {
      // One segment a part: the earlier ones full, the one on show filling, the later empty.
      const by = iy + fitLines(f) * f.lineHeight + O.barGap;
      const n = Math.max(1, f.parts.length);
      const bw = w - 2 * O.padX;
      const k = bar(o, now) ?? 0;
      if (o.talk.awaits) {
        // W2: the bar runs into the small microphone, the bar in the middle of the row.
        const s = O.micSmall;
        segments(out, ix, by + (s - O.barH) / 2, bw - s - O.micGap, n, p, k);
        out.push({ kind: "glyph", glyph: "mic", x: ix + bw - s, y: by, size: s });
      } else segments(out, ix, by, bw, n, p, k);
    }
  }
  const got = state === "thinking" && o.got && now - o.got.at < GOT_MS ? o.got.yes : null;
  if ((state === "approval" || got !== null) && o.pills) {
    o.pills.forEach(({ label, w: tw }, i) => {
      const pw = Math.max(O.pillW, Math.round(tw) + 2 * O.pillPad);
      const px = O.pillX[i]! - pw / 2;
      // Got it: the chosen pill white with a check, the other in the off colour. Yes is off
      // until the last part of a question in parts has been on show.
      const chosen = got === null ? null : got === (i === 1);
      const off = i === 1 && !seenAll(o, now);
      const [bg, fg, line] =
        chosen === true
          ? [W, K, W]
          : chosen === false || off
            ? [K, OFF, OFF]
            : i === 0
              ? [K, W, W]
              : [W, K, W];
      out.push({ kind: "rect", x: px, y: O.pillTop, w: pw, h: O.pillH, r: O.pillH / 2, fill: bg });
      out.push({
        kind: "stroke",
        x: px,
        y: O.pillTop,
        w: pw,
        h: O.pillH,
        r: O.pillH / 2,
        width: O.pillBorder,
        color: line,
      });
      if (chosen === true) {
        const s = O.pillMark;
        out.push({
          kind: "glyph",
          glyph: "markCheck",
          x: O.pillX[i]! - s / 2,
          y: O.pillTop + (O.pillH - s) / 2,
          size: s,
        });
        return;
      }
      out.push({
        kind: "text",
        text: label,
        x: O.pillX[i]! - tw / 2,
        y: O.pillTop + (O.pillH - O.lineHeights[0]!) / 2,
        size: O.textSizes[0]!,
        lineHeight: O.lineHeights[0]!,
        color: fg,
      });
    });
  }
  if (state === "approval" && hasDetail(o)) {
    // The middle pill: more (three dots) or, in the detail, back.
    const [mw, mh] = [O.moreW, O.pillH];
    const mx = O.moreX - mw / 2;
    out.push({ kind: "rect", x: mx, y: O.pillTop, w: mw, h: mh, r: mh / 2, fill: K });
    out.push({
      kind: "stroke",
      x: mx,
      y: O.pillTop,
      w: mw,
      h: mh,
      r: mh / 2,
      width: O.pillBorder,
      color: OFF,
    });
    const cy = O.pillTop + mh / 2;
    // Back on the detail's last page; more before it.
    if (o.detail !== null && o.detail + 1 >= detailPages(o)) {
      const s = O.pillMark;
      out.push({
        kind: "glyph",
        glyph: "holdBack",
        x: O.moreX - s / 2,
        y: cy - s / 2,
        size: s,
        color: DIM,
      });
    } else {
      const d = O.moreDot;
      for (const k of [-1, 0, 1]) {
        const cx = O.moreX + k * O.moreDotGap;
        out.push({ kind: "rect", x: cx - d, y: cy - d, w: 2 * d, h: 2 * d, r: d, fill: DIM });
      }
    }
  }
  return out;
}

/** The size of what the bubble holds at `now` (`shrimp_core::overlay::Overlay::bubble`). */
function content(o: OverlayState, now: number): [number, number] {
  const state = o.talk.state;
  // A reply that awaits ends its bar in the small microphone (W2): the row is its height.
  const row = o.talk.awaits ? O.micSmall : O.barH;
  if (state === "listening")
    return [levelW(), O.levelH + (cue(o, now) !== null ? O.barGap + O.barH : 0)];
  if (state === "thinking")
    return o.capped !== null
      ? [Math.max(O.dotsW, o.capped), O.dotsH + O.noteGap + O.lineHeights[1]!]
      : [O.dotsW, O.dotsH];
  if (nod(o)) return [O.nodW, O.nodH];
  if (state === "error" && o.fit) {
    const f = o.fit;
    const bar = timed(o) ? O.barGap + O.barH : 0;
    const note = o.note ? O.askGap + O.lineHeights[1]! : 0;
    return [
      Math.max(O.warn + O.warnGap + f.w, o.note?.[1] ?? 0, bar ? O.barMinW : 0),
      fitLines(f) * f.lineHeight + note + bar,
    ];
  }
  if (state === "approval" && o.detail !== null && o.ask) {
    // As many rows as the fullest page; a bar counts the pages.
    const n = Math.max(0, ...o.ask.pages.map((p) => p.length));
    const bar = o.ask.pages.length > 1 ? O.barGap + O.barH : 0;
    return [O.textWidth, n * O.lineHeights[1]! + Math.max(0, n - 1) * O.detailRowGap + bar];
  }
  if (state === "approval" && o.ask?.header) {
    const f = o.fit;
    const bar = isCut(o) ? O.barGap + O.barH : 0;
    return [
      Math.max(f?.w ?? 0, o.ask.header[1], isCut(o) ? O.barMinW : 0),
      O.lineHeights[1]! + O.askGap + (f ? fitLines(f) * f.lineHeight : 0) + bar,
    ];
  }
  if (!o.fit) return [O.dotsW, O.dotsH];
  if (timed(o) || paged(o))
    return [Math.max(o.fit.w, O.barMinW), fitLines(o.fit) * o.fit.lineHeight + O.barGap + row];
  return [o.fit.w, fitLines(o.fit) * o.fit.lineHeight];
}

/** The bubble's rectangle (without its ring) at `now`. */
export function bubbleRect(o: OverlayState, now: number) {
  const [cw, ch] = content(o, now);
  const w = Math.round(cw) + 2 * O.padX;
  const h = ch + 2 * O.padY;
  return { x: Math.round(SCREEN / 2 - w / 2), y: SCREEN - O.bubbleBottom - h, w, h };
}

/** The approval has a detail view. */
export const hasDetail = (o: OverlayState) => detailPages(o) > 0;
/** How many pages the approval's detail has. */
export const detailPages = (o: OverlayState) => o.ask?.pages.length ?? 0;

// ---------- approvals (design round 8, S2) ----------

/** An approval laid out: who asks, and the detail view's pages (`shrimp_core::overlay::Ask`). */
export interface Ask {
  /** "Gmail · send mail" at 15, each part cut to fit, and its width (I1's count would lead it). */
  header: [string, number] | null;
  /**
   * The detail in pages of up to `detailLines` rows: every labelled line whole, its value wrapped
   * (the review of round 8), and, when the bubble had to cut the question, the whole question.
   */
  pages: AskRow[][];
  /** The bubble cut the question: its whole is the detail's last page; Yes waits for it. */
  cut: boolean;
}

/** A row of the detail: a line's label (on its first row) and a line of its value. */
export interface AskRow {
  label: [string, number] | null;
  text: string;
  w: number;
}

function askOf(t: Talk, head: [string, number] | null, question: string | null, m: Measure): Ask {
  const width = measured(m, O.textSizes[1]!);
  const w = O.textWidth;
  const rows: AskRow[] = [];
  for (const d of t.detail ?? []) {
    let label: [string, number] | null = cutTo(d.label, w / 2, width);
    const room = w - label[1] - O.detailGap;
    const lines = wrap(d.value, width, (i) => (i === 0 ? room : w));
    if (lines.length === 0) rows.push({ label, text: "", w: 0 });
    for (const line of lines) {
      rows.push({ label, text: line, w: width(line) });
      label = null;
    }
  }
  for (const line of question ? wrap(question, width, () => w) : [])
    rows.push({ label: null, text: line, w: width(line) });
  const pages: AskRow[][] = [];
  const per = Math.max(1, O.detailLines);
  for (let i = 0; i < rows.length; i += per) pages.push(rows.slice(i, i + per));
  return { header: head, pages, cut: question !== null };
}

/**
 * The header "server · tool" within the text width at 15 (`shrimp_core::overlay::header`): what
 * fits whole; else the shorter part whole (at most half) and the longer cut; else each to half.
 */
export function header(
  server: string | undefined,
  tool: string | undefined,
  m: Measure,
): [string, number] | null {
  const width = measured(m, O.textSizes[1]!);
  const w = O.textWidth;
  const a = server?.trim() || undefined;
  const b = tool?.trim() || undefined;
  if (!a && !b) return null;
  if (!b) return cutTo(a!, w, width);
  if (!a) return cutMid(b, w, width);
  const SEP = " · ";
  const room = w - width(SEP);
  const [aw, bw] = [width(a), width(b)];
  const [ra, rb] =
    aw + bw <= room
      ? [aw, bw]
      : aw <= room / 2
        ? [aw, room - aw]
        : bw <= room / 2
          ? [room - bw, bw]
          : [room / 2, room / 2];
  // The tool keeps both its ends (the review of round 8: like a command).
  const s = `${cutTo(a, ra, width)[0]}${SEP}${cutMid(b, rb, width)[0]}`;
  return [s, width(s)];
}

/** `text` within `w`: whole, else its start and its end around `CUT` (`cut_mid`). */
function cutMid(text: string, w: number, width: (s: string) => number): [string, number] {
  const tw = width(text);
  if (tw <= w + 0.01) return [text, tw];
  const chars = [...text];
  for (let k = chars.length - 1; k >= 0; k--) {
    const head = Math.floor((k * 45) / 100);
    const tail = k - head;
    const cand = `${chars.slice(0, head).join("").trimEnd()}${CUT}${chars
      .slice(chars.length - tail)
      .join("")
      .trimStart()}`;
    const cw = width(cand);
    if (cw <= w) return [cand, cw];
  }
  return [CUT, width(CUT)];
}

/** `text`'s end within `w` after `CUT`, from a word's start when it holds one (`cut_from`). */
function cutFrom(text: string, w: number, width: (s: string) => number): [string, number] {
  const chars = [...text];
  let from = chars.length;
  for (let i = chars.length - 1; i >= 0; i--) {
    if (width(`${CUT}${chars.slice(i).join("").trimStart()}`) > w) break;
    from = i;
  }
  let end = chars.slice(from).join("").trimStart();
  const mid = from > 0 && !/\s/.test(chars[from - 1]!);
  const sp = end.indexOf(" ");
  if (mid && sp >= 0) end = end.slice(sp).trimStart();
  const t = `${CUT}${end}`;
  return [t, width(t)];
}

/**
 * A text at 17 on at most `lines` lines: when it does not fit, its first lines and its END on the
 * last, after `CUT` (`shrimp_core::overlay::fit_ends`); true when it was cut.
 */
export function fitEnds(text: string, m: Measure, lines: number): [Fit, boolean] {
  const width = measured(m, O.textSizes[0]!);
  let l = wrap(text, width, () => O.textWidth);
  const cut = l.length > lines;
  if (cut) l = [...l.slice(0, Math.max(0, lines - 1)), cutFrom(text, O.textWidth, width)[0]];
  const widths = l.map(width);
  return [
    {
      size: O.textSizes[0]!,
      lineHeight: O.lineHeights[0]!,
      parts: [l],
      widths: [widths],
      w: Math.max(0, ...widths),
    },
    cut,
  ];
}

/** `text` within `w`: whole when it fits, else its longest start that fits with `CUT`. */
function cutTo(text: string, w: number, width: (s: string) => number): [string, number] {
  const tw = width(text);
  if (tw <= w + 0.01) return [text, tw];
  const chars = [...text];
  let best = CUT;
  for (let i = 1; i < chars.length; i++) {
    const cand = `${chars.slice(0, i).join("").trimEnd()}${CUT}`;
    if (width(cand) > w) break;
    best = cand;
  }
  return [best, width(best)];
}

/** A bar of `n` segments: those before `part` full, `part` filled to `k`, the later empty. */
function segments(
  out: OverlayDraw[],
  x: number,
  y: number,
  w: number,
  n: number,
  part: number,
  k: number,
) {
  const sw = (w - O.partGap * (n - 1)) / n;
  const snap = (v: number) => Math.round(v * 2) / 2;
  const r = O.barH / 2;
  for (let i = 0; i < n; i++) {
    const sx = snap(x + i * (sw + O.partGap));
    const ww = snap(x + i * (sw + O.partGap) + sw) - sx;
    out.push({ kind: "rect", x: sx, y, w: ww, h: O.barH, r, fill: TRACK });
    const fw = snap(ww * (i < part ? 1 : i === part ? k : 0));
    if (fw >= 1) out.push({ kind: "rect", x: sx, y, w: fw, h: O.barH, r, fill: K });
  }
}

/** The colours the overlay draws with (the dim is the scene's, `dim` of each colour). */
export const OVERLAY_COLORS = { W, K, PALE, TRACK, ORANGE, dim: O.dim };
