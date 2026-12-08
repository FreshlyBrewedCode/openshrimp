import { compile } from "@openshrimp/hub";
import {
  createState,
  nextDeadline,
  reduce,
  sceneOf,
  toInput,
  type OsState,
  type Scene,
} from "@openshrimp/os";
import {
  applyStep,
  resolveWidget,
  scenarios,
  validateScenario,
  type ElementType,
  type LiveWidgets,
  type Scenario,
} from "@openshrimp/schema";
import { renderable } from "./device/renderable.ts";
import { withAnswer, type Answer } from "./render/answered.ts";
import type { Draw } from "./render/draw.ts";
import { layoutWidget } from "./render/layout.ts";
import { estimateMeasure } from "./render/measure.ts";
import { cornersOf, frameOf, interpolate, transitionMs, type Frame } from "./sim/frame.ts";

/**
 * Fixtures for the Rust core (`crates/shrimp-core/tests/fixtures/`): every shared scenario
 * played through the OS, its widgets compiled for the elements the core draws, and what the
 * lab makes of each scene (frames, pane layouts with the estimate measure, frames in motion).
 * The core's tests lay the same widgets out and compare, so the two renderers stay in step.
 * `bun run core:fixtures` writes them; a test fails when they are stale.
 */

/** The elements the core draws (`DRAWN` in `crates/shrimp-core/src/widget.rs`). */
export const CORE_ELEMENTS: ReadonlySet<ElementType> = new Set<ElementType>([
  "Label",
  "Value",
  "Detail",
  "Bar",
  "Choice",
  "Shrimp",
  "Result",
]);

/** Where the fixtures go, from the repository root. */
export const CORE_FIXTURES_DIR = "crates/shrimp-core/tests/fixtures";

/** Progress points of each transition the fixtures record. */
const TS = [0.25, 0.5, 0.75];

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const hexOrNull = (c: string | undefined) => c ?? null;

function drawsOf(draws: Draw[]): unknown[] {
  const out: unknown[] = [];
  for (const d of draws) {
    switch (d.kind) {
      case "text":
        d.lines.forEach((line, i) => {
          const w = line.reduce(
            (s, r) => s + estimateMeasure(r.text, r.size, r.weight, r.letterSpacing),
            0,
          );
          const a = d.align === "left" ? 0 : d.align === "center" ? 0.5 : 1;
          const r = line[0]!;
          out.push({
            key: `${d.key}@${i}`,
            kind: "text",
            x: r3(d.x + (d.w - w) * a),
            y: r3(d.y + i * d.lineHeight),
            w: r3(w),
            lh: r3(d.lineHeight),
            size: r.size,
            color: r.color,
            text: line.map((x) => x.text).join(""),
          });
        });
        break;
      case "rect":
        out.push({
          key: d.key,
          kind: "rect",
          x: r3(d.x),
          y: r3(d.y),
          w: r3(d.w),
          h: r3(d.h),
          r: r3(d.r),
          fill: hexOrNull(d.fill),
          stroke: hexOrNull(d.stroke),
        });
        break;
      case "glyph":
        out.push({
          key: d.key,
          kind: "glyph",
          glyph: d.glyph,
          x: r3(d.x),
          y: r3(d.y),
          w: r3(d.w),
          h: r3(d.h),
          colors: Object.values(d.colors),
        });
        break;
      default:
        out.push({ key: d.key, kind: d.kind });
    }
  }
  return out;
}

function framePanes(f: Frame): unknown[] {
  const rect = (r: { x: number; y: number; w: number; h: number }) => [r.x, r.y, r.w, r.h].map(r3);
  return f.panes.map((p) => ({
    widget: p.widget,
    rect: rect(p.rect),
    surface: p.surface,
    from: p.from ?? null,
    mix: r3(p.mix),
    opacity: r3(p.opacity),
    content: r3(p.content ?? 1),
    layout: p.layout ? [r3(p.layout.w), r3(p.layout.h)] : null,
    corners: p.corners ? [p.corners.tl, p.corners.tr, p.corners.br, p.corners.bl] : null,
    peek: p.peek ?? null,
  }));
}

interface Played {
  at: number;
  scene: Scene;
  live: LiveWidgets;
  /** The answer the device shows on a widget's Choice (`WidgetEntry.answered`). */
  answers: Record<string, Answer>;
}

/**
 * The specs of exactly the widgets the OS holds: one it still shows after a dismissal (an
 * answered ask, for its "got it") keeps its spec from `before` (`held` in `sim/playback.ts`).
 */
function held(live: LiveWidgets, before: LiveWidgets, state: OsState): LiveWidgets {
  const ids = new Set(state.widgets.map((w) => w.id));
  const out: LiveWidgets = {};
  for (const id of ids) {
    const spec = live[id] ?? before[id];
    if (spec) out[id] = spec;
  }
  return out;
}

function answersOf(state: OsState): Record<string, Answer> {
  const out: Record<string, Answer> = {};
  for (const w of state.widgets)
    if (w.answered) out[w.id] = { element: w.answered.element, value: w.answered.value };
  return out;
}

/** `playScenario`, keeping the live widgets and answers of each scene. */
function play(scenario: Scenario): Played[] {
  const hint = scenario.sceneHint;
  let state = createState({
    profile: scenario.profile,
    direction: hint?.direction,
    focus: hint?.layout === "focus" ? hint.focus : undefined,
  });
  let live: LiveWidgets = {};
  const out: Played[] = [];
  for (const step of scenario.timeline) {
    for (let d = nextDeadline(state); d !== null && d < step.at; d = nextDeadline(state)) {
      state = reduce(state, { type: "tick" }, d);
      live = held(live, live, state);
      out.push({ at: d, scene: sceneOf(state), live, answers: answersOf(state) });
    }
    const before = live;
    live = applyStep(live, step, scenario);
    state = reduce(state, toInput(step, live), step.at);
    live = held(live, before, state);
    out.push({ at: step.at, scene: sceneOf(state), live, answers: answersOf(state) });
  }
  return out;
}

function fixture(scenario: Scenario): unknown {
  const start = Date.parse(scenario.start);
  const played = play(scenario);
  const scenes = played.map(({ at, scene, live, answers }) => {
    const now = start + at;
    const defines: Record<string, unknown> = {};
    const frame = frameOf(scene);
    const panes = frame.panes.map((p) => {
      const spec = live[p.widget]!;
      const compiled = compile(spec, spec.state ?? {}, CORE_ELEMENTS);
      defines[p.widget] = { t: "define", id: p.widget, rev: 0, ...compiled };
      const size = { w: p.rect.w, h: p.rect.h };
      const corners = cornersOf(p.rect);
      const answer = answers[p.widget];
      const drawn = withAnswer(renderable(compiled), answer);
      const l = layoutWidget(resolveWidget(drawn, now), size, {
        measure: estimateMeasure,
        corners,
        surface: p.surface,
      });
      return {
        widget: p.widget,
        size: [r3(size.w), r3(size.h)],
        corners: [corners.tl, corners.tr, corners.br, corners.bl],
        surface: p.surface,
        chosen: answer?.value ?? null,
        step: l.step,
        arrangement: l.arrangement,
        shown: l.shown.map((s) => `${s.key}:${s.type}:${s.form}`),
        draws: drawsOf(l.draws),
      };
    });
    return { at, now, scene, defines, frame: framePanes(frame), panes };
  });
  const transitions = played.slice(1).map((cur, i) => {
    const a = frameOf(played[i]!.scene);
    const b = frameOf(cur.scene);
    const ms = transitionMs(a, b);
    return {
      from: i,
      to: i + 1,
      ms,
      frames: TS.map((t) => ({ t, panes: framePanes(interpolate(a, b, t, ms)) })),
    };
  });
  return { id: scenario.id, start, scenes, transitions };
}

/** The fixture files by name: one per scenario. */
export function coreFixtures(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [id, raw] of Object.entries(scenarios)) {
    const v = validateScenario(raw);
    if (!v.ok || !v.scenario) throw new Error(`scenario ${id} does not validate`);
    files[`${id}.json`] = JSON.stringify(fixture(v.scenario)) + "\n";
  }
  return files;
}
