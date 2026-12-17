import type { Scene } from "@openshrimp/os";
import { tokens, type WidgetSpec } from "@openshrimp/schema";
import { followDots, type DotsClock } from "./dots.ts";
import {
  ease,
  frameOf,
  interpolate,
  paneKey,
  transitionMs,
  type Frame,
  type FramePane,
} from "./frame.ts";

/**
 * What a view remembers between scenes so it can animate: the transition in progress and each
 * widget's content (with the spec before, while a change cross-fades). Pure: `follow` takes the
 * scene and specs a source shows now and returns the next memory (the same object when nothing
 * changed); `frameAt` and `layersAt` say what to draw at a time.
 */
export interface Motion {
  transition: Transition;
  content: Record<string, ContentEntry>;
  /** The position dots' clock (`dots.ts`), while the scene has dots. */
  dots?: DotsClock;
}

export interface Transition {
  /** The scene it goes to, as JSON (to notice a new one). */
  key: string;
  from: Frame;
  to: Frame;
  /** Animation clock at its start (ms). */
  start: number;
  ms: number;
  /**
   * It interrupted another transition (a new scene mid-move): when the first of that chain
   * started. Content changes that came with it are still carried by the move (`layersAt`).
   */
  chain?: number;
  /**
   * It interrupted another transition: what each pane showed at that moment (its frame pane
   * and its content), so its content moves on from that picture, not from a layout. By
   * `paneKey`.
   */
  drawn?: Record<string, Drawn>;
}

/** What a pane showed at one moment: enough to draw it again (`content.ts` `paneContent`). */
export interface Drawn {
  pane: FramePane;
  layer: ContentLayer;
}

export interface ContentEntry {
  spec: WidgetSpec;
  previous?: WidgetSpec;
  since: number;
}

/** What a pane's widget looks like now: its spec and, while it changes, the one before. */
export interface ContentLayer {
  spec: WidgetSpec;
  previous?: WidgetSpec;
  /** Cross-fade progress from `previous` to `spec` (eased, 0…1). */
  mix: number;
  /**
   * While a transition that interrupted another runs: what the pane showed when it began. Its
   * content moves from that picture (the morph's old end is that snapshot).
   */
  start?: Drawn;
}

export function startMotion(
  scene: Scene,
  widgets: Record<string, WidgetSpec>,
  time: number,
): Motion {
  const to = frameOf(scene);
  const content: Record<string, ContentEntry> = {};
  for (const [id, spec] of Object.entries(widgets)) content[id] = { spec, since: -Infinity };
  const dots = followDots(undefined, scene, time);
  return {
    transition: { key: JSON.stringify(scene), from: to, to, start: time, ms: 0 },
    content,
    ...(dots ? { dots } : {}),
  };
}

/**
 * The memory after the source shows `scene` and `widgets` at `time`. A new scene starts a
 * transition from wherever the panes are drawn now (also mid-way through another one); a
 * changed spec starts a content cross-fade. Specs of widgets that left are kept, so their
 * panes can still be drawn while they shrink away.
 */
export function follow(
  m: Motion,
  scene: Scene,
  widgets: Record<string, WidgetSpec>,
  time: number,
  reducedMotion = false,
): Motion {
  let { transition, content, dots } = m;
  // What was on screen just before: a widget that was not (on the shelf, waiting for room) has
  // nothing to change from, so new content arrives with its pane instead of cross-fading.
  const shown = new Set(frameAt(m.transition, time).panes.map((p) => p.widget));
  const key = JSON.stringify(scene);
  if (key !== transition.key) {
    dots = followDots(dots, scene, time);
    const from = frameAt(transition, time);
    const to = frameOf(scene);
    const ms = reducedMotion ? 0 : transitionMs(from, to);
    const moving = transition.ms > 0 && time < transition.start + transition.ms;
    transition = { key, from, to, start: time, ms };
    if (moving && ms > 0) {
      transition.chain = m.transition.chain ?? m.transition.start;
      transition.drawn = drawnAt(m, from, time);
    }
  }
  for (const [id, spec] of Object.entries(widgets)) {
    const e = content[id];
    if (e?.spec === spec) continue;
    content = content === m.content ? { ...content } : content;
    if (!e || !shown.has(id)) content[id] = { spec, since: -Infinity };
    else if (JSON.stringify(e.spec) === JSON.stringify(spec)) content[id] = { ...e, spec };
    else content[id] = { spec, previous: e.spec, since: time };
  }
  // Forget widgets that are gone from the specs and from the screen.
  const drawn = new Set(frameAt(transition, time).panes.map((p) => p.widget));
  for (const id of Object.keys(content)) {
    if (widgets[id] || drawn.has(id)) continue;
    content = content === m.content ? { ...content } : content;
    delete content[id];
  }
  return transition === m.transition && content === m.content
    ? m
    : { transition, content, ...(dots ? { dots } : {}) };
}

/**
 * What every pane of `frame` shows at `time` (a frame in motion), for the transition that
 * interrupts it. A pane that itself started from a snapshot keeps it, two levels deep: older
 * pictures are gone from the screen by then.
 */
function drawnAt(m: Motion, frame: Frame, time: number): Record<string, Drawn> {
  const layers = layersAt(m, time, false, true);
  const out: Record<string, Drawn> = {};
  for (const pane of frame.panes) {
    const layer = layers.get(paneKey(pane));
    if (!layer) continue;
    const start = layer.start && cutTo(layer.start, 1);
    out[paneKey(pane)] = { pane, layer: start ? { ...layer, start } : layer };
  }
  return out;
}

/** `d` with the pictures it started from, at most `deep` of them. */
function cutTo(d: Drawn, deep: number): Drawn {
  const { start, ...layer } = d.layer;
  if (start && deep > 0) return { ...d, layer: { ...layer, start: cutTo(start, deep - 1) } };
  return { ...d, layer };
}

/** The frame a transition draws at `time`. */
export function frameAt(tr: Transition, time: number): Frame {
  if (tr.ms <= 0 || time >= tr.start + tr.ms) return tr.to;
  return interpolate(tr.from, tr.to, Math.max(0, time - tr.start) / tr.ms, tr.ms);
}

/**
 * Each pane's content at `time` (by `paneKey`: a widget's pane and its peek), cross-fading over `motion.durations.content`. With `hold`
 * (the content motions that move between two layouts), a change that came with a transition
 * (at or after its start, or the start of the transitions it interrupted) keeps its spec before
 * until the transition ends too: the pane's move then carries the change, and its old end stays
 * what it was.
 */
export function layersAt(
  m: Motion,
  time: number,
  reducedMotion = false,
  hold = false,
): Map<string, ContentLayer> {
  const ms = reducedMotion ? 0 : tokens.motion.durations.content;
  const tr = m.transition;
  const out = new Map<string, ContentLayer>();
  const keys = (f: Frame) => new Set(f.panes.map(paneKey));
  const [before, here] = [keys(tr.from), keys(frameAt(tr, time))];
  for (const [id, e] of Object.entries(m.content)) {
    const t = ms <= 0 ? 1 : (time - e.since) / ms;
    const held =
      hold &&
      !reducedMotion &&
      tr.ms > 0 &&
      e.since >= (tr.chain ?? tr.start) &&
      time < tr.start + tr.ms;
    const layer: ContentLayer =
      (t >= 1 && !held) || !e.previous
        ? { spec: e.spec, mix: 1 }
        : { spec: e.spec, previous: e.previous, mix: ease(Math.min(1, Math.max(0, t))) };
    const peek = `${id}~peek`;
    const from = hold && !reducedMotion && time < tr.start + tr.ms ? tr.drawn : undefined;
    // One that becomes the other starts from the only one there was.
    for (const [key, other] of [
      [id, peek],
      [peek, id],
    ] as const) {
      const was = from?.[key];
      const start = was ?? from?.[other];
      // A pane or peek that comes beside the other one has nothing to change from: it shows the
      // new spec at once, and goes on doing so when its move is interrupted.
      const fresh = was
        ? !was.layer.previous && was.layer.spec === e.spec
        : here.has(key) && here.has(other) && !before.has(key);
      const shows: ContentLayer = fresh ? { spec: e.spec, mix: 1 } : layer;
      out.set(key, start ? { ...shows, start } : shows);
    }
  }
  return out;
}
