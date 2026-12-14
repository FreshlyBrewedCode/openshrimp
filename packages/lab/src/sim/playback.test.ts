import { describe, expect, test } from "bun:test";
import { playScenario } from "@openshrimp/os";
import { scenarios, validateScenario, type Scenario } from "@openshrimp/schema";
import { ANSWERED_MS } from "@openshrimp/os";
import {
  advance,
  clockOf,
  put,
  remove,
  sceneNow,
  seek,
  send,
  specsNow,
  startPlayback,
} from "./playback.ts";
import { agentWidget, SANDBOX, statusOf } from "./sandbox.ts";
import { SHELF_WIDGET } from "@openshrimp/protocol";

const scenario = (id: string): Scenario => validateScenario(scenarios[id]).scenario!;

describe("playback", () => {
  for (const id of Object.keys(scenarios)) {
    test(`${id}: advancing the clock shows what playScenario plays`, () => {
      const s = scenario(id);
      const played = playScenario(s);
      // The last scene at each moment is what the screen shows then.
      const at = new Map<number, (typeof played)[0]["scene"]>();
      for (const p of played) at.set(p.at, p.scene);
      let pb = startPlayback(s);
      for (const [t, scene] of at) {
        pb = advance(pb, t);
        expect(sceneNow(pb)).toEqual(scene);
      }
    });
  }

  test("the peek settles into the split two seconds after it rose, while the clock runs", () => {
    let pb = advance(startPlayback(scenario("split-in-motion")), 3000);
    expect(sceneNow(pb).peek?.widget).toBe("fix-auth");
    pb = advance(pb, 4999);
    expect(sceneNow(pb).layout).toBe("focus");
    pb = advance(pb, 5000);
    expect(sceneNow(pb).layout).toBe("stack");
  });

  test("seek starts again: going back shows the earlier scene", () => {
    const pb = advance(startPlayback(scenario("split-in-motion")), 15000);
    expect(sceneNow(pb).panes).toHaveLength(3);
    const back = seek(pb, 4000);
    expect(back.t).toBe(4000);
    expect(sceneNow(back).peek?.widget).toBe("fix-auth");
  });

  test("an answered ask shows its answer and keeps its spec until the OS lets it go", () => {
    // split-in-motion: "fix-auth" is answered at 18000 and dismissed at 18500.
    let pb = advance(startPlayback(scenario("split-in-motion")), 17999);
    expect(specsNow(pb)["fix-auth"]).toBe(pb.widgets["fix-auth"]);
    pb = advance(pb, 18000);
    const choice = Object.values(specsNow(pb)["fix-auth"]!.elements).find(
      (e) => e.type === "Choice",
    )!;
    expect((choice.props as { chosen?: string }).chosen).toBe("yes");
    pb = advance(pb, 18500);
    expect(sceneNow(pb).panes.map((p) => p.widget)).toContain("fix-auth");
    expect(pb.widgets["fix-auth"]).toBeDefined();
    pb = advance(pb, 18000 + ANSWERED_MS);
    expect(sceneNow(pb).panes.map((p) => p.widget)).not.toContain("fix-auth");
    expect(pb.widgets["fix-auth"]).toBeUndefined();
  });

  test("advance never goes backwards", () => {
    const pb = advance(startPlayback(scenario("split-in-motion")), 6000);
    expect(advance(pb, 1000)).toBe(pb);
  });

  test("button presses go to the reducer at the playback's time", () => {
    let pb = advance(startPlayback(scenario("accordion-in-motion")), 1000);
    expect(sceneNow(pb).layout).toBe("stack");
    pb = send(pb, { type: "button", button: "bottom" });
    expect(sceneNow(pb).panes[0]).toMatchObject({ widget: "pasta", open: true });
    // A press that changes nothing returns the same playback.
    const focused = send(pb, { type: "button", button: "middle" });
    expect(send(focused, { type: "button", button: "top", press: "long" })).toBe(focused);
  });

  test("the clock time values show is the scenario's start plus its time", () => {
    const pb = advance(startPlayback(scenario("split-in-motion")), 1500);
    expect(new Date(clockOf(pb)).toISOString()).toBe("2026-12-04T18:00:01.500Z");
  });
});

describe("sandbox", () => {
  test("agents in every status validate and declare it", () => {
    for (const status of ["calm", "working", "notice", "needs-you"] as const)
      expect(statusOf(agentWidget("api", status, 0))).toBe(status);
  });

  test("put adds, changes and remove dismisses, through the reducer", () => {
    let pb = advance(startPlayback(SANDBOX), 0);
    pb = put(pb, "api", agentWidget("api", "working", 0));
    expect(sceneNow(pb)).toMatchObject({ layout: "focus", panes: [{ widget: "api" }] });
    pb = advance(pb, 1000);
    pb = put(pb, "web", agentWidget("web", "needs-you", 1000));
    expect(sceneNow(pb).peek).toMatchObject({ widget: "web", surface: "orange" });
    pb = put(pb, "web", agentWidget("web", "working", 1000));
    expect(sceneNow(pb).peek).toBeUndefined();
    pb = remove(pb, "api");
    expect(sceneNow(pb).panes.map((p) => p.widget)).toEqual(["web"]);
    expect(remove(pb, "nope")).toBe(pb);
  });

  test("a notice the OS dismisses (long top press, #69) leaves the specs too", () => {
    let pb = put(advance(startPlayback(SANDBOX), 0), "api", agentWidget("api", "notice", 0));
    pb = send(pb, { type: "button", button: "top", press: "long" });
    expect(sceneNow(pb).panes).toEqual([]);
    expect(pb.widgets).toEqual({});
  });
});

describe("the shelf screen (#252)", () => {
  const shelfOpen = () => {
    let pb = advance(startPlayback(SANDBOX), 0);
    pb = put(pb, "api", agentWidget("api", "working", 0));
    pb = put(pb, "web", agentWidget("web", "working", 0));
    pb = put(pb, "db", agentWidget("db", "calm", 0));
    pb = remove(pb, "api");
    pb = remove(pb, "db");
    return send(pb, { type: "shelf" });
  };

  test("opens as os:shelf alone full screen, a roster grid of the hidden widgets", () => {
    const pb = shelfOpen();
    expect(sceneNow(pb).panes.map((p) => p.widget)).toEqual([SHELF_WIDGET]);
    const shelf = specsNow(pb)[SHELF_WIDGET]!;
    const el = Object.values(shelf.elements).find((e) => e.type === "Entities")!;
    const props = el.props as { items: { name: string }[]; roster: boolean; title: string };
    expect(props.roster).toBe(true);
    expect(props.title).toBe("Shelf");
    // At work before calm.
    expect(props.items.map((i) => i.name)).toEqual(["api", "db"]);
  });

  test("right steps the bar on the device; middle brings the pointed widget back", () => {
    let pb = shelfOpen();
    const before = pb.state;
    pb = send(pb, { type: "button", button: "bottom" });
    expect(pb.state).toBe(before); // the device's own step
    pb = send(pb, { type: "button", button: "middle" });
    expect(pb.state.shelf).toBeUndefined();
    expect(sceneNow(pb).panes.map((p) => p.widget)).toEqual(["db"]);
    expect(specsNow(pb)[SHELF_WIDGET]).toBeUndefined();
  });

  test("a hidden widget that changes keeps the pointer on its item: middle brings that one", () => {
    let pb = shelfOpen();
    pb = send(pb, { type: "button", button: "bottom" }); // the pointer on db
    // api reports (a new headline, still at work, still first): the pointer stays on db.
    const api = agentWidget("api", "working", 0);
    const headline = Object.values(api.elements).find((e) => e.type === "Headline")!;
    (headline.props as { text: string }).text = "Running the migrations";
    pb = put(pb, "api", api);
    const items = () =>
      (
        Object.values(specsNow(pb)[SHELF_WIDGET]!.elements).find((e) => e.type === "Entities")!
          .props as { items: { name: string; headline: string }[] }
      ).items;
    expect(items().map((i) => [i.name, i.headline])[0]).toEqual(["api", "Running the migrations"]);
    pb = send(pb, { type: "button", button: "middle" });
    expect(sceneNow(pb).panes.map((p) => p.widget)).toEqual(["db"]);
  });

  test("stepping its bar keeps it open: in use, at most every 10 s", () => {
    let pb = shelfOpen();
    const opened = pb.state.shelf!.at;
    pb = send(advance(pb, pb.t + 5_000), { type: "button", button: "bottom" });
    expect(pb.state.shelf!.at).toBe(opened);
    pb = send(advance(pb, pb.t + 6_000), { type: "button", button: "top" });
    expect(pb.state.shelf!.at).toBe(opened + 11_000);
    pb = advance(pb, opened + 65_000);
    expect(pb.state.shelf).toBeDefined();
    pb = advance(pb, opened + 71_000);
    expect(pb.state.shelf).toBeUndefined();
  });

  test("left past the first item closes it: back where the user was", () => {
    let pb = shelfOpen();
    pb = send(pb, { type: "button", button: "top" });
    expect(pb.state.shelf).toBeUndefined();
    expect(sceneNow(pb).panes.map((p) => p.widget)).toEqual(["web"]);
  });
});
