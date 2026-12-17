import { describe, expect, test } from "bun:test";
import { nextDeadline } from "@openshrimp/os";
import { scenarios, tokens, validateScenario, type Scenario } from "@openshrimp/schema";
import type { Draw } from "../render/draw.ts";
import type { ContentMotion, Item } from "../render/interpolate.ts";
import { estimateMeasure } from "../render/measure.ts";
import { paneContent, progressOf } from "./content.ts";
import { backgroundOf, ease, paneKey, type FramePane } from "./frame.ts";
import { follow, frameAt, layersAt, startMotion, type Motion } from "./motion.ts";
import { advance, clockOf, sceneNow, startPlayback, type Playback } from "./playback.ts";

/**
 * Every transition of every scenario, swept: what the screen shows must never jump where a
 * move starts or ends. Where a scene changes, the first frame of the new transition is the
 * frame the screen showed (at rest, or mid-move when it interrupts one), element for element;
 * where a move, a surface fade or a content fade ends, its last frame is the rest frame. This
 * is the check behind "a focus widget replacing another jumps a few pixels at both ends".
 */

const measure = estimateMeasure;
const MODES: ContentMotion[] = ["morph", "fade"];
/** How far apart two pictures may be: in design units (and colour channels 0…1), in opacity. */
interface Tol {
  geo: number;
  alpha: number;
}
/** The same instant drawn two ways (rest and k = 0, before and after an interruption). */
const SAME: Tol = { geo: 1e-6, alpha: 1e-6 };
/** A hair (0.1 µs) before a move ends. */
const NEAR: Tol = { geo: 0.01, alpha: 0.01 };
/**
 * One frame (1/30 s) into a move or before its end. The easing is nearly flat there: the
 * fastest clock (content, 640 ms) moves k by 0.0023 in that frame, so nothing that travels at
 * most twice the screen (480 units) moves by more than 1.1 units. A jump (content shifting
 * away from a rounded edge: 6 units) is far above it.
 */
const FRAME_MS = 1000 / 30;
const FRAME: Tol = { geo: 2, alpha: 0.05 };
const SIDE = 240;

/** One visible thing on the screen, in screen coordinates, as the eye sees it. */
interface Seen {
  /** Pane and draw key; a version that fades out of a cross-fade is the same thing here. */
  id: string;
  /** Pane and item key: each version of a cross-fade on its own. */
  item: string;
  geometry: number[];
  look: string;
  opacity: number;
}

const r = (v: number) => Math.round(v * 1e6) / 1e6;
/** A `#rrggbb` colour as three 0…1 channels (none: -1s). */
const rgb = (c: string | undefined) =>
  [1, 3, 5].map((i) => (c ? parseInt(c.slice(i, i + 2), 16) / 255 : -1));

/** Where an item shows: text scaled about its origin, shapes as they are; colours as numbers. */
function seen(it: Item, dx: number, dy: number, opacity: number, pane: string): Seen {
  const d: Draw = it.draw;
  const id = `${pane}/${it.key.replace(/~.*$/, "")}`;
  const item = `${pane}/${it.key}`;
  const s = it.scale;
  const o = it.origin ?? { x: 0, y: 0 };
  const at = (x: number, y: number) => [dx + o.x + s * (x - o.x), dy + o.y + s * (y - o.y)];
  switch (d.kind) {
    case "text": {
      // The ink (the widest line, placed by its alignment), not the layout's text box.
      const runs = d.lines.flat();
      const size = runs[0]?.size ?? 0;
      const w = Math.max(
        0,
        ...d.lines.map((l) =>
          l.reduce((sum, r) => sum + measure(r.text, r.size, r.weight, r.letterSpacing), 0),
        ),
      );
      const x =
        d.align === "left" ? d.x : d.align === "right" ? d.x + d.w - w : d.x + (d.w - w) / 2;
      return {
        id,
        item,
        geometry: [
          ...at(x, d.y),
          w * s,
          d.lineHeight * s,
          size * s,
          ...runs.flatMap((r) => rgb(r.color)),
        ],
        look: `text ${d.align} ${d.lines.map((l) => l.map((r) => `${r.text}@${r.weight}`).join("")).join("|")}`,
        opacity,
      };
    }
    case "rect":
      return {
        id,
        item,
        geometry: [
          dx + d.x,
          dy + d.y,
          d.w,
          d.h,
          d.r,
          d.rotate ?? 0,
          d.stroke ? (d.strokeWidth ?? 1) : 0,
          ...rgb(d.fill),
          ...rgb(d.stroke),
        ],
        look: `rect ${d.fill ? "fill" : ""} ${d.stroke ? "stroke" : ""}`,
        opacity,
      };
    case "glyph": {
      const roles = Object.keys(d.colors).sort();
      return {
        id,
        item,
        geometry: [
          dx + d.x,
          dy + d.y,
          d.w,
          d.h,
          d.rotate ?? 0,
          ...roles.flatMap((k) => rgb(d.colors[k])),
        ],
        look: `glyph ${d.glyph} ${roles.join(",")}`,
        opacity,
      };
    }
    case "qr":
      return {
        id,
        item,
        geometry: [dx + d.x, dy + d.y, d.size, ...rgb(d.color)],
        look: "qr",
        opacity,
      };
    case "gauge":
      return {
        id,
        item,
        geometry: [dx, dy, d.value, d.stroke, d.radius, ...rgb(d.track), ...rgb(d.fill)],
        look: "gauge",
        opacity,
      };
  }
}

/**
 * What the screen shows at `time`: the panes and every item, as `SceneView` draws them. With
 * `progress`, each pane's progress (the move's eased `k`, or an in-place change's) is noted in
 * it by pane: what positions follow.
 */
function picture(
  m: Motion,
  time: number,
  now: number,
  mode: ContentMotion,
  progress?: Map<string, number>,
): Seen[] {
  const frame = frameAt(m.transition, time);
  const layers = layersAt(m, time, false, mode !== "snap");
  const out: Seen[] = [];
  // Under another pane whole, but for what one frame uncovers (the shelf slides over panes that
  // stand still, and what it brings back grows over them, #328).
  const covered = (p: FramePane) =>
    frame.panes.slice(frame.panes.indexOf(p) + 1).some(({ rect: q, opacity }) => {
      const { x, y, w, h } = p.rect;
      const within = (a: number, b: number, c: number, d: number) =>
        Math.max(0, a) > c - FRAME.geo && Math.min(SIDE, b) < d + FRAME.geo;
      return opacity === 1 && within(x, x + w, q.x, q.x + q.w) && within(y, y + h, q.y, q.y + q.h);
    });
  const visible = (p: FramePane) => {
    const { x, y, w, h } = p.rect;
    if (w < 0.5 || h < 0.5) return false;
    // Off the screen (a peek about to rise), or less than half a unit of it: not seen.
    const seenW = Math.min(SIDE, x + w) - Math.max(0, x);
    const seenH = Math.min(SIDE, y + h) - Math.max(0, y);
    if (seenW < 0.5 || seenH < 0.5) return false;
    return !covered(p);
  };
  const panes = frame.panes.filter(visible);
  for (const p of panes) {
    const key = paneKey(p);
    const layer = layers.get(key);
    const { x, y, w, h } = p.rect;
    if (!layer) continue;
    // A question's pane under the shelf and its peek over it are two things while both show.
    const twin = p.peek && panes.some((q) => q !== p && q.widget === p.widget);
    const name = twin ? key : p.widget;
    out.push({
      id: `${name}#pane`,
      item: `${key}#pane`,
      // The surface as it shows: mid-fade, the mix of the two.
      geometry: [x, y, w, h, ...rgb(backgroundOf(p))],
      look: "pane",
      opacity: p.opacity,
    });
    if (progress) {
      const tr = m.transition;
      const t = tr.ms > 0 ? Math.min(1, Math.max(0, (time - tr.start) / tr.ms)) : 1;
      const moving = tr.ms > 0 && time < tr.start + tr.ms;
      progress.set(key, progressOf(p, layer) ?? (moving ? ease(t) : 1));
    }
    const content = paneContent(p, layer, now, mode, measure);
    const o = p.opacity * (p.content ?? 1);
    for (const it of content.items) {
      if (it.opacity * o <= 1e-9) continue;
      out.push({ ...seen(it, x, y, it.opacity * o, name), item: `${key}/${it.key}` });
    }
  }
  return out.sort((a, b) => (a.id + a.look < b.id + b.look ? -1 : 1));
}

/** The differences between two pictures (empty: the same to `tol`). */
function differences(a: Seen[], b: Seen[], tol: Tol): string[] {
  const out: string[] = [];
  const by = (list: Seen[]) => {
    const m = new Map<string, Seen[]>();
    for (const s of list) m.set(s.id, [...(m.get(s.id) ?? []), s]);
    return m;
  };
  const ma = by(a);
  const mb = by(b);
  for (const id of new Set([...ma.keys(), ...mb.keys()])) {
    const xa = ma.get(id) ?? [];
    const xb = mb.get(id) ?? [];
    const visible = (xs: Seen[]) => xs.filter((s) => s.opacity > tol.alpha);
    const va = visible(xa);
    const vb = visible(xb);
    if (va.length !== vb.length) {
      out.push(`${id}: ${va.length} vs ${vb.length} shown`);
      continue;
    }
    for (let i = 0; i < va.length; i++) {
      const sa = va[i]!;
      const sb = vb[i]!;
      if (sa.look !== sb.look) out.push(`${id}: ${sa.look} vs ${sb.look}`);
      if (Math.abs(sa.opacity - sb.opacity) > tol.alpha)
        out.push(`${id}: opacity ${r(sa.opacity)} vs ${r(sb.opacity)}`);
      const far = sa.geometry.some((v, j) => Math.abs(v - sb.geometry[j]!) > tol.geo);
      if (far) out.push(`${id}: [${sa.geometry.map(r)}] vs [${sb.geometry.map(r)}]`);
    }
  }
  return out;
}

const scenario = (id: string): Scenario => validateScenario(scenarios[id]).scenario!;

/** The times a scenario's scene or widgets change: its steps and the OS's own deadlines. */
function* events(s: Scenario): Generator<Playback> {
  let pb = startPlayback(s);
  const steps = s.timeline;
  for (;;) {
    const step = steps[pb.next];
    const deadline = nextDeadline(pb.state);
    const times = [step?.at, deadline !== null && deadline > pb.t ? deadline : undefined].filter(
      (t): t is number => t !== undefined,
    );
    if (times.length === 0) return;
    pb = advance(pb, Math.min(...times));
    yield pb;
  }
}

/**
 * Where something ends inside a motion: the move, its surface fade, content fades. `rest`: the
 * screen stands still from there (nothing else is still moving), so the frame before must be
 * one frame of eased motion away from it.
 */
function boundaries(m: Motion): { t: number; rest: boolean }[] {
  const tr = m.transition;
  const ends: number[] = [];
  if (tr.ms > 0) ends.push(tr.start + tr.ms, tr.start + tokens.motion.durations.surface);
  for (const e of Object.values(m.content))
    if (e.previous) ends.push(e.since + tokens.motion.durations.content);
  const last = Math.max(...ends);
  return ends.map((t) => ({ t, rest: t === last }));
}

/**
 * Every frame (1/30 s) from `from` to `to`: no element jumps. A matched element moves on a
 * straight line in its pane's progress (k), a text nearly so (it scales about a moving
 * anchor); so from two frames the next is predicted, and an element more than a unit off the
 * prediction jumped (content re-laid out for other corners: 6 units). Each version of a
 * cross-fade is followed on its own; nearly invisible ones and colours are left out.
 */
function smoothness(m: Motion, from: number, to: number, clock: number, mode: ContentMotion) {
  const out: string[] = [];
  const times: number[] = [];
  for (let t = from; t < to; t += FRAME_MS) times.push(t);
  times.push(to);
  const frames = times.map((t) => {
    const k = new Map<string, number>();
    const pic = picture(m, t, clock, mode, k);
    const by = new Map<string, Seen[]>();
    for (const x of pic) by.set(x.item, [...(by.get(x.item) ?? []), x]);
    return { t, k, by };
  });
  for (let i = 2; i < frames.length; i++) {
    const [f0, f1, f2] = [frames[i - 2]!, frames[i - 1]!, frames[i]!];
    for (const [id, [s2, ...more]] of f2.by) {
      const pane = id.replace(/[#/].*$/, "");
      const s0 = f0.by.get(id);
      const s1 = f1.by.get(id);
      if (!s2 || more.length || s0?.length !== 1 || s1?.length !== 1) continue;
      if (Math.min(s0[0]!.opacity, s1[0]!.opacity, s2.opacity) < 0.05) continue;
      const k0 = f0.k.get(pane);
      const k1 = f1.k.get(pane);
      const k2 = f2.k.get(pane);
      if (k0 === undefined || k1 === undefined || k2 === undefined) continue;
      for (let j = 0; j < 4; j++) {
        const p0 = s0[0]!.geometry[j]!;
        const p1 = s1[0]!.geometry[j]!;
        const p2 = s2.geometry[j]!;
        const dk = k1 - k0;
        const predicted = Math.abs(dk) < 1e-9 ? p1 : p1 + ((p1 - p0) * (k2 - k1)) / dk;
        if (Math.abs(p2 - predicted) > 1)
          out.push(
            `${id} at ${r(f2.t)}: [${j}] ${r(p0)}, ${r(p1)}, ${r(p2)} (k ${r(k0)}, ${r(k1)}, ${r(k2)})`,
          );
      }
    }
  }
  return out;
}

interface Failure {
  scenario: string;
  mode: ContentMotion;
  at: string;
  diff: string[];
}

/**
 * Plays a scenario through a view's memory as `SceneView` does, checking every start and end.
 * With `interrupt`, a scene that arrives mid-move is also sent back to the one before at 40 %
 * of the move, so every transition is checked starting from a picture in motion too.
 */
function sweep(id: string, mode: ContentMotion, interrupt: boolean, smooth = false): Failure[] {
  const s = scenario(id);
  const fails: Failure[] = [];
  let pb = startPlayback(s);
  let m = startMotion(sceneNow(pb), pb.widgets, 0);
  const check = (at: string, a: Seen[], b: Seen[], tol: Tol) => {
    const diff = differences(a, b, tol);
    if (diff.length) fails.push({ scenario: id, mode, at, diff: diff.slice(0, 6) });
  };
  const ends = (since: number, until: number) => {
    for (const { t, rest } of boundaries(m)) {
      if (t <= since || t >= until) continue;
      const now = clockOf({ ...pb, t });
      const at = picture(m, t, now, mode);
      check(`end ${t}`, picture(m, t - 1e-4, now, mode), at, NEAR);
      if (rest) check(`last frame before ${t}`, picture(m, t - FRAME_MS, now, mode), at, FRAME);
    }
  };
  const list = [...events(s)];
  for (let i = 0; i < list.length; i++) {
    const next = list[i]!;
    const T = next.t;
    const now = clockOf(next);
    const n = follow(m, sceneNow(next), next.widgets, T);
    if (n !== m) {
      const before = picture(m, T, now, mode);
      check(`start ${T}`, before, picture(n, T, now, mode), SAME);
      // The first frame drawn after it: rest is the frame before.
      if (m.transition.ms === 0 || T >= m.transition.start + m.transition.ms)
        check(`first frame after ${T}`, before, picture(n, T + FRAME_MS, now, mode), FRAME);
      if (interrupt && n.transition !== m.transition && n.transition.ms > 0) {
        const mid = T + n.transition.ms * 0.4;
        // The scene goes back; the specs stay (a content change has its own clock).
        const back = follow(n, sceneNow(pb), next.widgets, mid);
        const nowMid = clockOf({ ...next, t: mid });
        check(
          `interrupted ${mid}`,
          picture(n, mid, nowMid, mode),
          picture(back, mid, nowMid, mode),
          SAME,
        );
        // ... and its way back ends at rest.
        const end = back.transition.start + back.transition.ms;
        check(
          `interrupted end ${end}`,
          picture(back, end - 1e-4, nowMid, mode),
          picture(back, end, nowMid, mode),
          NEAR,
        );
      }
    }
    const changed = n !== m;
    m = n;
    pb = next;
    const until = list[i + 1]?.t ?? Infinity;
    if (smooth && changed) {
      const last = Math.min(until, Math.max(T, ...boundaries(n).map((b) => b.t)));
      const diff = smoothness(n, T, last, now, mode);
      if (diff.length)
        fails.push({ scenario: id, mode, at: `moving from ${T}`, diff: diff.slice(0, 6) });
    }
    ends(T, until);
  }
  return fails;
}

describe("every transition starts and ends where the screen is", () => {
  for (const id of Object.keys(scenarios))
    for (const mode of MODES)
      test(`${id}, ${mode}`, () => {
        expect(sweep(id, mode, false)).toEqual([]);
      });
});

describe("a scene that interrupts a move starts from the picture in motion", () => {
  for (const id of Object.keys(scenarios))
    for (const mode of MODES)
      test(`${id}, ${mode}`, () => {
        expect(sweep(id, mode, true)).toEqual([]);
      });
});

describe("nothing jumps while a pane moves, frame by frame", () => {
  for (const id of Object.keys(scenarios))
    for (const mode of MODES)
      test(`${id}, ${mode}`, () => {
        expect(sweep(id, mode, false, true)).toEqual([]);
      });
});
