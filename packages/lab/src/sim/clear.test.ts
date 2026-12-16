import { describe, expect, test } from "bun:test";
import type { Scene } from "@openshrimp/protocol";
import { clearOf } from "./clear.ts";
import { advance, clearAll, put, sceneNow, startPlayback } from "./playback.ts";
import { agentWidget, SANDBOX } from "./sandbox.ts";

const pane = (widget: string) => ({
  widget,
  size: "half" as const,
  length: 118,
  surface: "grey" as const,
});

describe("Clear, the control centre's tile (#255)", () => {
  test("counts as the core does: panes, a focus's dots, what waits; muted without clearable", () => {
    const stack: Scene = {
      profile: "square-240",
      layout: "stack",
      direction: "vertical",
      panes: [pane("a"), pane("b")],
      overflow: 2,
      clearable: 1,
    };
    expect(clearOf(stack)).toEqual({ shown: 4, takes: 1, line: "1 of 4" });
    expect(clearOf({ ...stack, clearable: undefined }).line).toBe("nothing to clear");
    expect(clearOf(null)).toEqual({ shown: 0, takes: 0, line: "nothing to clear" });
    const focus: Scene = {
      profile: "square-240",
      layout: "focus",
      panes: [{ ...pane("a"), size: "full", length: 240 }],
      dots: { at: 0, statuses: ["working", "needs-you", "calm"] },
      clearable: 2,
    };
    expect(clearOf(focus).line).toBe("2 of 3");
  });

  test("round 9's six: Clear takes five, the question stays alone", () => {
    let pb = advance(startPlayback(SANDBOX), 0);
    for (const [id, st] of [
      ["api", "working"],
      ["firmware", "notice"],
      ["docs", "needs-you"],
      ["pasta", "working"],
      ["weather", "calm"],
      ["mail", "calm"],
    ] as const)
      pb = put(pb, id, agentWidget(id, st, 0));
    expect(clearOf(sceneNow(pb))).toMatchObject({ shown: 6, takes: 5, line: "5 of 6" });
    pb = clearAll(pb);
    const scene = sceneNow(pb);
    expect(scene.panes.map((p) => p.widget)).toEqual(["docs"]);
    expect(scene.shelf).toBe(4);
    expect(clearOf(scene).line).toBe("nothing to clear");
    expect(clearAll(pb)).toBe(pb);
  });
});
