import { P, surfaceColors } from "../render/tokens.ts";
import type { Frame } from "./frame.ts";

/**
 * The shelf's hint (ADR 0017, design round 9's "a small hint"), as the device draws it
 * (`shrimp_core::display::push_shelf_hint`): while anything is below the screen (put away while
 * alive, or waiting for room), a short handle on the left edge, half-way down, the side the shelf
 * is pulled from. One opaque fill in the quiet ink of the pane under it, black where there is
 * none (the empty screen); never a number.
 */

const S = P.metrics.Shelf as Record<"hintWidth" | "hintHeight" | "hintInset", number>;
export const SHELF = S;

export interface HintDraw {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

/** The hint's rectangle at rest, in design units. */
export function hintRect() {
  return {
    x: S.hintInset,
    y: (P.canvas.height - S.hintHeight) / 2,
    w: S.hintWidth,
    h: S.hintHeight,
  };
}

/** The hint `frame` shows, or null when nothing is below the screen. */
export function shelfHint(frame: Frame): HintDraw | null {
  if (frame.overflow <= 0 && frame.shelf <= 0) return null;
  const r = hintRect();
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const under = [...frame.panes]
    .reverse()
    .find(
      (p) =>
        !p.peek &&
        cx >= p.rect.x &&
        cx < p.rect.x + p.rect.w &&
        cy >= p.rect.y &&
        cy < p.rect.y + p.rect.h,
    );
  return { ...r, color: surfaceColors(under?.surface ?? "black").quiet };
}
