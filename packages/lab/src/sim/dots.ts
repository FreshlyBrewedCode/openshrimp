import type { Scene, SceneDots } from "@openshrimp/os";
import type { SurfaceName } from "@openshrimp/schema";
import { P, surfaceColors } from "../render/tokens.ts";
import type { Frame } from "./frame.ts";

/**
 * The position dots (#81, board `Cc2eDots`), as the device draws them (`shrimp_core::dots`):
 * in focus with two or more widgets, a column on the right edge, the one in view the long mark.
 * `brief` (the default): all of them for `briefMs` after a move, on arriving in focus (and on
 * the device after a wake), then they shrink to nothing in `leaveMs` and only the asks stay;
 * `always`; `off`. Pure, so the simulator's frame stepping replays them.
 */

export type DotsMode = "brief" | "always" | "off";

const D = P.metrics.Dots as Record<
  "size" | "long" | "gap" | "inset" | "max" | "briefMs" | "leaveMs",
  number
>;
export const DOTS = D;

/** The dots' clock: the scene's dots, the widget in view, when all of them began to show. */
export interface DotsClock {
  dots: SceneDots;
  key: string;
  since: number;
}

/**
 * The clock after `scene` arrives at `time`: a move (another widget in view) and arriving in
 * focus start the brief; the same widget in view (an ask elsewhere) keeps it.
 */
export function followDots(
  clock: DotsClock | undefined,
  scene: Scene,
  time: number,
): DotsClock | undefined {
  const key = scene.panes[0]?.widget;
  if (!scene.dots || key === undefined) return undefined;
  return { dots: scene.dots, key, since: clock?.key === key ? clock.since : time };
}

/** How much of dot `i` shows at `time` (0 hidden … 1 whole). */
export function dotScale(clock: DotsClock, i: number, mode: DotsMode, time: number): number {
  const here = i === clock.dots.at;
  const asks = clock.dots.statuses[i] === "needs-you";
  if (mode === "off") return 0;
  if (mode === "always" || (asks && !here)) return 1;
  const t = time - clock.since;
  if (t < D.briefMs) return 1;
  if (t < D.briefMs + D.leaveMs) return 1 - (t - D.briefMs) / D.leaveMs;
  return 0;
}

/** Each dot's rectangle at full size (design units), top to bottom. */
export function dotRects(d: SceneDots): { x: number; y: number; w: number; h: number }[] {
  const n = Math.min(d.statuses.length, D.max);
  const height = (i: number) => (i === d.at ? D.long : D.size);
  let total = D.gap * (Math.max(n, 1) - 1);
  for (let i = 0; i < n; i++) total += height(i);
  const x = P.canvas.width - D.inset - D.size / 2;
  let y = (P.canvas.height - total) / 2;
  const out = [];
  for (let i = 0; i < n; i++) {
    const h = height(i);
    out.push({ x, y, w: D.size, h });
    y += h + D.gap;
  }
  return out;
}

/** Dot `i`'s colour on `surface`: the one in view and news in text, an ask in accent. */
export function dotColor(d: SceneDots, i: number, surface: SurfaceName): string {
  const c = surfaceColors(surface);
  if (i === d.at) return c.text;
  const s = d.statuses[i];
  return s === "needs-you" ? c.accent : s === "notice" ? c.text : c.quiet;
}

/** The surface under the middle of the column in `frame` (black where no pane is). */
export function surfaceUnder(frame: Frame): SurfaceName {
  const x = P.canvas.width - D.inset;
  const y = P.canvas.height / 2;
  const p = [...frame.panes]
    .reverse()
    .find(
      (p) =>
        !p.peek &&
        x >= p.rect.x &&
        x < p.rect.x + p.rect.w &&
        y >= p.rect.y &&
        y < p.rect.y + p.rect.h,
    );
  return p?.surface ?? "black";
}

/** What the screen draws: each dot's place, size and colour at `time` (hidden ones left out). */
export interface DotDraw {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

export function dotsAt(
  clock: DotsClock | undefined,
  frame: Frame,
  time: number,
  mode: DotsMode = "brief",
): DotDraw[] {
  if (!clock) return [];
  const surface = surfaceUnder(frame);
  return dotRects(clock.dots).flatMap((r, i) => {
    const s = dotScale(clock, i, mode, time);
    if (s <= 0) return [];
    const w = r.w * s;
    const h = r.h * s;
    return [
      {
        x: r.x + (r.w - w) / 2,
        y: r.y + (r.h - h) / 2,
        w,
        h,
        color: dotColor(clock.dots, i, surface),
      },
    ];
  });
}
