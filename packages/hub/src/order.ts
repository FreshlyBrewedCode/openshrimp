import type { Status } from "@openshrimp/schema";

/**
 * How an owner's widgets are ordered on the screen (#86; ADR 0011):
 *
 *   fixed      by arrival: a widget keeps its place whatever its status (the rule for every
 *              owner but the agents: docs/architecture.md, "Stability")
 *   attention  what needs the user comes first (`attentionTier`); the owner's widgets move
 *              among the places they hold, every other widget keeps its own. The agents'
 *              default since the user's playtest (`DEFAULT_ORDER`)
 *
 * A setting per owner (`agents` now; `app:<id>` is the same shape when apps get it), held by the
 * hub. The OS does the moving (its `arrange` input) and decides when: never while the user is on
 * a widget (`orderHeld` in packages/os).
 */
export const WIDGET_ORDERS = ["fixed", "attention"] as const;
export type WidgetOrder = (typeof WIDGET_ORDERS)[number];

/** The order per owner; an owner not named is `fixed`. */
export type OrderSettings = Readonly<Record<string, WidgetOrder>>;

/** The agents (owner `agents`, agents.ts) by attention, every other owner by arrival. */
export const DEFAULT_ORDER: OrderSettings = { agents: "attention" };

/**
 * What the attention order reads of a widget: its OS status, its root's mark and, when the root
 * has one, its `since` (ms; the time its state began, which the agents keep across a restart).
 */
export interface Ranked {
  id: string;
  status: Status;
  mark?: string;
  since?: number;
  /** A notice settled from the start (an answered ask): it ranks with the calm ones. */
  settled?: boolean;
}

/**
 * The tiers, most urgent first: an ask, news that went wrong (a notice with a cross: a failed
 * agent), other news (done), working, calm (with an answered ask: a notice settled from the
 * start, which goes back down as soon as it is answered). A notice that went quiet keeps its tier: nothing
 * moves without news, and a finished agent leaves the screen soon anyway.
 */
export function attentionTier(w: Ranked): number {
  switch (w.status) {
    case "needs-you":
      return 0;
    case "notice":
      if (w.settled) return 4;
      return w.mark === "cross" ? 1 : 2;
    case "working":
      return 3;
    case "calm":
      return 4;
  }
}

/**
 * The attention order of one owner's widgets. Within a tier:
 * - asks: the oldest first (by when it began asking: the widget's own `since` when it has one,
 *   so the order holds across a hub restart; else when the order first saw it in the tier), so
 *   a new ask queues below the one the user is on and the oldest stays at the top;
 * - news (failed, done): the newest first, so what just finished is the next thing to read;
 * - working and calm: as they are. Only a widget whose tier changed moves; working widgets never
 *   swap among themselves (a calmer screen than "most recently changed first": a working agent
 *   reports often, and nothing about that is news).
 * Ties keep the order they have (the sort is stable). Remembers per widget when it entered its
 * tier, so it is called with every change (also while the OS holds the order).
 */
export class AttentionOrder {
  private readonly entered = new Map<string, { tier: number; at: number }>();

  /** `widgets` in their current stack order; returns their ids in the attention order. */
  order(widgets: readonly Ranked[], now: number): string[] {
    const keyed = widgets.map((w) => {
      const tier = attentionTier(w);
      let e = this.entered.get(w.id);
      if (!e || e.tier !== tier) this.entered.set(w.id, (e = { tier, at: now }));
      // Asks oldest first, news newest first; `since` is in whole seconds, `at` breaks its ties.
      const sign = tier === 0 ? 1 : tier <= 2 ? -1 : 0;
      return { id: w.id, tier, since: sign * (w.since ?? e.at), at: sign * e.at };
    });
    return keyed
      .sort((a, b) => a.tier - b.tier || a.since - b.since || a.at - b.at)
      .map((w) => w.id);
  }

  /** The widget is gone. */
  forget(id: string) {
    this.entered.delete(id);
  }
}
