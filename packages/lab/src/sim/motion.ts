import type { Scene } from "@openshrimp/os";
import { tokens, type WidgetSpec } from "@openshrimp/schema";
import { ease, frameOf, interpolate, transitionMs, type Frame } from "./frame.ts";

/**
 * What a view remembers between scenes so it can animate: the transition in progress and each
 * widget's content (with the spec before, while a change cross-fades). Pure: `follow` takes the
 * scene and specs a source shows now and returns the next memory (the same object when nothing
 * changed); `frameAt` and `layersAt` say what to draw at a time.
 */
export interface Motion {
  transition: Transition;
  content: Record<string, ContentEntry>;
}

export interface Transition {
  /** The scene it goes to, as JSON (to notice a new one). */
  key: string;
  from: Frame;
  to: Frame;
  /** Animation clock at its start (ms). */
  start: number;
  ms: number;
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
}

export function startMotion(
  scene: Scene,
  widgets: Record<string, WidgetSpec>,
  time: number,
): Motion {
  const to = frameOf(scene);
  const content: Record<string, ContentEntry> = {};
  for (const [id, spec] of Object.entries(widgets)) content[id] = { spec, since: -Infinity };
  return { transition: { key: JSON.stringify(scene), from: to, to, start: time, ms: 0 }, content };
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
  let { transition, content } = m;
  const key = JSON.stringify(scene);
  if (key !== transition.key) {
    const from = frameAt(transition, time);
    const to = frameOf(scene);
    transition = { key, from, to, start: time, ms: reducedMotion ? 0 : transitionMs(from, to) };
  }
  for (const [id, spec] of Object.entries(widgets)) {
    const e = content[id];
    if (e?.spec === spec) continue;
    content = content === m.content ? { ...content } : content;
    if (!e) content[id] = { spec, since: -Infinity };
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
  return transition === m.transition && content === m.content ? m : { transition, content };
}

/** The frame a transition draws at `time`. */
export function frameAt(tr: Transition, time: number): Frame {
  if (tr.ms <= 0 || time >= tr.start + tr.ms) return tr.to;
  return interpolate(tr.from, tr.to, Math.max(0, time - tr.start) / tr.ms, tr.ms);
}

/**
 * Each widget's content at `time`, cross-fading over `motion.durations.content`. With `hold`
 * (the content motions that move between two layouts), a change that came with a transition
 * (at or after its start) keeps its spec before until the transition ends too: the pane's move
 * then carries the change, and its old end stays what it was.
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
  for (const [id, e] of Object.entries(m.content)) {
    const t = ms <= 0 ? 1 : (time - e.since) / ms;
    const held =
      hold && !reducedMotion && tr.ms > 0 && e.since >= tr.start && time < tr.start + tr.ms;
    out.set(
      id,
      (t >= 1 && !held) || !e.previous
        ? { spec: e.spec, mix: 1 }
        : { spec: e.spec, previous: e.previous, mix: ease(Math.min(1, Math.max(0, t))) },
    );
  }
  return out;
}
