import { metric, P } from "./tokens.ts";

export const PAGE_ROWS = metric("List", "rows", "full");
export const ROW_HEIGHT = metric("Touch", "target");
export const ROW_TOP =
  P.canvas.height - metric("Pane", "paddingY", "half") - PAGE_ROWS * ROW_HEIGHT;

export interface Checklist {
  first: number;
  feedback?: [string, string];
}

/** The dot and its words share the slot. The next slot owns the boundary. */
export function rowSlot(x: number, y: number): number | null {
  const i = Math.floor((y - ROW_TOP) / ROW_HEIGHT);
  return x >= P.padding.x && x < P.canvas.width - P.padding.x && i >= 0 && i < PAGE_ROWS ? i : null;
}
