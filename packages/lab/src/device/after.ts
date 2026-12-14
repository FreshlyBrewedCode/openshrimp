import type { Told } from "../sim/splash.ts";

/**
 * After the restart, and when an update stops (design round 10, moments 3 and 4; #266): the
 * device core's `shrimp_core::update::after`, rule for rule, so the lab draws the same words and
 * keeps the same cards. The tests replay the core's own cases (`after-vectors.json`): the round's
 * table and the card's and the strip's rules, step by step.
 *
 * - "Updated to 0.3.0" (or "Back on 0.2.0" for an older image) is a strip at the bottom edge for
 *   {@link STRIP_MS} from when it is first seen on a lit panel.
 * - "Went back" and "Stopped" are a card until a press or a tap begun {@link GUARD_MS} after it was
 *   seen; then never again. After `gap` the card waits {@link RETRY_MS} for the hub's retry.
 * - What the hub sorts out by itself is never said ({@link line} is null).
 *
 * The simulator writes no firmware (it answers Update with `slot`), so it never reaches these
 * moments live; `#/splash` draws them from these words.
 */

export const STRIP_MS = 6_000;
export const GUARD_MS = 500;
export const RETRY_MS = 5_000;

export type Ended = "rolled-back" | "refused" | "failed";

/** The round's table (section 4): the word, the line, the line without the version; null: the
 * hub sorts it out and the screen says nothing (`after::line`). */
export function line(
  ended: Ended,
  reason: string,
  tried: string,
): [Told["word"], string, string] | null {
  const went = (what: string): [Told["word"], string, string] => [
    "Went back",
    `${tried} ${what}`,
    `It ${what}`,
  ];
  const stopped = (s: string): [Told["word"], string, string] => ["Stopped", s, s];
  if (ended === "rolled-back") return went(reason === "timeout" ? "lost the hub" : "did not start");
  switch (reason) {
    case "signature":
    case "approval":
      return stopped("No signature I trust");
    case "board":
    case "chip":
    case "layout":
      return stopped("Not for this shrimp");
    case "floor":
      return stopped("Too old to install");
    case "header":
    case "manifest":
    case "hash":
    case "image":
      return stopped("Damaged on the way");
    case "size":
    case "write":
      return stopped("Could not write it");
    case "gap":
    case "idle":
      return stopped("The hub went away");
    default:
      return null;
  }
}

/** The card for how an update ended (`after::told`); null: nothing is said. */
export function told(ended: Ended, reason: string, tried: string, still: string): Told | null {
  const l = line(ended, reason, tried);
  return l ? { word: l[0], line: l[1], short: l[2], still } : null;
}

/** Which way the image that proved itself went (`after::way`): true back, false up, null not
 * known (no kept manifest of the one it replaced, or the same order). */
export type Way = boolean | null;

/** `after::way`: from the order tried and the order of the one it replaced. */
export const way = (tried: number | null, replaced: number | null): Way =>
  tried !== null && replaced !== null && tried !== replaced ? tried < replaced : null;

/** The strip's words (`after::strip_text`): "Now on" when the way is not known. */
export const stripText = (back: Way, version: string): string =>
  back === true
    ? `Back on ${version}`
    : back === false
      ? `Updated to ${version}`
      : `Now on ${version}`;

/** The room of the strip's name at 15 / 600 (`after::STRIP_ROOM`). */
export const STRIP_ROOM = 149;

/** The strip's words as they fit (`after::strip_words`); `width` measures at 15 / 600. */
export function stripWords(back: Way, version: string, width: (s: string) => number): string {
  const tries =
    back === false ? [stripText(false, version), `Now on ${version}`] : [stripText(back, version)];
  return tries.find((t) => width(t) <= STRIP_ROOM) ?? version;
}

interface Held {
  told: Told;
  id: number | null;
  from: number;
  shown: boolean;
  seen: number | null;
}

/** What the shrimp still has to say about its updates (`after::Moments`). Immutable: each call
 * returns the next state. */
export interface Moments {
  card: Held | null;
  strip: { back: Way; version: string; seen: number | null } | null;
}

export const NONE: Moments = { card: null, strip: null };

/** The card held is a "Went back" (`Moments::holds_went_back`). */
export const holdsWentBack = (m: Moments) => !!m.card && m.card.id === null;

// An undismissed "Went back" is never replaced by a later "Stopped" (`Moments::set`).
const set = (m: Moments, t: Told | null, id: number | null, from: number): [Moments, boolean] =>
  t && !(id !== null && holdsWentBack(m))
    ? [{ ...m, card: { told: t, id, from, shown: false, seen: null } }, true]
    : [m, false];

export const wentBack = (m: Moments, reason: string, tried: string, still: string) =>
  set(m, told("rolled-back", reason, tried, still), null, 0);

export const stopped = (
  m: Moments,
  id: number,
  ended: Ended,
  reason: string,
  tried: string,
  still: string,
  now: number,
) => set(m, told(ended, reason, tried, still), id, reason === "gap" ? now + RETRY_MS : now);

export const offered = (m: Moments, id: number): Moments =>
  m.card?.id === id ? { ...m, card: null } : m;

export const started = (m: Moments): Moments =>
  m.card && m.card.id !== null ? { ...m, card: null } : m;

export const card = (m: Moments, now: number): Told | null =>
  m.card && (m.card.shown || now >= m.card.from) ? m.card.told : null;

export const shown = (m: Moments) => m.card?.shown ?? false;

export const mayOpen = (m: Moments, now: number, calm: boolean) =>
  calm && !shown(m) && card(m, now) !== null;

const withCard = (m: Moments, f: (c: Held) => Held): Moments =>
  m.card ? { ...m, card: f(m.card) } : m;

export const open = (m: Moments) => withCard(m, (c) => ({ ...c, shown: true, seen: null }));
export const close = (m: Moments) => withCard(m, (c) => ({ ...c, shown: false, seen: null }));
export const seen = (m: Moments, at: number) =>
  withCard(m, (c) => (c.shown && c.seen === null ? { ...c, seen: at } : c));
export const unseen = (m: Moments) => withCard(m, (c) => ({ ...c, seen: null }));

export const accepts = (m: Moments, began: number) =>
  !!m.card && m.card.shown && m.card.seen !== null && began >= m.card.seen + GUARD_MS;

/** A press or a tap begun at `began` on the card: [next, whether it went]. */
export const press = (m: Moments, began: number): [Moments, boolean] =>
  accepts(m, began) ? [{ ...m, card: null }, true] : [m, false];

export const proven = (m: Moments, back: Way, version: string): Moments => ({
  ...m,
  strip: { back, version, seen: null },
});

export const strip = (m: Moments, now: number): { back: Way; version: string } | null =>
  m.strip && (m.strip.seen === null || now < m.strip.seen + STRIP_MS)
    ? { back: m.strip.back, version: m.strip.version }
    : null;

export const stripSeen = (m: Moments, at: number): Moments =>
  m.strip && m.strip.seen === null ? { ...m, strip: { ...m.strip, seen: at } } : m;

export function tick(m: Moments, now: number): [Moments, boolean] {
  const over = !!m.strip && m.strip.seen !== null && now >= m.strip.seen + STRIP_MS;
  return over ? [{ ...m, strip: null }, true] : [m, false];
}
