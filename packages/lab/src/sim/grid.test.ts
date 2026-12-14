import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/os";
import type { EntityItem, LiveWidgets, WidgetSpec } from "@openshrimp/schema";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { layoutWidget } from "../render/layout.ts";
import { estimateMeasure } from "../render/measure.ts";
import {
  aloneFull,
  drawnSpecs,
  gridFollow,
  gridPoint,
  gridPress,
  gridTouch,
  NO_GRID,
  OPENED_NAME,
  type GridLocal,
} from "./grid.ts";
import {
  advance,
  point,
  put,
  sceneNow,
  send,
  sentSpecs,
  specsNow,
  startPlayback,
  touchGrid,
} from "./playback.ts";
import { cornersOf, frameOf } from "./frame.ts";
import { SANDBOX } from "./sandbox.ts";
import { sceneAction, type Gesture } from "./touch.ts";

const item = (id: string, status: EntityItem["status"] = "working", headline = "On it") =>
  ({ id, name: id, headline, status }) as EntityItem;

function grid(items: EntityItem[]): WidgetSpec {
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: { type: "Widget", props: { status: "working", kind: "agent" }, children: ["g"] },
      g: { type: "Entities", props: { items } },
    },
  } as WidgetSpec;
}

const five = () => [0, 1, 2, 3, 4].map((i) => item(`s${i}`));
const full = (widget = "g"): Scene => ({
  profile: "square-240",
  layout: "stack",
  direction: "vertical",
  panes: [{ widget, size: "full", length: 240, surface: "black" }],
});

/** The headline and name an opened grid draws. */
function shown(specs: LiveWidgets): [string, string] | null {
  const s = specs.g!;
  const h = s.elements.g;
  const n = s.elements[OPENED_NAME];
  if (h?.type !== "Headline" || n?.type !== "Label") return null;
  return [(h.props as { text: string }).text, (n.props as { text: string }).text];
}

describe("the grid's device state (#222, the twin of `Hub::press`)", () => {
  test("left and right step a grid alone full screen and fall through at its ends", () => {
    const specs = { g: grid(five()) };
    let g: GridLocal = NO_GRID;
    expect(gridPress(g, full(), specs, "top")).toBeNull();
    for (let i = 1; i < 5; i++) {
      g = gridPress(g, full(), specs, "bottom")!;
      expect(g.pointers.g).toBe(`s${i}`);
    }
    expect(gridPress(g, full(), specs, "bottom")).toBeNull();
    // The pointer reaches the drawing.
    const drawn = drawnSpecs(specs, g).g!;
    const l = layoutWidget(drawn, { w: 240, h: 240 }, { measure: estimateMeasure });
    const ref = layoutWidget(specs.g, { w: 240, h: 240 }, { measure: estimateMeasure, pointer: 4 });
    expect(l.draws).toEqual(ref.draws);
  });

  test("middle opens the pointed item as an ordinary widget, middle again goes back", () => {
    const specs = { g: grid(five()) };
    let g = gridPress(NO_GRID, full(), specs, "bottom")!;
    g = gridPress(g, full(), specs, "middle")!;
    expect(g.open).toBe("g");
    expect(shown(drawnSpecs(specs, g))).toEqual(["On it", "s1"]);
    // With it open, right opens the next item.
    g = gridPress(g, full(), specs, "bottom")!;
    expect(shown(drawnSpecs(specs, g))).toEqual(["On it", "s2"]);
    g = gridPress(g, full(), specs, "middle")!;
    expect(g.open).toBeNull();
    expect(drawnSpecs(specs, g).g!.elements.g!.type).toBe("Entities");
  });

  test("no pointer, no grid alone full screen: nothing is taken", () => {
    const three = { g: grid(five().slice(0, 3)) };
    expect(gridPress(NO_GRID, full(), three, "middle")).toBeNull();
    const split: Scene = {
      ...full(),
      panes: [
        { widget: "g", size: "half", length: 119, surface: "black" },
        { widget: "t", size: "half", length: 119, surface: "black" },
      ],
    };
    expect(aloneFull(split)).toBeNull();
    expect(gridPress(NO_GRID, split, { g: grid(five()) }, "middle")).toBeNull();
    const peek: Scene = {
      ...full(),
      peek: { widget: "t", edge: "bottom", size: "strip", length: 58, surface: "orange" },
    };
    expect(gridPress(NO_GRID, peek, { g: grid(five()) }, "middle")).toBeNull();
  });

  test("an opened item holds its place, and closes when it leaves or the grid is not alone", () => {
    let specs: LiveWidgets = { g: grid(five()) };
    let g = gridPress(gridPress(NO_GRID, full(), specs, "bottom")!, full(), specs, "middle")!;
    // A re-sort: the open item stays open on its item.
    const resorted = five();
    resorted.unshift(resorted.splice(3, 1)[0]!);
    specs = { g: grid(resorted) };
    g = gridFollow(g, full(), specs);
    expect(shown(drawnSpecs(specs, g))![1]).toBe("s1");
    // The item leaves: back to the grid.
    specs = { g: grid(resorted.filter((i) => i.id !== "s1")) };
    expect(gridFollow(g, full(), specs).open).toBeNull();
    // A peek rises: back to the grid.
    const peek: Scene = {
      ...full(),
      peek: { widget: "t", edge: "bottom", size: "strip", length: 58, surface: "orange" },
    };
    expect(gridFollow(g, peek, { g: grid(five()) }).open).toBeNull();
    // Down to text rows: back to the grid.
    expect(gridFollow(g, full(), { g: grid(five().slice(0, 3)) }).open).toBeNull();
  });

  test("an item opened without a step stays open on the same agent after a re-sort", () => {
    const items = five();
    let specs: LiveWidgets = { g: grid(items) };
    let g = gridPress(NO_GRID, full(), specs, "middle")!;
    expect(g.pointers.g).toBe("s0");
    // The hub moves s3 to the front: the device keeps s0 open (`Opened::item`).
    specs = { g: grid([items[3]!, items[0]!, items[1]!, items[2]!, items[4]!]) };
    g = gridFollow(g, full(), specs);
    expect(g.open).toBe("g");
    expect(shown(drawnSpecs(specs, g))).toEqual(["On it", "s0"]);
  });

  test("an item that asks opens with the question badge; an outcome opens as one", () => {
    const items = five();
    items[0] = item("s0", "needs-you", "Delete the dist folder?");
    items[1] = { ...item("s1", "notice", "Tests pass"), mark: "check" };
    const specs = { g: grid(items) };
    let g = gridPress(NO_GRID, full(), specs, "middle")!;
    const ask = drawnSpecs(specs, g).g!;
    expect((ask.elements.widget!.props as { mark?: string }).mark).toBe("question");
    const size = { w: 240, h: 240 };
    expect(layoutWidget(ask, size, { measure: estimateMeasure }).badge).toBe("question");
    g = gridPress(g, full(), specs, "bottom")!;
    const done = drawnSpecs(specs, g).g!;
    expect(layoutWidget(done, size, { measure: estimateMeasure }).arrangement).toBe("outcome");
  });

  test("the scenario simulator: a press on a grid stays on the device", () => {
    let pb = put(advance(startPlayback(SANDBOX), 0), "g", grid(five()));
    expect(sceneNow(pb).panes.map((p) => [p.widget, p.size])).toEqual([["g", "full"]]);
    pb = send(pb, { type: "button", button: "middle", press: "short" });
    expect(pb.grid.open).toBe("g");
    expect(shown(specsNow(pb))).toEqual(["On it", "s0"]);
    expect(sentSpecs(pb).g!.elements.g!.type).toBe("Entities");
    // Another widget arrives: the scene splits and the item closes.
    pb = put(pb, "t", { ...grid([item("x")]) });
    expect(aloneFull(sceneNow(pb))).toBeNull();
    expect(pb.grid.open).toBeNull();
  });
});

// The same cases as the core's `touch/tests.rs` (`a_tap_on_a_roster_icon_…`, #223).
describe("touch on the roster", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => item(`s${i}`));
  const tap = (x: number, y: number): Gesture => ({ kind: "tap", x, y });
  /** Where the roster draws each place: the icons, then "+N". */
  function places(spec: WidgetSpec): [number, number][] {
    const p = frameOf(full()).panes[0]!;
    const l = layoutWidget(spec, p.layout ?? { w: p.rect.w, h: p.rect.h }, {
      measure: estimateMeasure,
      corners: p.corners ?? cornersOf(p.rect),
      surface: p.surface,
    });
    const at: [number, number][] = [];
    for (const d of l.draws)
      if (d.kind === "glyph" && /\/item\d+\/icon$/.test(d.key ?? ""))
        at.push([d.x + d.w / 2, d.y + d.h / 2]);
    for (const d of l.draws)
      if (d.kind === "text" && d.key?.endsWith("/more"))
        at.push([d.x + d.w / 2, d.y + d.lineHeight / 2]);
    return at;
  }
  const act = (local: GridLocal, specs: LiveWidgets, g: Gesture) =>
    sceneAction(
      g,
      frameOf(full()),
      specs,
      true,
      0,
      estimateMeasure,
      undefined,
      gridTouch(local, full(), specs),
    );

  test("a tap on an icon points at it, the nearest icon wins, the pointed one opens", () => {
    const specs = { g: grid(many(12)) };
    const at = places(specs.g);
    expect(at.length).toBe(12);
    const [x, y] = at[3]!;
    expect(act(NO_GRID, specs, tap(x, y))).toEqual({ kind: "point", index: 3 });
    expect(act(NO_GRID, specs, tap(x + 12, y + 8))).toEqual({ kind: "point", index: 3 });
    expect(act(NO_GRID, specs, tap(x + 16, y))).toEqual({ kind: "point", index: 4 });
    const [x8, y8] = at[8]!;
    expect(act(NO_GRID, specs, tap(x8, y8 + 16))).toEqual({ kind: "point", index: 8 });
    const [x0, y0] = at[0]!;
    expect(act(NO_GRID, specs, tap(x0, y0))).toEqual({ kind: "open" });
    // The hero is the pane, as before.
    expect(act(NO_GRID, specs, tap(120, 40))).toEqual({ kind: "tap", widget: "g" });
  });

  test('"+N" points at the first item without an icon, and opens it when pointed', () => {
    const specs = { g: grid(many(24)) };
    const at = places(specs.g);
    expect(at.length).toBe(18);
    const [x, y] = at[17]!;
    expect(act(NO_GRID, specs, tap(x, y))).toEqual({ kind: "point", index: 17 });
    const g = gridPoint(NO_GRID, full(), specs, 20)!;
    expect(g.pointers.g).toBe("s20");
    expect(act(g, specs, tap(x, y))).toEqual({ kind: "open" });
    expect(act(g, specs, tap(...at[2]!))).toEqual({ kind: "point", index: 2 });
  });

  test("a tap on the opened item goes back; text rows and stacks are panes as before", () => {
    const specs = { g: grid(many(12)) };
    const open = gridPress(NO_GRID, full(), specs, "middle")!;
    expect(gridTouch(open, full(), specs)).toEqual({ id: "g", open: true, pointer: 0 });
    for (const [x, y] of [
      [120, 40],
      [60, 180],
      [200, 220],
    ] as const)
      expect(act(open, specs, tap(x, y))).toEqual({ kind: "open" });
    expect(gridPoint(open, full(), specs, 2)).toBeNull();
    const three = { g: grid(many(3)) };
    expect(gridTouch(NO_GRID, full(), three)).toBeNull();
    expect(act(NO_GRID, three, tap(120, 120))).toEqual({ kind: "tap", widget: "g" });
    // Flicks step as the buttons do (the simulators press left and right).
    const [x, y] = places(specs.g)[4]!;
    expect(act(NO_GRID, specs, { kind: "flick", dir: "up", x, y, edge: false })).toEqual({
      kind: "step",
      button: "bottom",
    });
  });

  test("like an option, the roster takes taps only on a scene at rest", () => {
    const specs = { g: grid(many(12)) };
    const at = places(specs.g);
    const unsettled = (local: GridLocal, x: number, y: number) =>
      sceneAction(
        tap(x, y),
        frameOf(full()),
        specs,
        false,
        0,
        estimateMeasure,
        undefined,
        gridTouch(local, full(), specs),
      );
    expect(unsettled(NO_GRID, ...at[3]!)).toEqual({ kind: "none" });
    expect(unsettled(NO_GRID, ...at[0]!)).toEqual({ kind: "none" });
    expect(unsettled(NO_GRID, 120, 40)).toEqual({ kind: "tap", widget: "g" });
    const open = gridPress(NO_GRID, full(), specs, "middle")!;
    expect(unsettled(open, 120, 120)).toEqual({ kind: "none" });
    expect(act(open, specs, tap(120, 120))).toEqual({ kind: "open" });
  });

  test("the scenario simulator: a tap points on the device, a tap on it opens", () => {
    let pb = put(advance(startPlayback(SANDBOX), 0), "g", grid(many(8)));
    expect(touchGrid(pb)).toEqual({ id: "g", open: false, pointer: 0 });
    pb = point(pb, 5);
    expect(pb.grid.pointers.g).toBe("s5");
    expect(touchGrid(pb)?.pointer).toBe(5);
    expect(point(pb, 5)).toBe(pb);
  });
});
