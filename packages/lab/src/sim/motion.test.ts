import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/os";
import { tokens } from "@openshrimp/schema";
import { frameOf } from "./frame.ts";
import { follow, frameAt, layersAt, startMotion } from "./motion.ts";
import { agentWidget } from "./sandbox.ts";

const one: Scene = {
  profile: "square-240",
  layout: "focus",
  panes: [{ widget: "api", size: "full", length: 240, surface: "grey" }],
};
const two: Scene = {
  profile: "square-240",
  layout: "stack",
  direction: "vertical",
  panes: [
    { widget: "api", size: "half", length: 119, surface: "grey" },
    { widget: "web", size: "half", length: 119, surface: "orange" },
  ],
};
const api = agentWidget("api", "working", 0);
const web = agentWidget("web", "needs-you", 0);

describe("motion", () => {
  test("nothing new: the same memory", () => {
    const m = startMotion(one, { api }, 0);
    expect(follow(m, structuredClone(one), { api }, 500)).toBe(m);
    expect(
      follow(m, one, { api: structuredClone(api) }, 500).content.api!.previous,
    ).toBeUndefined();
  });

  test("a new scene starts a transition at that time; it ends at the new frame", () => {
    const m = follow(startMotion(one, { api }, 0), two, { api, web }, 1000);
    expect(m.transition.start).toBe(1000);
    expect(m.transition.ms).toBe(tokens.motion.durations.move);
    expect(frameAt(m.transition, 1000).panes.find((p) => p.widget === "api")!.rect.h).toBe(240);
    expect(frameAt(m.transition, 1000 + m.transition.ms)).toEqual(frameOf(two));
  });

  test("a shelf count alone keeps the focused page at rest", () => {
    const m = follow(startMotion(one, { api }, 0), { ...one, shelf: 1 }, { api }, 1000);
    expect(m.transition.ms).toBe(0);
    expect(m.transition.to).toEqual(frameOf({ ...one, shelf: 1 }));
  });

  test("reduced motion cuts", () => {
    const m = follow(startMotion(one, { api }, 0), two, { api, web }, 1000, true);
    expect(frameAt(m.transition, 1000)).toEqual(frameOf(two));
  });

  test("a changed spec cross-fades from the one before", () => {
    const done = agentWidget("api", "notice", 0);
    const m = follow(startMotion(one, { api }, 0), one, { api: done }, 2000);
    const ms = tokens.motion.durations.content;
    expect(layersAt(m, 2000).get("api")).toMatchObject({ spec: done, previous: api, mix: 0 });
    expect(layersAt(m, 2000 + ms).get("api")).toEqual({ spec: done, mix: 1 });
    expect(layersAt(m, 2000, true).get("api")).toEqual({ spec: done, mix: 1 });
  });

  test("with hold, a change that came with a transition keeps its spec before until it ends", () => {
    const done = agentWidget("api", "notice", 0);
    const m = follow(startMotion(one, { api }, 0), two, { api: done, web }, 2000);
    const ms = tokens.motion.durations.content;
    const end = 2000 + m.transition.ms;
    expect(m.transition.ms).toBeGreaterThan(ms);
    // Past the content's own fade but inside the move: held with hold, done without.
    expect(layersAt(m, 2000 + ms + 1).get("api")).toEqual({ spec: done, mix: 1 });
    expect(layersAt(m, 2000 + ms + 1, false, true).get("api")).toMatchObject({
      spec: done,
      previous: api,
      mix: 1,
    });
    expect(layersAt(m, end, false, true).get("api")).toEqual({ spec: done, mix: 1 });
  });

  test("a dismissed widget's spec stays while its pane leaves, then goes", () => {
    let m = startMotion(two, { api, web }, 0);
    m = follow(m, one, { api }, 1000);
    expect(m.content.web).toBeDefined();
    m = follow(m, { ...one, panes: [] }, {}, 5000);
    m = follow(m, { ...one, panes: [] }, {}, 9000);
    expect(m.content).toEqual({});
  });
});
