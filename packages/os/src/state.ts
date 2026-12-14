import {
  profile,
  type ProfileId,
  type Status,
  type SurfaceName,
  type WidgetSpec,
} from "@openshrimp/schema";
import type { Direction } from "@openshrimp/protocol";

/**
 * The surfaces a widget may ask for itself (calm 2 is the OS's, for alternation only), and
 * `calm`: the calm surface whatever the status, black or calm 2 as calm panes alternate (the
 * multi-entity grid's pane, always black: #215; see {@link osSurface}).
 */
export type WidgetSurface = Exclude<SurfaceName, "calm2"> | "calm";

/**
 * What the OS knows about a widget. Only what the policy needs: the status (priority and
 * surface), the widget's own surface override (white behind a code to scan), and bookkeeping
 * for stability and time rules. Never the content: collapse and drawing happen in the renderer.
 */
export interface WidgetEntry {
  id: string;
  status: Status;
  surface?: WidgetSurface;
  /** Insertion counter: ties go by it (older first), and it never changes. */
  seq: number;
  /** When the status last changed (ms, the caller's clock). */
  since: number;
  /** Live but off screen: more widgets than panes (see `place`). */
  parked: boolean;
  /**
   * On the shelf (ADR 0017): put away while alive (when it went, ms), off screen until it rings,
   * asks, finishes or fails, or until it is brought back. Never also `parked`; never a notice or
   * a question.
   */
  hidden?: number;
  /** A notice that has been on screen long enough to go calm (`NOTICE_CALM_MS`). */
  quiet: boolean;
  /**
   * The choice the user made on this widget (a Choice `input`), and when. A device draws it
   * confirmed; a dismissal right after it waits until `ANSWERED_MS` have passed (the "got it").
   */
  answered?: { element: string; value: string; at: number };
  /** Dismissed, but held on screen until then (ms) so the answer shows; see `answered`. */
  leaving?: number;
}

/**
 * Who set the focus: the user (middle button), the scenario's or hub's hint, or the OS while a
 * peek rises over a widget that was alone on screen (dropped again when the peek settles).
 */
export type FocusBy = "user" | "hint" | "peek";
/**
 * Who opened the accordion pane: the user (top/bottom), a widget that newly needs you, or the
 * OS because more than four widgets need an accordion anyway.
 */
export type OpenBy = "user" | "attention" | "overflow";

/** The OS state: plain JSON, so it can be stored, sent and compared. */
export interface OsState {
  profile: ProfileId;
  /** The preferred stack direction; an accordion is always vertical. */
  direction: Direction;
  /** Next insertion counter. */
  seq: number;
  /**
   * All live widgets, in stack order: insertion order, never reshuffled by the OS itself. Only an
   * `arrange` input moves them (the hub, for an owner that orders by attention).
   */
  widgets: WidgetEntry[];
  focus: { widget: string; by: FocusBy } | null;
  open: { widget: string; by: OpenBy } | null;
  peek: { widget: string; since: number } | null;
  /** The focus a peek interrupted; it comes back when the screen is quiet again. */
  restoreFocus: string | null;
  /**
   * When the user last changed something with a button or a choice (ms): a press that changes
   * nothing leaves it. Unset until then. Read by `orderHold` only (the calm period, ADR 0011).
   */
  touched?: number;
  /**
   * The shelf, open (ADR 0017, #252): the scene shows `SHELF_WIDGET` full screen over where the
   * user was, which stays as it is (focus, open pane) and comes back when the shelf closes.
   * `at`: when it opened or last saw a press; it closes by itself `ORDER_CALM_MS` after that.
   */
  shelf?: { at: number };
}

/** Policy timings (ms). */
export const PEEK_MS = 2000;
export const NOTICE_CALM_MS = 5 * 60_000;
/** How long an answered widget stays after its choice before a dismissal takes it away. */
export const ANSWERED_MS = 1000;
/**
 * The calm period (ADR 0011): a hold of the attention order that is only "the user is on a
 * widget" ends this long after their last press. Under the device's default dimming (2 min), so
 * the order has landed before the screen dims, and long enough to read a widget full screen.
 */
export const ORDER_CALM_MS = 60_000;

/** needs-you > notice > working > calm. A quiet notice ranks as calm. */
export const PRIORITY: Record<Status, number> = { calm: 0, working: 1, notice: 2, "needs-you": 3 };

export function rank(w: WidgetEntry): number {
  return w.status === "notice" && w.quiet ? 0 : PRIORITY[w.status];
}

/**
 * What peeks over the open shelf (#252): the widget rising over the screen underneath, else the
 * most urgent open question on screen (round 9: nothing orange waits out of sight), whether it
 * came before or after the shelf opened. An approval is a question here too.
 */
export function shelfPeek(s: OsState): WidgetEntry | undefined {
  const vis = visible(s);
  const rising = s.peek ? vis.find((w) => w.id === s.peek!.widget) : undefined;
  if (rising) return rising;
  let best: WidgetEntry | undefined;
  for (const w of vis)
    if (w.status === "needs-you" && !w.answered && (!best || rank(w) > rank(best))) best = w;
  return best;
}

/** Notice or needs-you (and not yet quiet). */
export function wantsAttention(w: WidgetEntry): boolean {
  return rank(w) >= PRIORITY.notice;
}

export function createState(
  opts: { profile?: ProfileId; direction?: Direction; focus?: string } = {},
): OsState {
  const id = opts.profile ?? "square-240";
  profile(id);
  return {
    profile: id,
    direction: opts.direction ?? "vertical",
    seq: 0,
    widgets: [],
    focus: opts.focus ? { widget: opts.focus, by: "hint" } : null,
    open: null,
    peek: null,
    restoreFocus: null,
  };
}

export function limits(s: OsState) {
  return profile(s.profile).stack;
}

/** On screen: neither waiting for room (`parked`) nor on the shelf (`hidden`). */
export function onScreen(w: WidgetEntry): boolean {
  return !w.parked && w.hidden === undefined;
}

export function visible(s: OsState): WidgetEntry[] {
  return s.widgets.filter(onScreen);
}

/** The widgets on the shelf (ADR 0017), in stack order. */
export function shelved(s: OsState): WidgetEntry[] {
  return s.widgets.filter((w) => w.hidden !== undefined);
}

/**
 * A shelf item's id for a hidden widget (`shelfSpec`, #252): short and stable, from its `seq`, so
 * it fits the grid's item id and the `choose` value whatever the widget's own id.
 */
export function shelfItemId(w: Pick<WidgetEntry, "seq">): string {
  return `w${w.seq}`;
}

/**
 * What putting a widget away does (ADR 0017): a finished one is dismissed (gone for good), one
 * that is alive is hidden (to the shelf, its job runs on), an open question is spared. Finished
 * is a notice, quiet or not, until widgets have a time to leave (design round 9, point 1, rule 6):
 * that field replaces this rule here.
 */
export type PutAway = "dismiss" | "hide" | "spare";
export function putAwayAs(w: Pick<WidgetEntry, "status">): PutAway {
  if (w.status === "needs-you") return "spare";
  return w.status === "notice" ? "dismiss" : "hide";
}

export function find(s: OsState, id: string | undefined | null): WidgetEntry | undefined {
  return id == null ? undefined : s.widgets.find((w) => w.id === id);
}

function isVisible(s: OsState, id: string | undefined | null): boolean {
  const w = find(s, id);
  return !!w && onScreen(w);
}

/**
 * The widget shown full screen, if the layout is focus: the explicit focus, or the only widget
 * on screen.
 */
export function focusTarget(s: OsState): string | null {
  if (s.focus && isVisible(s, s.focus.widget)) return s.focus.widget;
  const vis = visible(s);
  return vis.length === 1 ? vis[0]!.id : null;
}

/**
 * The surface override the OS is told for a widget spec: the root's own `surface`, else `calm`
 * for the multi-entity grid (an `Entities` element; its pane is always black, whatever its
 * status, #215), else none (the status decides).
 */
export function osSurface(spec: WidgetSpec): WidgetSurface | undefined {
  const root = spec.elements[spec.root];
  const own = (root?.props as { surface?: WidgetSurface } | undefined)?.surface;
  if (own) return own;
  const children = root?.type === "Widget" ? root.children : [];
  return children.some((k) => spec.elements[k]?.type === "Entities") ? "calm" : undefined;
}
