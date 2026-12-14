import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/os";
import { surfaceColors } from "../render/tokens.ts";
import { frameOf } from "./frame.ts";
import { hintRect, shelfHint } from "./shelf.ts";

const pane = (widget: string, surface: "black" | "grey" | "white", length: number) => ({
  widget,
  size: length === 240 ? ("full" as const) : ("half" as const),
  length,
  surface,
});

describe("the shelf's hint (ADR 0017)", () => {
  test("nothing below the screen: no hint", () => {
    const scene: Scene = {
      profile: "square-240",
      layout: "focus",
      panes: [pane("a", "grey", 240)],
    };
    expect(shelfHint(frameOf(scene))).toBeNull();
  });

  test("on the left edge, half-way down, in the quiet ink of the pane under it", () => {
    const scene: Scene = {
      profile: "square-240",
      layout: "focus",
      panes: [pane("a", "white", 240)],
      shelf: 2,
    };
    const hint = shelfHint(frameOf(scene))!;
    expect(hint).toEqual({
      ...hintRect(),
      color: surfaceColors("white").quiet,
    });
    expect(hint.x).toBeLessThan(12);
    expect(hint.y + hint.h / 2).toBe(120);
  });

  test("for widgets waiting for room too, and on the empty screen in black's ink", () => {
    const waiting: Scene = {
      profile: "square-240",
      layout: "stack",
      direction: "vertical",
      panes: [pane("a", "black", 119), pane("b", "grey", 119)],
      overflow: 1,
    };
    // The middle of the left edge is the second pane's (the first ends at 119, the gap at 120).
    expect(shelfHint(frameOf(waiting))?.color).toBe(surfaceColors("grey").quiet);
    const empty: Scene = {
      profile: "square-240",
      layout: "focus",
      panes: [],
      shelf: 1,
    };
    expect(shelfHint(frameOf(empty))?.color).toBe(surfaceColors("black").quiet);
  });
});
