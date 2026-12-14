import { SHELF_WIDGET } from "@openshrimp/protocol";
import type { Status } from "@openshrimp/schema";
import {
  ANSWERED_MS,
  find,
  focusTarget,
  limits,
  NOTICE_CALM_MS,
  shelved,
  onScreen,
  ORDER_CALM_MS,
  PEEK_MS,
  PRIORITY,
  putAwayAs,
  rank,
  shelfItemId,
  shelfPeek,
  visible,
  wantsAttention,
  type OsState,
  type WidgetEntry,
  type WidgetSurface,
} from "./state.ts";

/**
 * The reducer's inputs: the scenario step kinds (packages/schema `ScenarioStep`) as the OS sees
 * them, plus `tick`. `add` and `update` carry the widget's status and surface override after the
 * change (the hub knows the spec; the OS needs nothing else from it). `update` also says whether
 * it is `news`: the widget itself was replaced with a different one (new content, not just new
 * values). News restarts a notice's five minutes, also when the status stays notice, and brings
 * a quiet notice back. `add` may say `since`: when the widget's status began, if before now (a
 * widget the hub puts back after a restart), so a notice keeps its age and goes quiet on time.
 * Both may say `quiet`: a notice that is settled from the start (an answered ask: what was chosen,
 * nothing new to look at). It is drawn and ranked calm at once, never peeks or opens, and a long
 * top still marks it seen; without `quiet` a notice is news as before.
 *
 * `put-away` (ADR 0017: the device's `dismiss`, the assistant's `put_away`) dismisses a finished
 * widget, hides one that is alive (to the shelf: off screen, its place freed) and spares an open
 * question (`putAwayAs`). A hidden widget comes back by itself when it rings, asks, finishes or
 * fails, or with news that wants attention (never for starting work again); the shelf never holds
 * a finished widget. `bring-back` puts a hidden widget (or one waiting for room) on screen, full
 * screen, making room if six are there (never by moving a question or news away).
 *
 * `shelf` (#252: the device's ladder or edge swipe) opens the shelf, only while something is on
 * it: the scene shows `SHELF_WIDGET` full screen over where the user was. Any press that reaches
 * the OS closes it again (the device steps the shelf's bar itself and sends left and right only
 * past its ends), as does bringing a widget back, the last hidden widget leaving, and the calm
 * period without a press. A `choose` on `SHELF_WIDGET` brings back the item's widget
 * (`shelfItemId`). Something that wants attention peeks over the shelf as over a focus.
 *
 * `arrange` (the hub, for an owner that orders its widgets by attention; #86, ADR 0011) puts the
 * named widgets in that order, in the places they hold now; every other widget keeps its place.
 * It waits while the user is on a widget (`orderHold`); the hub sends it again after every input
 * and when a hold runs out, so it lands as soon as the hold ends.
 */
export type OsInput =
  | {
      type: "add";
      widget: string;
      status: Status;
      surface?: WidgetSurface;
      since?: number;
      quiet?: boolean;
    }
  | {
      type: "update";
      widget: string;
      status: Status;
      surface?: WidgetSurface;
      news?: boolean;
      quiet?: boolean;
    }
  | { type: "status"; widget: string; status: Status }
  | { type: "dismiss"; widget: string }
  | { type: "put-away"; widget: string }
  | { type: "bring-back"; widget: string }
  | { type: "shelf"; open?: false }
  | { type: "button"; button: "top" | "middle" | "bottom"; press?: "short" | "long" }
  | { type: "tap"; widget: string }
  | {
      type: "input";
      widget: string;
      element: string;
      event: "choose" | "toggle";
      value: string | boolean;
    }
  | { type: "arrange"; widgets: string[] }
  | { type: "tick" };

/**
 * The scene policy. Pure: same state, input and time give the same state; time comes only from
 * `now` (ms on the caller's clock, never going backwards). Time rules (a peek settling, a notice
 * going quiet) run first, so any input also advances time. Returns the same object when nothing
 * changed.
 */
export function reduce(state: OsState, input: OsInput, now: number): OsState {
  const s: Work = { ...clone(state), now };
  advance(s);
  switch (input.type) {
    case "add": {
      // Shown again while held after a dismissal: it stays, as a new widget would.
      const held = find(s, input.widget);
      if (held?.leaving !== undefined) {
        delete held.leaving;
        delete held.answered;
      }
      upsert(s, input.widget, input.status, input.surface, false, input.since, input.quiet);
      break;
    }
    case "update":
      upsert(
        s,
        input.widget,
        input.status,
        input.surface,
        input.news ?? false,
        undefined,
        input.quiet,
      );
      break;
    case "status": {
      const w = find(s, input.widget);
      if (w) setStatus(s, w, input.status);
      break;
    }
    case "dismiss":
      dismiss(s, input.widget);
      break;
    case "put-away": {
      const w = find(s, input.widget);
      const as = w ? putAwayAs(w) : "spare";
      if (as === "dismiss") dismiss(s, input.widget);
      else if (as === "hide") hide(s, w!);
      break;
    }
    case "bring-back":
      bringBack(s, input.widget);
      break;
    case "shelf":
      // Closed by the device (the control centre covers it).
      if (input.open === false) {
        if (s.shelf) delete s.shelf;
        break;
      }
      // Opened; or, open already, in use (its bar stepped on the device): the calm time
      // starts again.
      if (shelved(s).length > 0) {
        s.shelf = { at: now };
        s.touched = now;
      }
      break;
    case "button":
    case "tap": {
      const before = JSON.stringify(s);
      const looked = lookedAt(s);
      if (s.shelf) onShelf(s, input);
      else if (input.type === "tap") tap(s, input.widget);
      else button(s, input.button, input.press ?? "short");
      // A notice the user opened goes quiet when they leave it (it was seen); it keeps its place.
      if (looked && looked !== lookedAt(s)) seen(s, looked);
      if (JSON.stringify(s) !== before) s.touched = now;
      break;
    }
    case "input": {
      // The shelf: the chosen item's widget comes back (and the shelf closes).
      if (input.widget === SHELF_WIDGET) {
        const w = s.shelf ? fromShelf(s, input.value) : undefined;
        if (w) bringBack(s, w.id);
        break;
      }
      // Touching a peeking widget's choice settles the peek; the answer itself comes back from
      // the hub as a status change or a dismissal, which waits a moment (`ANSWERED_MS`).
      if (s.peek) settlePeek(s);
      const w = find(s, input.widget);
      if (w && input.event === "choose" && typeof input.value === "string") {
        w.answered = { element: input.element, value: input.value, at: now };
        s.touched = now;
      }
      break;
    }
    case "arrange":
      arrange(s, input.widgets);
      break;
    case "tick":
      break;
  }
  normalize(s);
  const { now: _, ...next } = s;
  return JSON.stringify(next) === JSON.stringify(state) ? state : next;
}

/** The state while reducing: the time travels with it, but is not part of the state. */
type Work = OsState & { now: number };

/** When the next time rule fires (ms), or null: the hub or simulator ticks then. */
export function nextDeadline(s: OsState): number | null {
  const times: number[] = [];
  if (s.peek) times.push(s.peek.since + PEEK_MS);
  if (s.shelf) times.push(s.shelf.at + ORDER_CALM_MS);
  for (const w of s.widgets) {
    if (w.status === "notice" && !w.quiet) times.push(w.since + NOTICE_CALM_MS);
    if (w.leaving !== undefined) times.push(w.leaving);
  }
  return times.length ? Math.min(...times) : null;
}

// --- time ---------------------------------------------------------------------------------

function advance(s: Work) {
  const now = s.now;
  for (const w of s.widgets.filter((x) => x.leaving !== undefined && now >= x.leaving))
    remove(s, w.id);
  if (s.shelf && now >= s.shelf.at + ORDER_CALM_MS) delete s.shelf;
  if (s.peek && now >= s.peek.since + PEEK_MS) settlePeek(s);
  let quieted = false;
  for (const w of s.widgets) {
    if (w.status === "notice" && !w.quiet && now >= w.since + NOTICE_CALM_MS) {
      w.quiet = true;
      quieted = true;
    }
  }
  if (quieted) {
    normalize(s);
    reconsider(s);
  }
}

/** The peek becomes a split: the stack of everything on screen, the newcomer in its place. */
function settlePeek(s: Work) {
  const id = s.peek!.widget;
  s.peek = null;
  // Under the open shelf the screen underneath settles; the shelf stays (a question stays its
  // peek, `shelfPeek`).
  if (s.focus) {
    if (s.focus.by !== "peek") s.restoreFocus = s.focus.widget;
    s.focus = null;
  }
  normalize(s);
  attendOpen(s, id);
}

// --- widgets ------------------------------------------------------------------------------

/** Add a widget, or (already there: `add` is idempotent, `update` is the same) take its new
 * status and surface. Content changes are not the OS's business, except that `news` (the widget
 * was replaced) counts as a new status for the time rules. `settled`: a notice that is quiet
 * from the start (see `OsInput`). */
function upsert(
  s: Work,
  id: string,
  status: Status,
  surface: WidgetSurface | undefined,
  news: boolean,
  since?: number,
  settled = false,
) {
  const existing = find(s, id);
  if (existing) {
    if (surface) existing.surface = surface;
    else delete existing.surface;
    setStatus(s, existing, status, news, settled);
    return;
  }
  const target = focusTarget(s);
  const began = since === undefined ? s.now : Math.min(since, s.now);
  const quiet = status === "notice" && (settled || s.now >= began + NOTICE_CALM_MS);
  const w: WidgetEntry = { id, status, seq: s.seq++, since: began, parked: false, quiet };
  if (surface) w.surface = surface;
  s.widgets.push(w);
  place(s, w);
  if (!w.parked && wantsAttention(w)) onAttention(s, w, target);
}

/**
 * A new status, or with `news` the same one again: its clock restarts, a quiet notice wakes.
 * `settled`: it becomes (or stays) a quiet notice instead, whatever it was before.
 */
function setStatus(s: Work, w: WidgetEntry, status: Status, news = false, settled = false) {
  const quiet = settled && status === "notice";
  if (w.status === status && !news && (!quiet || w.quiet)) return;
  // An answer belongs to the question it answered; a new status or new content starts over.
  if (w.leaving === undefined) delete w.answered;
  const target = focusTarget(s);
  const before = rank(w);
  w.status = status;
  w.since = s.now;
  w.quiet = quiet;
  const after = rank(w);
  // On the shelf: back by itself only for what round 9 lists, it rings, asks, finishes or fails
  // (it wants attention: needs-you or a notice), or news that wants attention. A finished one,
  // a quiet notice too, never stays on the shelf: its ending comes back to be seen. Starting
  // work again (calm to working) or calm news keeps it on the shelf.
  if (w.hidden !== undefined) {
    if (!comesBack(w)) return;
    delete w.hidden;
    place(s, w);
    if (!w.parked && wantsAttention(w)) onAttention(s, w, target);
    else {
      normalize(s);
      reconsider(s);
    }
    return;
  }
  if (w.parked && after > before) place(s, w);
  if (after > before && wantsAttention(w)) onAttention(s, w, target);
  if (after < before) {
    normalize(s);
    reconsider(s);
  }
}

/**
 * Dismiss a widget. Right after the user answered it, it stays until `ANSWERED_MS` after the
 * answer (`leaving`), so the device can show the choice confirmed before the widget goes.
 */
function dismiss(s: Work, id: string) {
  const w = find(s, id);
  if (!w) return;
  if (w.answered && s.now < w.answered.at + ANSWERED_MS) {
    w.leaving = w.answered.at + ANSWERED_MS;
    return;
  }
  remove(s, id);
}

function remove(s: Work, id: string) {
  const w = find(s, id);
  if (!w) return;
  s.widgets = s.widgets.filter((x) => x !== w);
  vacate(s, id);
}

/**
 * Whether a hidden widget leaves the shelf (ADR 0017): it wants attention, or it is finished (a
 * notice, quiet or not: the shelf never holds a finished widget, round 9 point 4).
 */
function comesBack(w: WidgetEntry): boolean {
  return wantsAttention(w) || w.status === "notice";
}

/**
 * Hide a widget that is alive (ADR 0017): it goes to the shelf (`hidden`: when it went), and its
 * place is given back as a dismissal gives it back. Already hidden, finished or a question:
 * nothing changes (the shelf holds only what is alive).
 */
function hide(s: Work, w: WidgetEntry) {
  if (w.hidden !== undefined || putAwayAs(w) !== "hide") return;
  w.hidden = s.now;
  w.parked = false;
  vacate(s, w.id);
}

/**
 * Bring a widget back from the shelf (or from waiting for room) on purpose: on screen, full
 * screen (middle then gives the stack with it in it, round 9's point 4). With six on screen the
 * lowest-ranked one that nobody looks at waits instead, never one that wants attention (a
 * question, news); with none such, the widget brought back waits for room itself. A widget
 * already on screen is focused.
 */
function bringBack(s: Work, id: string) {
  const w = find(s, id);
  if (!w || w.leaving !== undefined) return;
  if (s.peek && s.peek.widget !== id) settlePeek(s);
  if (!onScreen(w)) {
    delete w.hidden;
    w.parked = false;
    const others = visible(s).filter((x) => x !== w);
    if (others.length >= limits(s).maxPanes) {
      const victim = others
        .filter((x) => x.id !== s.focus?.widget && x.id !== s.open?.widget && !wantsAttention(x))
        .sort((a, b) => rank(a) - rank(b) || a.seq - b.seq)[0];
      if (victim) victim.parked = true;
      else w.parked = true;
    }
  }
  delete s.shelf;
  if (w.parked) return;
  s.peek = s.peek?.widget === id ? null : s.peek;
  s.focus = { widget: id, by: "user" };
  s.restoreFocus = null;
  s.touched = s.now;
  normalize(s);
}

/** A widget left the screen (dismissed or hidden): what named it lets go, its place is freed. */
function vacate(s: Work, id: string) {
  if (s.peek?.widget === id) {
    s.peek = null;
    if (s.focus?.by === "peek") s.focus = null;
  }
  if (s.focus?.widget === id) {
    s.focus = null;
    // The peek rose over the widget that went: there is nothing left to rise over.
    if (s.peek) settlePeek(s);
  }
  if (s.open?.widget === id) s.open = null;
  if (s.restoreFocus === id) s.restoreFocus = null;
  unpark(s);
  normalize(s);
  // Dismissing gives the screen back: the focus a peek interrupted returns once nothing on
  // screen wants attention any more.
  if (s.restoreFocus && !s.focus && !visible(s).some(wantsAttention)) {
    if (find(s, s.restoreFocus) && onScreen(find(s, s.restoreFocus)!))
      s.focus = { widget: s.restoreFocus, by: "user" };
    s.restoreFocus = null;
  }
  normalize(s);
  reconsider(s);
}

/**
 * A widget newly wants attention (added as, or raised to, notice or needs-you). Over a focused
 * widget it peeks; in a stack it may open (`attendOpen`).
 */
function onAttention(s: Work, w: WidgetEntry, target: string | null) {
  if (!onScreen(w)) return;
  // Under the open shelf (#252) the screen underneath takes it as always; the shelf shows what
  // rises there, or the open question, as its peek (`shelfPeek`).
  if (target && target !== w.id) {
    if (!s.focus) s.focus = { widget: target, by: "peek" };
    const current = find(s, s.peek?.widget);
    if (!current || rank(w) > rank(current)) s.peek = { widget: w.id, since: s.now };
    return;
  }
  if (target === w.id) return;
  attendOpen(s, w.id);
}

/**
 * More than two panes: equal panes (or strips) are smaller than half, too small for an ask's
 * choice, so an ask opens.
 */
function askNeedsRoom(n: number): boolean {
  return n > 2;
}

/**
 * In a stack: the widget opens if the stack needs an open pane (more than four widgets) or it
 * needs you and equal panes are too small for an ask, and it outranks the open pane.
 */
function attendOpen(s: Work, id: string) {
  const w = find(s, id);
  if (!w || !onScreen(w) || focusTarget(s)) return;
  const n = visible(s).length;
  const needed =
    n > limits(s).maxEqualPanes || (rank(w) === PRIORITY["needs-you"] && askNeedsRoom(n));
  if (!needed) return;
  const open = find(s, s.open?.widget);
  if (!open || rank(w) > rank(open)) s.open = { widget: id, by: "attention" };
}

/** After a dismissal or a status drop: an ask still on screen may take the open pane. */
function reconsider(s: Work) {
  const asks = visible(s)
    .filter((w) => rank(w) === PRIORITY["needs-you"])
    .sort((a, b) => a.seq - b.seq);
  if (asks[0]) attendOpen(s, asks[0].id);
}

/**
 * At most `maxPanes` widgets are on screen. A newcomer that wants attention takes the place of
 * the lowest-ranked widget on screen (the oldest among equals), unless that is focused or open;
 * anything else waits off screen ("overflow") until a place frees up.
 */
function place(s: Work, w: WidgetEntry) {
  const others = visible(s).filter((x) => x !== w);
  w.parked = false;
  if (others.length < limits(s).maxPanes) return;
  const candidates = others
    .filter((x) => x.id !== s.focus?.widget && x.id !== s.open?.widget && x.id !== s.peek?.widget)
    .sort((a, b) => rank(a) - rank(b) || a.seq - b.seq);
  const victim = candidates[0];
  if (wantsAttention(w) && victim && rank(victim) < rank(w)) victim.parked = true;
  else w.parked = true;
}

/** Bring parked widgets back while there is room: highest rank first, then oldest. */
function unpark(s: Work) {
  const parked = s.widgets
    .filter((w) => w.parked)
    .sort((a, b) => rank(b) - rank(a) || a.seq - b.seq);
  for (const w of parked) {
    if (visible(s).length >= limits(s).maxPanes) break;
    w.parked = false;
  }
}

// --- order ------------------------------------------------------------------------------

/**
 * Whether the stack order must stay as it is because the user is on a widget (#86), and until
 * when: null when nothing holds it. Every hold ends by itself (`until`), so an order never stays
 * stale while nobody touches the device:
 * - the user is on a widget: one full screen with others to page to (also while a peek rises
 *   over it; left / right and the position dots step through the order), or a pane of the
 *   accordion they opened themselves. Held until {@link ORDER_CALM_MS} after their last press
 *   (`touched`), and while a peek rises over it: a user who walked away, or a focus nobody
 *   pressed for (a hint), holds nothing, so an ask answered elsewhere leaves the top within a
 *   minute without a touch;
 * - a choice was just made on a device: the answer shows confirmed in its place for the got-it
 *   beat (`ANSWERED_MS`).
 * `until` is when the last of them ends; it is not a deadline of the OS's own (nothing else
 * changes then, so scenarios play as before): the hub ticks then. An ask the OS opened is no
 * hold: the oldest ask is first anyway, so it does not move.
 */
export function orderHold(s: OsState, now: number): { until: number } | null {
  const ends: number[] = [];
  const onWidget = (focusTarget(s) && visible(s).length >= 2) || s.open?.by === "user";
  const calm = (s.touched ?? -Infinity) + ORDER_CALM_MS;
  if (onWidget && now < calm) ends.push(calm);
  if (onWidget && s.peek) ends.push(s.peek.since + PEEK_MS);
  for (const w of s.widgets)
    if (w.answered && now < w.answered.at + ANSWERED_MS) ends.push(w.answered.at + ANSWERED_MS);
  return ends.length ? { until: Math.max(...ends) } : null;
}

/**
 * Put `ids` (those that are live, first mention wins) in that order, in the places they hold in
 * the stack; the other widgets keep theirs. Nothing moves while the order is held. Focus, the
 * open pane and a peek name widgets by id, so they follow their widget.
 */
function arrange(s: Work, ids: string[]) {
  if (orderHold(s, s.now)) return;
  const live = new Map(s.widgets.map((w) => [w.id, w]));
  const order = [...new Set(ids)].filter((id) => live.has(id));
  const members = new Set(order);
  let k = 0;
  s.widgets = s.widgets.map((w) => (members.has(w.id) ? live.get(order[k++]!)! : w));
}

// --- buttons ------------------------------------------------------------------------------

/**
 * The mapping (docs/design/README.md; confirmed on the device 2026-12-07, the nothing-open rule
 * by the user on 2026-12-11). On the case, left is `top` and right `bottom`: left always means
 * up / the pane above / the previous widget, right down / the pane below / the next one.
 * - top / bottom: in a stack, move the open pane up / down (from nothing open, bottom opens the
 *   first pane and top the last, so pressing one button steps through every pane; moving past
 *   the end closes it again, except in an accordion, which always has an open pane). In focus,
 *   page to the previous / next widget.
 * - middle: focus the open pane (or the most urgent one) full screen; again: back to the stack.
 * - long top (the left button held 0.8 s, #69): dismiss the notice you look at (the hold's word
 *   is "Dismiss"; a flick to the side sends `dismiss` for the same notices); never
 *   an ask, never a calm or working widget. A long press acts on the widget you look at: the
 *   peek, the focused widget or the open pane. Long top / bottom on an ask pick its first /
 *   second option on the device itself, which sends `choose`; long middle belongs to the
 *   device's OS (its control centre) and is not sent. Short presses always navigate.
 * - any button while a peek rises: middle looks at it (focus), top / bottom settle it.
 */
function button(s: Work, b: "top" | "middle" | "bottom", press: "short" | "long") {
  if (press === "long") {
    if (b !== "top") return;
    const id = s.peek?.widget ?? focusTarget(s) ?? s.open?.widget;
    const w = find(s, id);
    if (w && w.status === "notice") dismiss(s, w.id);
    return;
  }
  if (s.peek) {
    if (b === "middle") {
      const previous = s.focus?.widget ?? null;
      s.focus = { widget: s.peek.widget, by: "user" };
      s.peek = null;
      s.restoreFocus = previous;
    } else settlePeek(s);
    return;
  }
  const vis = visible(s);
  const n = vis.length;
  if (n < 2) return;
  const target = focusTarget(s);
  const step = b === "bottom" ? 1 : -1;
  if (target) {
    if (b === "middle") {
      s.focus = null;
      s.restoreFocus = null;
      s.open = n > 2 ? { widget: target, by: "user" } : null;
    } else {
      const i = vis.findIndex((w) => w.id === target);
      s.focus = { widget: vis[(i + step + n) % n]!.id, by: "user" };
    }
    return;
  }
  if (b === "middle") {
    const urgent = [...vis].sort((a, c) => rank(c) - rank(a) || a.seq - c.seq)[0]!;
    s.focus = { widget: s.open?.widget ?? urgent.id, by: "user" };
    s.restoreFocus = null;
    return;
  }
  // Nothing open: down opens the first pane, up the last, so one button steps through them all.
  const j = s.open ? vis.findIndex((w) => w.id === s.open!.widget) + step : step > 0 ? 0 : n - 1;
  if (j >= 0 && j < n) s.open = { widget: vis[j]!.id, by: "user" };
  else if (n <= limits(s).maxEqualPanes) s.open = null;
}

/**
 * A tap on a pane, a strip or a peek (touch, #145; design README, "Touch"): the middle button on
 * the thing touched. On a rising peek it looks at it (focus); a tap on the pane under a rising
 * peek settles it, as left and right do. Full screen: a tap on the widget goes back to the stack.
 * In a stack: a tap on a pane opens it, a tap on the open pane focuses it. One widget alone, a
 * widget off screen or unknown: nothing.
 */
function tap(s: Work, id: string) {
  const w = find(s, id);
  if (!w || !onScreen(w)) return;
  if (s.peek) {
    if (s.peek.widget === id) button(s, "middle", "short");
    else settlePeek(s);
    return;
  }
  if (visible(s).length < 2) return;
  const target = focusTarget(s);
  if (target) {
    if (target === id) button(s, "middle", "short");
    return;
  }
  if (s.open?.widget === id) {
    s.focus = { widget: id, by: "user" };
    s.restoreFocus = null;
    return;
  }
  s.open = { widget: id, by: "user" };
}

/**
 * A press while the shelf is open (#252). The device steps the shelf's bar and chooses on it
 * itself, also under a peek, so left and right reach the OS only past the bar's ends: the shelf
 * closes and the user is back where they were, the screen underneath as it is now. A tap on the
 * peek (a question, `shelfPeek`) closes the shelf and looks at it, full screen. A tap on the
 * shelf itself is the device's (it brings back with `choose`); a long press does nothing.
 */
function onShelf(
  s: Work,
  input: Extract<OsInput, { type: "button" }> | Extract<OsInput, { type: "tap" }>,
) {
  if (input.type === "button" && input.press === "long") return;
  if (input.type === "tap" && input.widget === SHELF_WIDGET) return;
  const peek = shelfPeek(s)?.id;
  delete s.shelf;
  if (input.type === "tap" && peek && input.widget === peek) {
    const previous = s.focus?.widget ?? null;
    s.focus = { widget: peek, by: "user" };
    s.peek = null;
    s.restoreFocus = previous;
    normalize(s);
  }
}

/** The hidden widget a shelf item's id names, if any. */
function fromShelf(s: OsState, value: string | boolean): WidgetEntry | undefined {
  return shelved(s).find((w) => shelfItemId(w) === value);
}

/**
 * The widget the user put in front of them: focused or opened by a button or a tap (not by the
 * OS for attention, not a widget that is simply alone).
 */
function lookedAt(s: OsState): string | null {
  if (s.focus?.by === "user") return s.focus.widget;
  if (s.open?.by === "user") return s.open.widget;
  return null;
}

/**
 * Seeing is quiet and by itself (round 7): a notice the user opened and left goes quiet: the
 * calm surface and rank, its mark stays, it keeps its place. Dismissing stays on purpose (a
 * flick to the side, the hold on left).
 */
function seen(s: Work, id: string) {
  const w = find(s, id);
  if (!w || w.status !== "notice" || w.quiet) return;
  w.quiet = true;
  normalize(s);
  reconsider(s);
}

// --- invariants ---------------------------------------------------------------------------

/** Drop stale references and keep the layout's invariants. Idempotent. */
function normalize(s: Work) {
  // The shelf holds only what is alive (ADR 0017): a finished widget or a question on it comes
  // back (`setStatus` already sees to it; this keeps the rule whatever the path).
  for (const w of s.widgets)
    if (w.hidden !== undefined && comesBack(w)) {
      delete w.hidden;
      place(s, w);
    }
  const ids = new Set(s.widgets.map((w) => w.id));
  const shown = (id: string) => ids.has(id) && onScreen(find(s, id)!);
  // A hinted focus may name a widget that has not arrived yet; any other stale focus goes.
  if (s.focus && !shown(s.focus.widget) && !(s.focus.by === "hint" && !ids.has(s.focus.widget)))
    s.focus = null;
  if (s.peek) {
    const w = find(s, s.peek.widget);
    if (!w || !onScreen(w) || !wantsAttention(w)) {
      s.peek = null;
      if (s.focus?.by === "peek") s.focus = null;
    }
  }
  if (s.focus?.by === "peek" && !s.peek) s.focus = null;
  // The shelf closes when the last widget on it leaves.
  if (s.shelf && shelved(s).length === 0) delete s.shelf;
  if (s.restoreFocus && !ids.has(s.restoreFocus)) s.restoreFocus = null;
  const n = visible(s).length;
  if (s.open && (!shown(s.open.widget) || n < 2)) s.open = null;
  if (s.open && s.open.by !== "user") {
    const w = find(s, s.open.widget)!;
    const overflow = n > limits(s).maxEqualPanes;
    const ask = rank(w) === PRIORITY["needs-you"] && askNeedsRoom(n);
    if (!overflow && !ask) s.open = null;
    else if (!ask && s.open.by === "attention") s.open = { widget: w.id, by: "overflow" };
  }
  if (!s.open && n > limits(s).maxEqualPanes) {
    // An accordion always has an open pane: the most urgent, the newest among equals.
    const pick = [...visible(s)].sort((a, b) => rank(b) - rank(a) || b.seq - a.seq)[0]!;
    s.open = { widget: pick.id, by: "overflow" };
  }
}

// --- helpers ------------------------------------------------------------------------------

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
