import { describe, expect, test } from "bun:test";
import { profile, scenarios, validateScenario, type Scenario } from "@openshrimp/schema";
import { playScenario, Scene, type PlayedScene } from "./index.ts";

const load = (id: string): Scenario => {
  const result = validateScenario(scenarios[id]);
  if (!result.scenario) throw new Error(`scenario ${id} is invalid`);
  return result.scenario;
};

/** "id:size:surface" per pane, open marked with "*", plus the peek. */
const show = (e: PlayedScene) =>
  [
    e.scene.layout,
    ...e.scene.panes.map((p) => `${p.widget}:${p.size}:${p.surface}${p.open ? "*" : ""}`),
    ...(e.scene.peek ? [`peek ${e.scene.peek.widget}:${e.scene.peek.surface}`] : []),
  ].join(" ");

describe("every scenario", () => {
  for (const id of Object.keys(scenarios)) {
    test(`${id}: every step yields a valid scene that fills the canvas`, () => {
      const scenario = load(id);
      const played = playScenario(scenario);
      const p = profile(scenario.profile);
      expect(played.filter((e) => e.step !== undefined)).toHaveLength(scenario.timeline.length);
      let last = 0;
      for (const e of played) {
        expect(e.at).toBeGreaterThanOrEqual(last);
        last = e.at;
        const scene = Scene.parse(e.scene);
        expect(JSON.parse(JSON.stringify(scene))).toEqual(e.scene);
        const n = scene.panes.length;
        if (n > 0) {
          const total = scene.panes.reduce((a, x) => a + x.length, 0) + (n - 1) * p.paneGap;
          expect(total).toBe(p.canvas.height);
        }
      }
    });
  }
});

describe("agents-and-timer", () => {
  test("three agents and a timer; docs asks, is answered, api's news is seen", () => {
    const played = playScenario(load("agents-and-timer")).map((e) => `${e.at} ${show(e)}`);
    expect(played).toEqual([
      "0 focus pasta:full:black",
      "0 stack pasta:half:black api:half:grey",
      "0 stack pasta:third:black api:third:grey web:third:grey",
      "0 stack pasta:quarter:black api:quarter:grey web:quarter:grey docs:quarter:grey",
      // api finishes: white, in place
      "8000 stack pasta:quarter:black api:quarter:white web:quarter:grey docs:quarter:grey",
      // docs asks: orange, the pane opens (R3Stack "one open, three strips")
      "15000 accordion pasta:strip:black api:strip:white web:strip:grey docs:half:orange*",
      // tap Run: the answer comes back as a status change
      "24000 accordion pasta:strip:black api:strip:white web:strip:grey docs:half:orange*",
      // back to work: the room goes back to the stack
      "25000 stack pasta:quarter:black api:quarter:white web:quarter:grey docs:quarter:grey",
      // the news was seen
      "40000 stack pasta:third:black web:third:grey docs:third:grey",
    ]);
  });
});

describe("handoff", () => {
  test("an ask peeks over the timer, settles into a split and gives the screen back (R2Motion)", () => {
    const played = playScenario(load("handoff")).map((e) => `${e.at} ${show(e)}`);
    expect(played).toEqual([
      "0 focus pasta:full:black",
      "5000 focus pasta:full:black peek docs:orange",
      "7000 stack pasta:half:black docs:half:orange",
      "9000 stack pasta:half:black docs:half:orange",
      "9500 stack pasta:half:black docs:half:calm2",
      "30000 stack pasta:half:black docs:half:white",
      "36000 focus pasta:full:black",
    ]);
  });
});
