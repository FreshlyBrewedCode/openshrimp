import { encode } from "uqr";
import type { Talk } from "@openshrimp/protocol";
import { metric } from "../render/tokens.ts";
import type { Measure } from "../render/measure.ts";
import { O as OV, createOverlay, fromHub, showMs, type OverlayState } from "./overlay.ts";

/**
 * The device's own moments (design round 7, #147), as the board draws them
 * (`shrimp_core::splash`, the same numbers): the title card in its states, the pairing screens
 * (P2: the QR code of the pairing address over the six digits; larger; checking; a wrong code;
 * paused; the celebration and the hand-over to the overlay's shrimp; "Can't verify the hub")
 * and the empty state (a small shrimp in the orange at half strength, stepping round a square).
 * Pure: `Splash.tsx` draws it.
 */

export const MIN_MS = metric("Splash", "minMs");
export const STRIP_MS = metric("Splash", "stripMs");
export const ASLEEP_MS = metric("Splash", "asleepMs");
export const WRONG_MS = metric("Splash", "wrongMs");
export const CELEBRATE_MS = metric("Splash", "celebrateMs");
export const LINE_WIDTH = metric("Splash", "lineWidth");
export const MARK = metric("Splash", "mark");
export const MARK_TOP = metric("Splash", "markTop");
export const RISE_MS = OV.riseMs;
export const HERE = "Here I am.";
/** "Here I am." stays its time on screen (design round 8: 1 s and 70 ms a character, at least 2 s). */
export const HERE_MS = showMs(HERE);

/** The title card's states (`R7Splash`). */
export type Card =
  | { kind: "boot" }
  | { kind: "wifi" }
  | { kind: "connecting"; hub: string | null }
  /** With the firmware's name on a boot that follows an update ("Connected · 0.3.0", #266). */
  | { kind: "connected"; version?: string | null }
  | { kind: "not-set-up" }
  | { kind: "ready-to-pair" }
  | { kind: "asleep"; since: string | null }
  | { kind: "too-old" }
  | { kind: "low-battery" };

/** Full orange with a black shrimp: the person's turn. */
export const yours = (c: Card) => c.kind === "not-set-up" || c.kind === "ready-to-pair";

/** The lit dots (0: none drawn). */
export function dotsOf(c: Card): number {
  return c.kind === "wifi" ? 1 : c.kind === "connecting" ? 2 : c.kind === "connected" ? 3 : 0;
}

/** The card's two lines (empty: none); `width` measures a line at 16 / 500. */
export function linesOf(c: Card, width: (s: string) => number): [string, string] {
  switch (c.kind) {
    case "boot":
      return ["", ""];
    case "wifi":
      return ["Joining Wi-Fi", ""];
    case "connecting": {
      const named = c.hub ? `Connecting to ${c.hub}` : null;
      return [named && width(named) <= LINE_WIDTH ? named : "Connecting to the hub", ""];
    }
    case "connected": {
      const named = c.version ? `Connected · ${c.version}` : null;
      return [named && width(named) <= LINE_WIDTH ? named : "Connected", ""];
    }
    case "not-set-up":
      return ["Set me up over USB", "openshrimp device setup"];
    case "ready-to-pair":
      return ["Ready to pair", "openshrimp device pair"];
    case "asleep":
      return [c.since ? `No hub since ${c.since}` : "No hub", ""];
    case "too-old":
      return ["Hub too old", "Update your hub"];
    case "low-battery":
      return ["Plug me in", "Too low to start"];
  }
}

/** The pairing screens (`R7Pair`). */
export type PairScreen =
  | { kind: "code"; code: string; right: string; address: string }
  | { kind: "large"; address: string }
  | { kind: "checking"; hub: string }
  | { kind: "wrong"; n: number }
  | { kind: "paused" }
  | { kind: "paired"; hub: string }
  | { kind: "cant-verify"; hub: string };

/** `481516` → `481 516`. */
export const spaced = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`;

/** The code's byline: the hub's name, or the try under way after a wrong code ("2 of 3"). */
export const codeRight = (hub: string, failures: number): string =>
  failures === 0 ? hub : `${failures + 1} of 3`;

/** The QR code's place (units): left, top, a module; and alone, larger. The white pane's height. */
export const QR_AT = { x: 58.5, y: 12.5, module: 3 } as const;
export const QR_LARGE_AT = { x: 38, y: 38, module: 4 } as const;
export const QR_PANE_H = 148;
export const QR_VERSION = 6;

/** The pairing address as a QR code: version 6 at level M, as the board draws it. */
export function qrModules(address: string): boolean[][] {
  return encode(address, {
    ecc: "M",
    minVersion: QR_VERSION,
    maxVersion: QR_VERSION,
    boostEcc: false,
    border: 0,
  }).data;
}

/** The celebration's confetti: x, y, size, colour token, turn in degrees (`R7Build`). */
export const CONFETTI: readonly [number, number, number, "warmWhite" | "orange" | "dim", number][] =
  [
    [44, 38, 10, "warmWhite", 20],
    [182, 32, 12, "orange", -15],
    [200, 96, 8, "warmWhite", 40],
    [28, 112, 9, "orange", 30],
    [114, 20, 7, "dim", 10],
    [204, 158, 7, "orange", 25],
    [38, 172, 6, "dim", -20],
  ];

// ---------- the hand-over ----------

/** After "Paired" (at `at`): when the shrimp rises, sinks and is gone. */
export const handover = (at: number) => {
  const rises = at + CELEBRATE_MS;
  const sinks = rises + RISE_MS + HERE_MS;
  return { rises, sinks, ends: sinks + RISE_MS };
};

/** What the overlay shows at `now` during the hand-over that began at `at`. */
export function handoverTalk(at: number, now: number): Talk {
  const h = handover(at);
  return now >= h.rises && now < h.sinks
    ? { t: "talk", state: "reply", text: HERE }
    : { t: "talk", state: "idle" };
}

// ---------- the empty state ----------

export const EMPTY_SIZE = metric("Empty", "size");
const FROM = metric("Empty", "from");
const TO = metric("Empty", "to");
const STEP = metric("Empty", "step");
export const EMPTY_STEP_MS = metric("Empty", "stepMs");
export const EMPTY_STEPS = (4 * (TO - FROM)) / STEP;

/** The step at `ms` on the device's clock: nothing stored. */
export const emptyStep = (ms: number) => Math.floor(Math.max(0, ms) / EMPTY_STEP_MS) % EMPTY_STEPS;

/** The shrimp's centre at a step: clockwise round the square from its top left corner. */
export function emptyCentre(step: number): [number, number] {
  const side = TO - FROM;
  const d = (step % EMPTY_STEPS) * STEP;
  if (d < side) return [FROM + d, FROM];
  if (d < 2 * side) return [TO, FROM + d - side];
  if (d < 3 * side) return [TO - (d - 2 * side), TO];
  return [FROM, TO - (d - 3 * side)];
}

// ---------- what the simulator shows ----------

/** The simulator's connection, as the splash needs it (`device/state.ts`). */
export interface SplashInput {
  link: "connecting" | "connected" | "reconnecting" | "unreachable" | "refused";
  /** The pairing screen the client shows (null: none). */
  pairing:
    | { step: "looking" }
    | { step: "code"; code: string; hub: string; address: string; failures: number }
    | { step: "checking"; hub: string }
    | { step: "paired"; hub: string; name: string }
    | { step: "failed"; failures: number; until: number }
    | { step: "stopped" }
    | { step: "cant-verify"; hub: string }
    | null;
  /** A scene was there before (the last one stays while the hub is away). */
  hadScene: boolean;
  /** The view before was a title card ("Connected" is held then). */
  fromCard: boolean;
  /** The view before was "Connected" (it has shown). */
  connectedShown?: boolean;
  /** The pinned hub's name, when paired. */
  hub: string | null;
  /** Since when the hub has been away (device ms; null: it is there). */
  downSince: number | null;
  /** When the current run of title cards went up (device ms). */
  splashSince: number;
  /** The code alone, larger. */
  large: boolean;
  now: number;
  /** "HH:MM" of `downSince`, when known. */
  since: string | null;
}

export type SplashView =
  | { kind: "card"; card: Card }
  | { kind: "pair"; screen: PairScreen }
  /** The hub's scene, with the "Reconnecting" strip over it while the hub is away. */
  | { kind: "scene"; strip: boolean };

/** What shows: the same rules as the board's main loop (`want`, `screens::moment`). */
export function splashView(s: SplashInput): SplashView {
  const p = s.pairing;
  if (p && s.link !== "connected") {
    switch (p.step) {
      case "looking":
        return { kind: "card", card: { kind: "ready-to-pair" } };
      case "code":
        return {
          kind: "pair",
          screen: s.large
            ? { kind: "large", address: p.address }
            : {
                kind: "code",
                code: p.code,
                right: codeRight(p.hub, p.failures),
                address: p.address,
              },
        };
      case "checking":
        return { kind: "pair", screen: { kind: "checking", hub: p.hub } };
      case "paired":
        return { kind: "pair", screen: { kind: "paired", hub: p.hub } };
      case "failed":
        return { kind: "pair", screen: { kind: "wrong", n: p.failures } };
      case "stopped":
        return { kind: "pair", screen: { kind: "paused" } };
      case "cant-verify":
        return { kind: "pair", screen: { kind: "cant-verify", hub: p.hub } };
    }
  }
  // "Connected" fills the splash up to MIN_MS and shows at least once (the first pane grows
  // over it), as on the board.
  if (s.link === "connected")
    return s.fromCard && (s.now - s.splashSince < MIN_MS || !s.connectedShown)
      ? { kind: "card", card: { kind: "connected" } }
      : { kind: "scene", strip: false };
  const down = s.downSince === null ? 0 : s.now - s.downSince;
  if (s.hadScene && down < ASLEEP_MS) return { kind: "scene", strip: down >= STRIP_MS };
  if (down >= ASLEEP_MS) return { kind: "card", card: { kind: "asleep", since: s.since } };
  return { kind: "card", card: { kind: "connecting", hub: s.hub } };
}

// ---------- the simulator's memory of its moments ----------

/** What the hub simulator remembers between frames to show its moments as the board does. */
export interface SplashMemory {
  /** Device ms: now (the last step), the page started, the hub went away (null: it is there), the run of title cards went up. */
  now: number;
  start: number;
  downSince: number | null;
  splashSince: number;
  /** The view now, the card before (the first pane grows over it), whether a scene was shown. */
  view: SplashView;
  lastCard: Card | null;
  hadScene: boolean;
  /** The hand-over after a pairing: when "Paired" came (device ms) and the hub's name. */
  handoverAt: number | null;
  pairedWith: string;
  /** The hand-over's own overlay: "Here I am." (`overlay.ts`). */
  hello: OverlayState;
}

export const splashStart = (now: number): SplashMemory => ({
  now,
  start: now,
  downSince: now,
  splashSince: now,
  view: { kind: "card", card: { kind: "boot" } },
  lastCard: null,
  hadScene: false,
  handoverAt: null,
  pairedWith: "",
  hello: createOverlay(),
});

/** One step (the page's timer): the device clock `now`, the overlay's clock `wall`. */
export function stepSplash(
  m: SplashMemory,
  s: {
    link: SplashInput["link"];
    pairing: SplashInput["pairing"];
    hub: string | null;
    clockOffset: number;
    large: boolean;
    /** A move of the panes is under way (the card stays under it until it ends). */
    moving: boolean;
    now: number;
    wall: number;
    measure: Measure;
  },
): SplashMemory {
  const n: SplashMemory = { ...m, now: s.now };
  if (s.link === "connected") n.downSince = null;
  else n.downSince ??= s.now;
  if (s.pairing?.step === "paired" && n.handoverAt === null) {
    n.handoverAt = s.now;
    n.pairedWith = s.pairing.hub;
  }
  if (n.handoverAt !== null) {
    if (s.now >= handover(n.handoverAt).ends) n.handoverAt = null;
    else {
      const t = handoverTalk(n.handoverAt, s.now);
      if (t.state !== n.hello.talk.state) n.hello = fromHub(n.hello, t, s.wall, s.measure);
    }
  }
  const since = (() => {
    if (n.downSince === null) return null;
    const d = new Date(n.downSince + s.clockOffset);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  })();
  const view = splashView({
    link: s.link,
    pairing: s.pairing,
    hadScene: n.hadScene,
    fromCard: m.view.kind === "card",
    connectedShown: m.view.kind === "card" && m.view.card.kind === "connected",
    hub: s.hub,
    downSince: n.downSince,
    splashSince: n.splashSince,
    large: s.large,
    now: s.now,
    since,
  });
  const carded = (v: SplashView) =>
    v.kind === "card" && ["boot", "wifi", "connecting", "connected"].includes(v.card.kind);
  if (carded(view) && !carded(m.view)) n.splashSince = s.now;
  if (view.kind === "card") n.lastCard = view.card;
  if (view.kind === "scene") {
    n.hadScene = true;
    if (!s.moving && m.view.kind === "scene") n.lastCard = null;
  }
  n.view = view;
  return n;
}

/** The hand-over is under way at `now`. */
export const handing = (m: SplashMemory, now: number) =>
  m.handoverAt !== null && now < handover(m.handoverAt).ends;

// ---------- an update's cards (design round 10, `R10Build` part 1) ----------

/** The pills of "Update?" (`device/update.ts`). */
export type Choice = "later" | "update";

/** What "Update?" says and how its pills stand (`shrimp_core::splash::Ask`). */
export interface UpdateAskCard {
  version: string;
  /** What the Yes covers: "this shrimp", "starts once plugged in". */
  covers: string;
  /** A hold under way: the pill it picks and how far it has filled (0…100). */
  fill: [Choice, number] | null;
  /** Answered: the chosen pill wears its check. */
  chosen: Choice | null;
}

/** The progress card's second line (`shrimp_core::splash::Under`). */
export type Under =
  | { kind: "plugged" }
  | { kind: "battery" }
  | { kind: "paused" }
  | { kind: "waiting"; hub: string };

export interface Progress {
  percent: number;
  from: string;
  to: string;
  under: Under;
}

/** An update's own cards (`shrimp_core::splash::Card`'s update variants). */
export type UpdateCard =
  | { kind: "question"; ask: UpdateAskCard }
  | { kind: "plug-in"; to: string; percent: number | null }
  | { kind: "updating"; progress: Progress }
  | { kind: "checking"; progress: Progress }
  | { kind: "restarting"; from: string; to: string }
  /** "Went back" or "Stopped" (`shrimp_core::splash::Card::Told`, `device/after.ts`). */
  | { kind: "told"; told: Told }
  /** "Older hub" (`shrimp_core::splash::Card::Older`, `device/lifeline.ts`). */
  | { kind: "older"; older: HubOlder };

/** What the "Older hub" card says (`shrimp_core::splash::HubOlder`). */
export interface HubOlder {
  /** "Older hub" or "Older shrimp". */
  word: string;
  /** "Update your hub", or the hub's words when it turned the Yes down. */
  line: string;
  /** "hub 0.2.0 · shrimp 0.3.0", or "no way back to 0.2.0" (dim). */
  versions: string;
  /** The outlined pill "Go back" under the right button. */
  pill: boolean;
}

/** The pill's word on the "Older hub" card (`splash::GO_BACK`). */
export const GO_BACK = "Go back";

/** What "Went back" and "Stopped" say (`shrimp_core::update::after::Told`). */
export interface Told {
  word: "Went back" | "Stopped";
  /** The reason, one line; `short` without the version where it does not fit. */
  line: string;
  short: string;
  /** The firmware that runs: "Still on <still>". */
  still: string;
}

/** "Buttons pause for now" stays this long after a press or a tap on the progress card. */
export const PAUSED_MS = 2_000;
export const PILL_TOP = 6;
export const PILL_H = 28;
export const PILL_BORDER = 2;
const PILL_MIN = 56;
const PILL_MAX = 86;
const PILL_GROWS = 21;
export const CHECK = 17;
export const CHECK_GAP = 4;
export const ARROW = { w: 18, h: 11, stroke: 2.4, gap: 7 } as const;
export const LATER = "Later";
export const UPDATE = "Update";

/** How many of the shrimp's eight parts are lit at `percent`: one per 12.5 %. */
export const litParts = (percent: number): number =>
  Math.floor((Math.min(100, Math.max(0, percent)) * 8) / 100);

/** The pill's box under button `i` (0: left, 1: right) for its word `word` wide: [x, width]. */
export function pillBox(i: 0 | 1, word: number, grown: boolean): [number, number] {
  const base = Math.min(PILL_MAX, Math.max(PILL_MIN, word + 24));
  const w = base + (grown ? PILL_GROWS : 0);
  const centre = i === 0 ? 60 : 180;
  // The outer edge stays where the pill's own box has it; it grows towards the middle.
  return [i === 0 ? centre - base / 2 : centre + base / 2 - w, w];
}

const fit = (s: string, instead: string, w: number) => (s && w <= LINE_WIDTH ? s : instead);

/** "OpenShrimp <version>" where it fits the line, else the version alone (17 / 600). */
export const questionLine = (version: string, width: (s: string) => number): string =>
  fit(`OpenShrimp ${version}`, version, width(`OpenShrimp ${version}`));

/** The progress card's second line and whether it is white (else dim); `width` at 14 / 500. */
export function underLine(u: Under, width: (s: string) => number): [string, boolean] {
  switch (u.kind) {
    case "plugged":
      return ["Keep me plugged in", false];
    case "battery":
      return ["Leave me on", false];
    case "paused":
      return ["Buttons pause for now", true];
    case "waiting": {
      const s = `Waiting for ${u.hub}`;
      return [fit(s, "Waiting for the hub", width(s)), true];
    }
  }
}

/** The card's name in the core's vectors (`CardName`, snake case). */
export const updateCardName = (c: UpdateCard) =>
  c.kind === "plug-in" ? ("plug_in" as const) : c.kind;
