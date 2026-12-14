// The hold of left (round 9, #251): the same rules as the core's `shrimp_core::shelf` and
// `shrimp_core::press` (`shelf.rs`, `press.rs` tests use the same cases).
import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/os";
import type { Status, WidgetSpec } from "@openshrimp/schema";
import { frameOf } from "./frame.ts";
import {
  holdView,
  leftHold,
  lookedAt,
  markGlyphOf,
  markWordOf,
  MARK_MS,
  putAwayOf,
  releaseOf,
  SHELF_MS,
  shelfAt,
  SIDE_MS,
  type Hold,
} from "./hold.ts";

const spec = (status: Status, items?: Status[]): WidgetSpec =>
  ({
    root: "root",
    elements: {
      root: {
        type: "Widget",
        props: { status, kind: "agent" },
        children: items ? ["label", "grid"] : ["label"],
      },
      label: { type: "Label", props: { text: "api" } },
      ...(items
        ? {
            grid: {
              type: "Entities",
              props: {
                items: items.map((s, i) => ({
                  id: `a${i}`,
                  name: `a${i}`,
                  headline: "h",
                  status: s,
                })),
              },
            },
          }
        : {}),
    },
  }) as unknown as WidgetSpec;

describe("what putting away does", () => {
  test("finished is dismissed, alive is hidden, a question is neither", () => {
    const cases: [Status, number, ReturnType<typeof putAwayOf>][] = [
      ["notice", 1, "dismiss"],
      ["calm", 1, "hide"],
      ["working", 1, "hide"],
      ["needs-you", 1, null],
      // An older hub: only the dismissal of a notice, as before #251.
      ["notice", 0, "dismiss"],
      ["calm", 0, null],
      ["working", 0, null],
      ["needs-you", 0, null],
    ];
    for (const [status, hub, expected] of cases)
      expect([status, hub, putAwayOf(spec(status), hub)]).toEqual([status, hub, expected]);
    expect(putAwayOf(undefined, 1)).toBeNull();
    // The local OS's status wins over the spec's.
    expect(putAwayOf(spec("notice"), 1, "working")).toBe("hide");
  });

  test("a grid is alive while one of its items is not done", () => {
    expect(putAwayOf(spec("notice", ["notice", "notice"]), 1)).toBe("dismiss");
    expect(putAwayOf(spec("notice", ["notice", "working"]), 1)).toBe("hide");
    expect(putAwayOf(spec("notice", ["notice", "working"]), 0)).toBe("dismiss");
    expect(putAwayOf(spec("needs-you", ["needs-you", "working"]), 1)).toBeNull();
  });
});

describe("the widget a hold acts on", () => {
  test("alone or the open pane, never an even split", () => {
    const scene = (layout: string, panes: [string, string, number][]) =>
      frameOf({
        profile: "square-240",
        layout,
        panes: panes.map(([widget, size, length]) => ({ widget, size, length, surface: "grey" })),
      } as Scene);
    expect(lookedAt(scene("focus", [["a", "full", 240]]))).toBe("a");
    expect(
      lookedAt(
        scene("stack", [
          ["a", "half", 120],
          ["b", "half", 120],
        ]),
      ),
    ).toBeNull();
    expect(
      lookedAt(
        scene("stack", [
          ["a", "full", 176],
          ["b", "strip", 32],
          ["c", "strip", 32],
        ]),
      ),
    ).toBe("a");
    expect(lookedAt(scene("focus", []))).toBeNull();
  });
});

describe("the ladder's first step acts on the release", () => {
  const h: Hold = { button: "top", at: 0, kind: "release", widget: "w", how: "hide" };
  test("armed at 0.8 s, the ring whole until the release", () => {
    expect(holdView(h, 200)).toEqual({ mark: null, armed: false, shelf: false });
    expect(holdView(h, 550)).toEqual({ mark: 0.5, armed: false, shelf: false });
    expect(holdView(h, SIDE_MS)).toEqual({ mark: 1, armed: true, shelf: false });
    expect(holdView(h, 3000)).toEqual({ mark: 1, armed: true, shelf: false });
  });
  test("let go after 0.8 s puts away; before, nothing; before 0.3 s, a short press", () => {
    expect(releaseOf(h, 3000)).toBe("long");
    expect(releaseOf(h, SIDE_MS)).toBe("long");
    expect(releaseOf(h, 799)).toBeNull();
    expect(releaseOf(h, MARK_MS)).toBeNull();
    expect(releaseOf(h, 299)).toBe("short");
  });
  test("an answer's hold acts while held: its release after 0.8 s is nothing", () => {
    const now: Hold = { button: "top", at: 0, kind: "now" };
    expect(holdView(now, 550).mark).toBe(0.5);
    expect(holdView(now, 900).mark).toBeNull();
    expect(releaseOf(now, 900)).toBeNull();
  });
});

describe("the ladder (#252)", () => {
  const scene = (panes: string[], shelf?: number): Scene =>
    ({
      profile: "square-240",
      layout: panes.length > 1 ? "stack" : "focus",
      direction: "vertical",
      panes: panes.map((widget) => ({
        widget,
        size: panes.length > 1 ? "half" : "full",
        length: panes.length > 1 ? 119 : 240,
        surface: "grey",
      })),
      ...(shelf ? { shelf } : {}),
    }) as Scene;

  test("the ladder where the shelf opens, the shelf where nothing is looked at", () => {
    expect(leftHold(frameOf(scene(["a"], 1)), "hide", 2)).toBe("ladder");
    expect(leftHold(frameOf(scene(["a"])), "hide", 2)).toBe("release");
    expect(leftHold(frameOf(scene(["a"], 1)), "hide", 1)).toBe("release");
    expect(leftHold(frameOf(scene(["a", "b"], 2)), null, 2)).toBe("shelf");
    expect(leftHold(frameOf(scene([], 2)), null, 2)).toBe("shelf");
    expect(leftHold(frameOf(scene(["a", "b"])), null, 2)).toBe("no");
    expect(leftHold(frameOf(scene(["a"], 1)), null, 2)).toBe("no");
    expect(leftHold(frameOf(scene(["os:shelf"], 1)), null, 2)).toBe("no");
  });

  test("the mark carries the shelf's glyph while its ring runs there", () => {
    expect(markGlyphOf(true, "hide")).toBe("holdShelf");
    expect(markGlyphOf(true, undefined)).toBe("holdShelf");
    expect(markGlyphOf(false, "hide")).toBe("holdHide");
    expect(markGlyphOf(false, "dismiss")).toBe("markCheck");
    expect(markGlyphOf(false, undefined)).toBeNull();
    // The word beside it only where no byline says the hold's word.
    expect(markWordOf(true, undefined)).toBe("Shelf");
    expect(markWordOf(true, "hide")).toBeNull();
    expect(markWordOf(false, undefined)).toBeNull();
  });

  test("the ring runs twice; the shelf at 1.6 s while held; let go between: put away", () => {
    const h: Hold = { button: "top", at: 0, kind: "ladder", widget: "a", how: "hide" };
    expect(holdView(h, 550).mark).toBe(0.5);
    expect(holdView(h, 550).shelf).toBe(false);
    expect(holdView(h, 1200)).toEqual({ mark: 0.5, armed: true, shelf: true });
    expect(holdView(h, SHELF_MS).mark).toBeNull();
    expect(shelfAt("ladder")).toBe(SHELF_MS);
    expect(releaseOf(h, SHELF_MS - 1)).toBe("long");
    expect(releaseOf(h, SIDE_MS)).toBe("long");
    expect(releaseOf(h, SHELF_MS)).toBeNull();
    expect(releaseOf(h, MARK_MS - 1)).toBe("short");
    const s: Hold = { button: "top", at: 0, kind: "shelf" };
    expect(shelfAt("shelf")).toBe(SIDE_MS);
    expect(holdView(s, 550)).toEqual({ mark: 0.5, armed: false, shelf: true });
    expect(releaseOf(s, 700)).toBeNull();
    expect(releaseOf(s, 900)).toBeNull();
  });
});
