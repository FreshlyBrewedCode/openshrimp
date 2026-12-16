import { PANE_NAMES, profile, tokens, type PaneName, type SurfaceName } from "@openshrimp/schema";
import { SHELF_WIDGET, type Scene, type ScenePane } from "@openshrimp/protocol";
import {
  focusTarget,
  putAwayAs,
  shelfPeek,
  visible,
  type OsState,
  type WidgetEntry,
} from "./state.ts";

/**
 * The scene a state shows. Pure and cheap; the renderer animates between consecutive scenes by
 * widget id.
 *
 * Geometry on the 240 square: focus is one 240 pane. A stack splits the canvas into equal panes
 * (half, third, quarter) with the profile's pane gap between them. An accordion folds every
 * pane but the open one to a strip (34) and gives the open one the rest; its size class is the
 * largest that fits. An open ask is never left below `stack.askMin` (a third: its buttons show
 * down to there): the strips give way down to `stack.minStrip` (30) to make room, so in an
 * accordion of six the ask takes 80 and the strips 30 (round 5, R5bMixed). A peek is a strip
 * over the focused pane's edge. Focus with two or more widgets on screen carries the position
 * dots: the widgets left and right page through, by status, and which one is in view (#81).
 * `overflow` counts the widgets waiting for room, `shelf` those put away while alive (ADR 0017);
 * neither is drawn as a pane. `clearable` counts what the control centre's tile "Clear" takes
 * (#255): every widget on screen or waiting for room that is not an open question (`putAwayAs`).
 * The open shelf (#252) is `SHELF_WIDGET` alone full screen, on the
 * calm surface; it carries none of the counts (no hint is drawn on the shelf itself). Over it peeks
 * what rises over the screen underneath, else the most urgent open question there (`shelfPeek`):
 * a question never waits behind the shelf.
 */
export function sceneOf(s: OsState): Scene {
  const p = profile(s.profile);
  const canvas = p.canvas.height;
  const sizes = PANE_NAMES.map((name) => ({
    name,
    size: p.panes.find((x) => x.name === name)!.size,
  }));
  const strip = sizes.find((x) => x.name === "strip")!.size;
  const vis = visible(s);
  const surfaces = surfacesOf(vis);
  const parked = s.widgets.filter((w) => w.parked).length;
  const shelf = s.widgets.filter((w) => w.hidden !== undefined).length;
  const clearable = s.widgets.filter(
    (w) => w.hidden === undefined && putAwayAs(w) !== "spare",
  ).length;
  const base = {
    profile: s.profile,
    ...(parked > 0 ? { overflow: parked } : {}),
    ...(shelf > 0 ? { shelf } : {}),
    ...(clearable > 0 ? { clearable } : {}),
  };
  const pane = (w: WidgetEntry, size: PaneName, length: number): ScenePane => ({
    widget: w.id,
    size,
    length,
    surface: surfaces.get(w.id)!,
  });

  if (s.shelf) {
    const peeking = shelfPeek(s);
    return {
      profile: s.profile,
      layout: "focus",
      panes: [
        {
          widget: SHELF_WIDGET,
          size: "full",
          length: canvas,
          surface: tokens.calmAlternation[0] as SurfaceName,
        },
      ],
      ...(peeking
        ? {
            peek: {
              widget: peeking.id,
              edge: "bottom" as const,
              size: "strip" as const,
              length: strip,
              surface: surfaces.get(peeking.id)!,
            },
          }
        : {}),
    };
  }

  if (vis.length === 0) return { ...base, layout: "focus", panes: [] };

  const target = focusTarget(s);
  if (target) {
    const w = vis.find((x) => x.id === target)!;
    const peeking = s.peek ? vis.find((x) => x.id === s.peek!.widget) : undefined;
    return {
      ...base,
      layout: "focus",
      panes: [pane(w, "full", canvas)],
      ...(vis.length >= 2
        ? {
            dots: {
              at: vis.findIndex((x) => x.id === target),
              statuses: vis.map((x) => (x.status === "notice" && x.quiet ? "calm" : x.status)),
            },
          }
        : {}),
      ...(peeking
        ? {
            peek: {
              widget: peeking.id,
              edge: "bottom" as const,
              size: "strip" as const,
              length: strip,
              surface: surfaces.get(peeking.id)!,
            },
          }
        : {}),
    };
  }

  const n = vis.length;
  const free = canvas - (n - 1) * p.paneGap;
  if (s.open) {
    const open = vis.find((w) => w.id === s.open!.widget);
    const askMin = sizes.find((x) => x.name === p.stack.askMin)!.size;
    let stripLength = strip;
    let openLength = free - (n - 1) * strip;
    // An ask (also for the second its answer shows) keeps its buttons: the strips give way.
    if (open?.status === "needs-you" && openLength < askMin) {
      stripLength = Math.max(p.stack.minStrip, Math.floor((free - askMin) / (n - 1)));
      openLength = free - (n - 1) * stripLength;
    }
    const size = sizes.find((x) => x.size <= openLength)?.name ?? "strip";
    return {
      ...base,
      layout: "accordion",
      direction: "vertical",
      panes: vis.map((w) =>
        w.id === s.open!.widget
          ? { ...pane(w, size, openLength), open: true as const }
          : pane(w, "strip", stripLength),
      ),
    };
  }

  // Equal panes: full, half, third, quarter for 1–4 widgets; rounding spread from the top.
  const size = PANE_NAMES[n - 1]!;
  const each = Math.floor(free / n);
  const extra = free - each * n;
  return {
    ...base,
    layout: "stack",
    direction: s.direction,
    panes: vis.map((w, i) => pane(w, size, each + (i < extra ? 1 : 0))),
  };
}

/**
 * Surfaces by status (`tokens.statusSurfaces`), unless the widget asks for its own. Calm panes
 * alternate black and calm 2 so neighbours stay apart: a calm pane is black unless the pane
 * before it in the stack order is black. Computed over the whole stack order whatever the
 * layout, so a pane keeps its surface when it opens or grows to full screen. A quiet notice is
 * calm.
 */
function surfacesOf(vis: WidgetEntry[]): Map<string, SurfaceName> {
  const [first, second] = tokens.calmAlternation as [SurfaceName, SurfaceName];
  const out = new Map<string, SurfaceName>();
  let previous: SurfaceName | null = null;
  for (const w of vis) {
    const status = w.status === "notice" && w.quiet ? "calm" : w.status;
    const calm = w.surface === "calm" || (!w.surface && status === "calm");
    let surface: SurfaceName =
      w.surface && w.surface !== "calm" ? w.surface : tokens.statusSurfaces[status]!;
    if (calm) surface = previous === first ? second : first;
    out.set(w.id, surface);
    previous = surface;
  }
  return out;
}
