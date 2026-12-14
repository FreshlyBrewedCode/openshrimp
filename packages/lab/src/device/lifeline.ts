import {
  BOARD_C6,
  PROTOCOL_VERSION,
  type Define,
  type Lifeline,
  type LifelineImage,
  type Scene,
  type UpdateRequest,
} from "@openshrimp/protocol";
import { QUESTION_GUARD_MS, QUESTION_YES_BY_TAP } from "./trust.ts";

/**
 * Versions and the lifeline, the simulator's side (ADR 0015, section 5; epic #174's task 5): the
 * same rules as the device core (`crates/shrimp-core/src/update/lifeline.rs`) and the same two
 * screens (`shrimp_core::control::older_widget` and `go_back_widget`; a test compares them).
 *
 * - `hello` says the hub's version when it is the simulator's N−1, else its own N
 *   ([`helloVersion`], the core's `hello_version`).
 * - A hub that does not serve that version fully answers with a non-fatal `version` error and a
 *   `lifeline` message: the simulator shows "Your hub is older (x) than this shrimp" (or "This
 *   shrimp is older …"), full screen. Dismissed (a short middle press, a tap, leaving it), it
 *   asks "Downgrade to <version>?" when the hub has an image for its board at or
 *   above its floor that is not the one running.
 * - That question matters as the trust question does (`Page::matters`): nothing that began
 *   before it appeared (plus {@link QUESTION_GUARD_MS}) answers it, a short press does nothing,
 *   a tap may say No but never Yes ({@link QUESTION_YES_BY_TAP}); only the right button's whole
 *   hold says Yes and sends `update-request`.
 * - The simulator stands in for a board ({@link SIM_BOARD}); it runs no image (no release, floor
 *   0). The tests check these rules against the core's vectors (`lifeline-vectors.json`) and
 *   play the core's recorded exchange (`lifeline-exchange.json`) through them.
 * - When the hub turns the Yes down (a non-fatal `error` `update`), the statement shows again
 *   with the hub's words ({@link refusedOlder}): a Yes never does nothing in silence.
 */

/** The board the simulator stands in for when it picks the hub's image to go back to. */
export const SIM_BOARD = BOARD_C6;

/** The question's id (`shrimp_core::control::GO_BACK`; the "Older hub" card before it is a card). */
export const GO_BACK_ID = "~go-back";

/** "Downgrade to <version>?" goes back to the card after this long without a press
 * (`control::GO_BACK_MS`). */
export const GO_BACK_MS = 20_000;

/** The version the simulator says in `hello` to a hub whose `hub` message said `hub`. */
export function helloVersion(hub: number, own: number = PROTOCOL_VERSION): number {
  return hub + 1 === own ? hub : own;
}

/** What the screen says (the core's `Older`). */
export interface OlderView {
  behind: "hub" | "shrimp";
  hub: string;
  /** This shrimp's release; null for one with none (the simulator, a cable image). */
  shrimp: string | null;
  /** The hub's image to go back to, if any. */
  back: LifelineImage | null;
  /** The hub's image for this board that the floor forbids (its version), when there is no way
   * back: "no way back to 0.2.0" (`Older::below`). */
  below: string | null;
  /** The hub's words when it turned the Yes down (`Older::said`, {@link refusedOlder}). */
  said: string | null;
}

/** On screen: the "Older hub" card, or (opened from its pill) the question; `shown`: when the
 * page appeared (on the input's clock: the question's guard counts from there), `since`: the
 * last press (its 20 s count from there, as the core's `Control::since`). */
export interface OlderShown {
  view: OlderView;
  page: "older" | "go-back";
  shown: number;
  /** The last press on it (the question lapses {@link GO_BACK_MS} after; `Control::since`). */
  since: number;
}

/** At most this many characters of a version on the screen (`lifeline::VERSION_CHARS`). */
export const VERSION_CHARS = 10;

/** A version for the screen (`lifeline::plain_version`): no build part, plain characters. */
export function plainVersion(v: string): string {
  const s = [...(v.split("+")[0] ?? "")]
    .filter((c) => /[A-Za-z0-9.-]/.test(c))
    .slice(0, VERSION_CHARS)
    .join("");
  return s || "?";
}

/** At most this many characters of the hub's words on the screen (`lifeline::WORDS_CHARS`). */
export const WORDS_CHARS = 24;

/** The hub's words for the screen (`lifeline::plain_words`): plain characters, short. */
export function plainWords(w: string): string {
  const s = [...w]
    .filter((c) => /[A-Za-z0-9 .,:'-]/.test(c))
    .slice(0, WORDS_CHARS)
    .join("")
    .trim();
  return s || "?";
}

/** The screen again after the hub turned the Yes down (`Older::refused`): its words, and no
 * way back (a new `lifeline` brings it again). */
export function refusedOlder(o: OlderView, words: string): OlderView {
  return { ...o, back: null, below: null, said: plainWords(words) };
}

/** What runs and what may run (`lifeline::older`'s arguments). */
export interface Running {
  board: string;
  /** SHA-256 (hex) of the running image; null for none (the simulator). */
  image: string | null;
  release: string | null;
  floor: number;
}

/** The screen for a `lifeline` (`lifeline::older`): the way back is the first image for this
 * board, at or above the floor, that is not the one running. */
export function olderOf(l: Lifeline, spoken: number, r: Running): OlderView {
  const behind = l.v < spoken ? "hub" : "shrimp";
  const back =
    behind === "hub"
      ? (l.firmware.find((i) => i.board === r.board && i.order >= r.floor && i.image !== r.image) ??
        null)
      : null;
  const below =
    behind === "hub" && !back
      ? l.firmware.find((i) => i.board === r.board && i.order < r.floor && i.image !== r.image)
      : undefined;
  return {
    behind,
    hub: plainVersion(l.hub),
    shrimp: r.release ? plainVersion(r.release) : null,
    back,
    below: below ? plainVersion(below.version) : null,
    said: null,
  };
}

/** The headline (`Older::headline`). */
export function olderHeadline(o: OlderView): string {
  const shrimp = o.shrimp ? ` (${o.shrimp})` : "";
  return o.behind === "hub"
    ? `Your hub is older (${o.hub}) than this shrimp${shrimp}`
    : `This shrimp${shrimp} is older than your hub (${o.hub})`;
}

/** The line under it (`Older::detail`). */
export function olderDetail(o: OlderView): string {
  if (o.said !== null) return o.said;
  return o.behind === "hub" ? "Update your hub" : "Your hub updates it";
}

/** The card's word (`Older::word`). */
export function olderWord(o: OlderView): string {
  return o.behind === "hub" ? "Older hub" : "Older shrimp";
}

/** The card's dim line (`Older::versions`). */
export function olderVersions(o: OlderView): string {
  if (o.below !== null) return `no way back to ${o.below}`;
  return o.shrimp ? `hub ${o.hub} · shrimp ${o.shrimp}` : `hub ${o.hub}`;
}

/** The question after it (`Older::question`); null without a way back. */
export function olderQuestion(o: OlderView): string | null {
  return o.back ? `Downgrade to ${plainVersion(o.back.version)}?` : null;
}

/** An input on the screen: a short `press` (`yes`: the right button, else the middle), a whole
 * `hold` (left: Cancel, right: the pill or Yes), a `tap` (`yes`: on the card's pill or on Go
 * back, else on Cancel), or `leave` (the middle hold, a flick up); `began` when it began, on the
 * clock of {@link OlderShown.shown}. */
export interface OlderInput {
  by: "press" | "hold" | "tap" | "leave";
  yes: boolean;
  began: number;
}

/** An input on the screen at `now` (the core's `Control::press`, `answer_from`, `tap`, `leave`
 * on these pages): the next screen, the request to send, and whether it did anything. */
export function answerOlder(
  s: OlderShown | null,
  input: OlderInput,
  now: number,
): { next: OlderShown | null; request: UpdateRequest | null; took: boolean } {
  const nothing = { next: s, request: null, took: false };
  if (!s) return nothing;
  const card = {
    next: { ...s, page: "older" as const, shown: now, since: now },
    request: null,
    took: true,
  };
  if (s.page === "older") {
    // The card stands: only the right (a short press, its hold's release, a tap on the pill)
    // opens the question, when there is a way back. (A middle hold opens the tiles over it on
    // the board; the simulator has none.)
    if (input.by === "leave" || !input.yes || !s.view.back) return nothing;
    return { next: { ...s, page: "go-back", shown: now, since: now }, request: null, took: true };
  }
  // The question: a short middle is Cancel; a short left or right does nothing, but as every
  // press (`Control::press`) it starts the 20 s again.
  if (input.by === "press")
    return input.yes ? { next: { ...s, since: now }, request: null, took: false } : card;
  if (input.began < s.shown + QUESTION_GUARD_MS) return nothing;
  if (input.by === "tap" && input.yes && !QUESTION_YES_BY_TAP) return nothing;
  if (input.by !== "leave" && input.yes && s.view.back)
    return {
      next: null,
      request: { t: "update-request", image: s.view.back.image },
      took: true,
    };
  return card;
}

/** The question unanswered for {@link GO_BACK_MS} since it opened or the last press
 * (`Control::lapse`; the core's `goBackMs` in `lifeline-exchange.json`): the card again; null
 * when nothing changes. */
export function lapseOlder(s: OlderShown | null, now: number): OlderShown | null {
  return s?.page === "go-back" && now - s.since >= GO_BACK_MS
    ? { ...s, page: "older", shown: now, since: now }
    : null;
}

/** Where the link to the hub stands (`outgoing::LinkState`). */
export type LinkStanding = "down" | "opening" | "hello" | "lifeline" | "live";
/** A message about updates the device wants to send (`outgoing::Outgoing`). */
export type Outgoing = "trust-answer" | "update-request" | "update-state" | "update-report";
/** What to do with it (`outgoing::Gate`): send it, keep it for a later link, or never. */
export type Gate = "send" | "hold" | "drop";

/**
 * Whether `m` may go out now (the core's `outgoing::gate`; the tests check every case against
 * `lifeline-vectors.json`, so the simulator and the board cannot drift). Only the encrypted link
 * to the pinned hub carries them. A trust answer and the report wait for the hub's answer to
 * `hello`, then go out welcomed or on the lifeline alike. An offer's answers go out then too.
 * `update-request` goes out on the lifeline only.
 */
export function outgoing(
  link: LinkStanding,
  peer: { encrypted: boolean; pinned: boolean },
  m: Outgoing,
): Gate {
  const toPin = peer.encrypted && peer.pinned;
  const answered = link === "lifeline" || link === "live";
  switch (m) {
    case "trust-answer":
    case "update-report":
      return toPin && answered ? "send" : "hold";
    case "update-state":
      return toPin && answered ? "send" : "drop";
    case "update-request":
      return toPin && link === "lifeline" ? "send" : "drop";
  }
}

const define = (id: string, elements: unknown[]): Define =>
  ({
    t: "define",
    id,
    rev: 1,
    status: "needs-you",
    kind: "device",
    surface: "orange",
    elements: [{ key: "name", type: "Label", props: { text: "ShrimpOS" } }, ...elements],
  }) as Define;

/** "Downgrade to <version>?" (`control::go_back_widget`); null without a way back. */
export function goBackDefine(o: OlderView): Define | null {
  const question = olderQuestion(o);
  if (!question) return null;
  return define(GO_BACK_ID, [
    { key: "state", type: "Headline", props: { text: question } },
    {
      key: "pick",
      type: "Choice",
      props: {
        options: [
          { label: "Cancel", value: "no" },
          { label: "Go back", value: "yes" },
        ],
      },
    },
  ]);
}

/** The screen full size (`control::confirm_frame_of`). */
export function olderScene(id: string): Scene {
  return {
    profile: "square-240",
    layout: "focus",
    panes: [{ widget: id, size: "full", length: 240, surface: "orange" }],
  } as Scene;
}
