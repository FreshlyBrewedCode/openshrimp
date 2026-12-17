import { describe, expect, test } from "bun:test";
import { SHELF_WIDGET } from "@openshrimp/protocol";
import { SCHEMA_VERSION, validateWidget, type Status, type WidgetSpec } from "@openshrimp/schema";
import {
  ANSWERED_MS,
  createState,
  nextDeadline,
  NOTICE_CALM_MS,
  ORDER_CALM_MS,
  orderHold,
  osSurface,
  PEEK_MS,
  putAwayAs,
  reduce,
  Scene,
  sceneOf,
  shelfItemId,
  shelfSpec,
  shelved,
  type OsInput,
  type OsState,
} from "./index.ts";

/** A tiny driver: apply inputs at a time, read the scene back. */
function os(init: Parameters<typeof createState>[0] = {}) {
  let state: OsState = createState(init);
  let now = 0;
  const api = {
    at(t: number) {
      now = t;
      return api;
    },
    do(input: OsInput) {
      state = reduce(state, input, now);
      return api;
    },
    add(widget: string, status: Status = "calm") {
      return api.do({ type: "add", widget, status });
    },
    status(widget: string, status: Status) {
      return api.do({ type: "status", widget, status });
    },
    dismiss(widget: string) {
      return api.do({ type: "dismiss", widget });
    },
    press(button: "top" | "middle" | "bottom", press: "short" | "long" = "short") {
      return api.do({ type: "button", button, press });
    },
    tap(widget: string) {
      return api.do({ type: "tap", widget });
    },
    tick(t: number) {
      now = t;
      return api.do({ type: "tick" });
    },
    get state() {
      return state;
    },
    get scene() {
      return Scene.parse(sceneOf(state));
    },
    /** "id:size:surface" per pane, open marked with "*". */
    get panes() {
      return sceneOf(state).panes.map(
        (p) => `${p.widget}:${p.size}:${p.surface}${p.open ? "*" : ""}`,
      );
    },
  };
  return api;
}

const many = (n: number, status: Status = "calm") => {
  const o = os();
  for (let i = 1; i <= n; i++) o.add(`w${i}`, status);
  return o;
};

describe("focus", () => {
  test("the empty screen has no panes", () => {
    const s = os().scene;
    expect(s.layout).toBe("focus");
    expect(s.panes).toEqual([]);
  });

  test("one widget is full screen", () => {
    const s = os().add("pasta").scene;
    expect(s).toEqual({
      profile: "square-240",
      layout: "focus",
      panes: [{ widget: "pasta", size: "full", length: 240, surface: "black" }],
      clearable: 1,
    });
  });

  test("a calm widget joins a lone widget in a stack, without a peek", () => {
    const o = os().add("pasta").add("web", "working");
    expect(o.scene.layout).toBe("stack");
    expect(o.scene.peek).toBeUndefined();
    expect(o.panes).toEqual(["pasta:half:black", "web:half:grey"]);
  });

  test("a calm widget waits behind a chosen focus", () => {
    const o = os({ focus: "pasta" }).add("pasta").add("web", "working");
    expect(o.scene.layout).toBe("focus");
    expect(o.panes).toEqual(["pasta:full:black"]);
  });
});

describe("peek", () => {
  test("a widget that needs you rises as a strip over the focused one, then settles into a split", () => {
    const o = os().add("pasta").at(1000).add("fix-auth", "needs-you");
    expect(o.scene.layout).toBe("focus");
    expect(o.panes).toEqual(["pasta:full:black"]);
    expect(o.scene.peek).toEqual({
      widget: "fix-auth",
      edge: "bottom",
      size: "strip",
      length: 34,
      surface: "orange",
    });
    expect(nextDeadline(o.state)).toBe(1000 + PEEK_MS);
    o.tick(1000 + PEEK_MS - 1);
    expect(o.scene.peek).toBeDefined();
    o.tick(1000 + PEEK_MS);
    expect(o.scene.layout).toBe("stack");
    expect(o.scene.peek).toBeUndefined();
    expect(o.panes).toEqual(["pasta:half:black", "fix-auth:half:orange"]);
  });

  test("a notice peeks too; a hidden widget peeks when it starts to need you", () => {
    const o = os({ focus: "pasta" }).add("pasta").add("api", "working");
    expect(o.scene.peek).toBeUndefined();
    o.at(10).status("api", "notice");
    expect(o.scene.peek?.widget).toBe("api");
    expect(o.scene.peek?.surface).toBe("white");
  });

  test("a more urgent newcomer takes over the peek; an equal one waits for the split", () => {
    const o = os().add("pasta").at(0).add("api", "notice").at(500).add("docs", "needs-you");
    expect(o.scene.peek?.widget).toBe("docs");
    o.at(600).add("web", "needs-you");
    expect(o.scene.peek?.widget).toBe("docs");
    o.tick(500 + PEEK_MS);
    expect(o.scene.layout).toBe("accordion");
    expect(o.panes).toEqual([
      "pasta:strip:black",
      "api:strip:white",
      "docs:half:orange*",
      "web:strip:orange",
    ]);
  });

  test("a peek ends quietly when its widget calms down or goes before it settles", () => {
    const o = os().add("pasta").at(0).add("docs", "needs-you").at(100).status("docs", "working");
    expect(o.scene.peek).toBeUndefined();
    expect(o.panes).toEqual(["pasta:half:black", "docs:half:grey"]);
    const p = os({ focus: "pasta" }).add("pasta").add("docs", "needs-you").dismiss("docs");
    expect(p.scene.peek).toBeUndefined();
    expect(p.panes).toEqual(["pasta:full:black"]);
  });
});

describe("stack", () => {
  test("two, three and four equal panes fill the canvas with the pane gap between", () => {
    for (const [n, size] of [
      [2, "half"],
      [3, "third"],
      [4, "quarter"],
    ] as const) {
      const s = many(n).scene;
      expect(s.layout).toBe("stack");
      expect(s.direction).toBe("vertical");
      expect(s.panes.every((p) => p.size === size)).toBe(true);
      expect(s.panes.reduce((a, p) => a + p.length, 0) + (n - 1) * 2).toBe(240);
    }
  });

  test("a horizontal stack keeps its direction while panes are equal", () => {
    const o = os({ direction: "horizontal" }).add("a").add("b").add("c").add("d");
    expect(o.scene.direction).toBe("horizontal");
    expect(o.scene.panes).toHaveLength(4);
  });

  test("an accordion is always vertical", () => {
    const o = os({ direction: "horizontal" }).add("a").add("b").add("c").add("d").add("e");
    expect(o.scene.layout).toBe("accordion");
    expect(o.scene.direction).toBe("vertical");
  });

  test("new widgets join at the end; nothing moves when a status changes", () => {
    const o = many(4);
    const order = () => o.scene.panes.map((p) => p.widget);
    expect(order()).toEqual(["w1", "w2", "w3", "w4"]);
    o.status("w3", "needs-you").status("w1", "notice").status("w3", "calm");
    expect(order()).toEqual(["w1", "w2", "w3", "w4"]);
  });

  test("an update without a status change never changes the state or the scene", () => {
    const o = many(3).status("w2", "notice");
    const before = o.state;
    o.at(5000).do({ type: "update", widget: "w2", status: "notice" });
    expect(o.state).toBe(before);
  });

  test("an update can change status and the widget's own surface", () => {
    const o = os()
      .add("pair")
      .do({ type: "update", widget: "pair", status: "calm", surface: "white" });
    expect(o.panes).toEqual(["pair:full:white"]);
    o.do({ type: "update", widget: "pair", status: "calm" });
    expect(o.panes).toEqual(["pair:full:black"]);
  });
});

describe("accordion", () => {
  test("five widgets: one open pane and four strips, the newest open", () => {
    const s = many(5).scene;
    expect(s.layout).toBe("accordion");
    expect(s.panes.map((p) => `${p.widget}:${p.size}:${p.length}${p.open ? "*" : ""}`)).toEqual([
      "w1:strip:34",
      "w2:strip:34",
      "w3:strip:34",
      "w4:strip:34",
      "w5:third:96*",
    ]);
  });

  test("six widgets: one open pane and five strips, six in total", () => {
    const s = many(6).scene;
    expect(s.panes).toHaveLength(6);
    expect(s.panes.filter((p) => p.size === "strip")).toHaveLength(5);
    const open = s.panes.find((p) => p.open)!;
    expect([open.size, open.length]).toEqual(["quarter", 60]);
    expect(s.panes.reduce((a, p) => a + p.length, 0) + 5 * 2).toBe(240);
  });

  test("an ask in an accordion of six is never left below a third: the strips give way to 30", () => {
    const o = many(5).add("ask", "needs-you");
    const s = o.scene;
    expect(s.panes.map((p) => `${p.widget}:${p.size}:${p.length}${p.open ? "*" : ""}`)).toEqual([
      "w1:strip:30",
      "w2:strip:30",
      "w3:strip:30",
      "w4:strip:30",
      "w5:strip:30",
      "ask:third:80*",
    ]);
    expect(s.panes.reduce((a, p) => a + p.length, 0) + 5 * 2).toBe(240);
    // Answered, it keeps its room for the second the answer shows; back at work, it folds.
    o.do({ type: "input", widget: "ask", element: "choice", event: "choose", value: "yes" });
    expect(o.scene.panes.find((p) => p.open)).toMatchObject({ widget: "ask", length: 80 });
    o.status("ask", "working");
    expect(o.scene.panes.find((p) => p.widget === "w1")!.length).toBe(34);
  });

  test("an ask with room enough keeps the strips at 34; a calm open pane never squeezes them", () => {
    expect(many(4).add("ask", "needs-you").panes).toContain("ask:third:orange*");
    expect(many(4).add("ask", "needs-you").scene.panes[0]!.length).toBe(34);
    expect(many(6).scene.panes[0]!.length).toBe(34);
  });

  test("the most urgent widget opens when an accordion forms", () => {
    const o = os().add("a").add("b").add("c").add("d").status("b", "notice").add("e");
    expect(o.panes.find((p) => p.endsWith("*"))).toBe("b:third:white*");
  });

  test("going back to four widgets folds the accordion back into equal panes", () => {
    const o = many(5).dismiss("w2");
    expect(o.scene.layout).toBe("stack");
  });
});

describe("overflow: a seventh widget", () => {
  test("a calm seventh widget waits off screen and is counted", () => {
    const o = many(6).add("w7");
    expect(o.scene.panes.map((p) => p.widget)).not.toContain("w7");
    expect(o.scene.overflow).toBe(1);
  });

  test("a seventh widget that needs you takes the place of the oldest calm one", () => {
    const o = many(6).add("w7", "needs-you");
    const ids = o.scene.panes.map((p) => p.widget);
    expect(ids).toEqual(["w2", "w3", "w4", "w5", "w6", "w7"]);
    expect(o.scene.overflow).toBe(1);
    expect(o.panes.at(-1)).toBe("w7:third:orange*"); // an ask keeps a third (strips of 30)
  });

  test("the open and focused widgets are never pushed off; ties go to the oldest", () => {
    const o = many(6, "working").press("top"); // w6 is open (by the user)
    o.add("w7", "notice");
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["w2", "w3", "w4", "w5", "w6", "w7"]);
  });

  test("a widget that needs you does not push off another that needs you", () => {
    const o = many(6, "needs-you").add("w7", "needs-you");
    expect(o.scene.panes.map((p) => p.widget)).not.toContain("w7");
  });

  test("a parked widget comes back when a place frees up, in its old position", () => {
    const o = many(6).add("w7", "needs-you").dismiss("w4");
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["w1", "w2", "w3", "w5", "w6", "w7"]);
    expect(o.scene.overflow).toBeUndefined();
  });

  test("a parked widget that starts to need you comes on screen", () => {
    const o = many(6).add("w7").status("w7", "needs-you");
    expect(o.scene.panes.map((p) => p.widget)).toContain("w7");
  });
});

describe("surfaces", () => {
  test("calm neighbours alternate black and calm 2; status colours stay", () => {
    expect(many(4).panes).toEqual([
      "w1:quarter:black",
      "w2:quarter:calm2",
      "w3:quarter:black",
      "w4:quarter:calm2",
    ]);
    const o = os().add("pasta").add("api").add("web", "working").add("living");
    o.status("api", "notice");
    expect(o.panes).toEqual([
      "pasta:quarter:black",
      "api:quarter:white",
      "web:quarter:grey",
      "living:quarter:black",
    ]);
  });

  test("the grid's pane is calm whatever its status, and alternates as calm panes do (#215)", () => {
    const o = os()
      .add("pasta")
      .do({ type: "add", widget: "agents", status: "working", surface: "calm" })
      .add("web", "working");
    expect(o.panes).toEqual(["pasta:third:black", "agents:third:calm2", "web:third:grey"]);
    o.do({ type: "update", widget: "agents", status: "notice", surface: "calm" });
    expect(o.panes[1]).toBe("agents:third:calm2");
  });

  test("osSurface: the root's own surface, calm for a grid, else none", () => {
    const spec = (child: object, surface?: string) =>
      ({
        schemaVersion: 2,
        root: "w",
        elements: {
          w: {
            type: "Widget",
            props: { status: "working", ...(surface ? { surface } : {}) },
            children: ["c"],
          },
          c: child,
        },
      }) as unknown as WidgetSpec;
    const grid = { type: "Entities", props: { items: [] } };
    const head = { type: "Headline", props: { text: "Hi" } };
    expect(osSurface(spec(grid))).toBe("calm");
    expect(osSurface(spec(head))).toBeUndefined();
    expect(osSurface(spec(head, "black"))).toBe("black");
  });

  test("white and orange are only for notice and needs-you", () => {
    const o = many(4);
    for (const status of ["calm", "working", "notice", "needs-you"] as const) {
      o.status("w2", status);
      const surface = o.scene.panes[1]!.surface;
      expect(surface === "white").toBe(status === "notice");
      expect(surface === "orange").toBe(status === "needs-you");
    }
  });

  test("a pane keeps its surface when it opens or grows to full screen", () => {
    const o = os().add("pasta").add("api").add("web").status("api", "notice");
    expect(o.panes).toEqual(["pasta:third:black", "api:third:white", "web:third:black"]);
    o.press("bottom").press("bottom");
    expect(o.panes[1]).toBe("api:half:white*");
    o.press("middle");
    expect(o.panes).toEqual(["api:full:white"]);
    const p = many(3).press("bottom").press("bottom").press("middle");
    expect(p.panes).toEqual(["w2:full:calm2"]);
  });

  test("a notice goes quiet (calm) after a while on screen", () => {
    const o = os()
      .add("pasta")
      .at(1000)
      .add("api", "notice")
      .tick(1000 + PEEK_MS);
    expect(nextDeadline(o.state)).toBe(1000 + NOTICE_CALM_MS);
    o.tick(1000 + NOTICE_CALM_MS);
    expect(o.panes).toEqual(["pasta:half:black", "api:half:calm2"]);
    expect(nextDeadline(o.state)).toBeNull();
  });

  test("an update that is news restarts a notice's clock and wakes a quiet one", () => {
    const update = (news: boolean) =>
      ({ type: "update", widget: "api", status: "notice", news }) as const;
    const o = os()
      .add("pasta")
      .at(1000)
      .add("api", "notice")
      .tick(1000 + PEEK_MS);
    // New values only (no news): the clock keeps running.
    o.at(60_000).do(update(false));
    expect(nextDeadline(o.state)).toBe(1000 + NOTICE_CALM_MS);
    // A new widget in the same status: five minutes from now.
    o.at(120_000).do(update(true));
    expect(nextDeadline(o.state)).toBe(120_000 + NOTICE_CALM_MS);
    o.tick(120_000 + NOTICE_CALM_MS);
    expect(o.panes).toEqual(["pasta:half:black", "api:half:calm2"]);
    // Quiet, then news again: white again.
    const t = 130_000 + NOTICE_CALM_MS;
    o.at(t).do(update(false));
    expect(o.panes).toEqual(["pasta:half:black", "api:half:calm2"]);
    o.at(t).do(update(true));
    expect(o.panes).toEqual(["pasta:half:black", "api:half:white"]);
    expect(nextDeadline(o.state)).toBe(t + NOTICE_CALM_MS);
  });
  test("a settled notice (`quiet`, an answered ask) is calm at once: no peek, folds back, still seen with a long top", () => {
    // Three widgets: the ask opens; once answered it settles and its pane folds back.
    const o = os().add("pasta").add("api", "working").at(1000).add("ask", "needs-you");
    expect(o.panes).toEqual(["pasta:strip:black", "api:strip:grey", "ask:half:orange*"]);
    o.at(5000).do({ type: "update", widget: "ask", status: "notice", news: true, quiet: true });
    expect(o.panes).toEqual(["pasta:third:black", "api:third:grey", "ask:third:black"]);
    expect(nextDeadline(o.state)).toBeNull();
    // The same again changes nothing; news without `quiet` wakes it as any notice.
    const before = o.state;
    o.do({ type: "update", widget: "ask", status: "notice", quiet: true });
    expect(o.state).toBe(before);
    // Added settled over a focused widget: no peek.
    const f = os()
      .add("pasta")
      .at(1000)
      .do({ type: "add", widget: "q", status: "notice", quiet: true });
    expect(f.state.peek).toBeNull();
    expect(f.panes).toEqual(["pasta:half:black", "q:half:calm2"]);
    // A long top on it (looked at full screen) marks it seen.
    f.press("top").press("top", "long");
    expect(f.state.widgets.map((w) => w.id)).toEqual(["pasta"]);
  });

  test("an add with an earlier `since` (put back after a restart) keeps the notice's age", () => {
    const add = (widget: string, since: number) =>
      ({ type: "add", widget, status: "notice", since }) as const;
    const o = os()
      .add("pasta")
      .at(NOTICE_CALM_MS + 10_000);
    // Six minutes old: quiet at once, no peek.
    o.do(add("old", 0));
    expect(o.state.peek).toBeNull();
    expect(o.panes).toEqual(["pasta:half:black", "old:half:calm2"]);
    // Two minutes old: news for its remaining three minutes.
    const t = NOTICE_CALM_MS + 10_000;
    o.do(add("new", t - 120_000));
    const quiet = () => o.state.widgets.find((w) => w.id === "new")!.quiet;
    expect(quiet()).toBe(false);
    o.tick(t + NOTICE_CALM_MS - 120_000 - 1);
    expect(quiet()).toBe(false);
    o.tick(t + NOTICE_CALM_MS - 120_000);
    expect(quiet()).toBe(true);
    // A `since` ahead of now counts as now.
    const p = os().at(1000).do(add("x", 50_000));
    expect(p.state.widgets[0]!.since).toBe(1000);
  });
});

describe("priority", () => {
  test("an ask opens in a stack of three or four; a notice does not", () => {
    const o = many(4).status("w2", "notice");
    expect(o.scene.layout).toBe("stack");
    o.status("w4", "needs-you");
    expect(o.scene.layout).toBe("accordion");
    expect(o.panes).toEqual([
      "w1:strip:black",
      "w2:strip:white",
      "w3:strip:black",
      "w4:half:orange*",
    ]);
  });

  test("an ask in a split of two stays half: room enough", () => {
    const o = many(2).status("w2", "needs-you");
    expect(o.panes).toEqual(["w1:half:black", "w2:half:orange"]);
  });

  test("answering gives the room back; so does dismissing", () => {
    const o = many(4).status("w4", "needs-you").status("w4", "working");
    expect(o.scene.layout).toBe("stack");
    const p = many(4).status("w4", "needs-you").dismiss("w4");
    expect(p.scene.layout).toBe("stack");
  });

  test("in an accordion, news takes the open pane from a calm one the user opened; an ask from news", () => {
    const o = many(5).press("top"); // w4 open by the user
    expect(o.panes[3]).toEndWith("*");
    o.status("w1", "notice");
    expect(o.panes[0]).toBe("w1:third:white*");
    o.status("w2", "needs-you");
    expect(o.panes[1]).toBe("w2:third:orange*");
    o.status("w3", "notice");
    expect(o.panes[1]).toBe("w2:third:orange*");
  });

  test("the first ask keeps the open pane against a later one; the later opens when it is answered", () => {
    const o = many(4).status("w1", "needs-you").status("w3", "needs-you");
    expect(o.panes[0]).toEndWith("*");
    o.status("w1", "working");
    expect(o.panes[2]).toBe("w3:half:orange*");
    o.dismiss("w3");
    expect(o.scene.layout).toBe("stack");
  });

  test("an ask left on screen opens when the open pane is dismissed", () => {
    const o = many(4).status("w1", "needs-you").status("w3", "needs-you").dismiss("w1");
    expect(o.panes[1]).toBe("w3:half:orange*");
  });

  test("a notice in an accordion takes the open pane from a calm one", () => {
    const o = many(5);
    o.status("w2", "notice");
    expect(o.panes[1]).toBe("w2:third:white*");
  });
});

describe("dismissing gives the screen back", () => {
  test("the focus a peek interrupted returns when the screen is quiet again", () => {
    const o = os({ focus: "pasta" }).add("pasta").add("web", "working");
    o.at(0).add("fix-auth", "needs-you").tick(PEEK_MS);
    expect(o.panes).toEqual(["pasta:strip:black", "web:strip:grey", "fix-auth:half:orange*"]);
    o.at(3000).add("door", "notice");
    o.dismiss("fix-auth");
    expect(o.scene.layout).toBe("stack");
    o.dismiss("door");
    expect(o.panes).toEqual(["pasta:full:black"]);
  });

  test("the last widget left is full screen", () => {
    const o = os().add("pasta").add("fix-auth", "needs-you").tick(PEEK_MS).dismiss("fix-auth");
    expect(o.panes).toEqual(["pasta:full:black"]);
  });

  test("dismissing the focused widget shows the stack", () => {
    const o = many(3).press("middle").dismiss("w1");
    expect(o.panes).toEqual(["w2:half:black", "w3:half:calm2"]);
  });

  test("dismissing the widget a peek rises over settles the peek", () => {
    const alone = os().add("done", "notice").add("ask", "needs-you").dismiss("done");
    expect(alone.scene.peek).toBeUndefined();
    expect(alone.panes).toEqual(["ask:full:orange"]);
    const more = many(2).press("middle").add("ask", "needs-you").dismiss("w1");
    expect(more.scene.peek).toBeUndefined();
    expect(more.panes).toEqual(["w2:half:black", "ask:half:orange"]);
  });
});

describe("position dots (#81)", () => {
  test("focus with two or more widgets carries them: the paging order by status, and which", () => {
    const o = many(5)
      .status("w1", "working")
      .status("w2", "notice")
      .status("w3", "needs-you")
      .at(PEEK_MS + 1)
      .tick(PEEK_MS + 1);
    o.press("top"); // the ask is open: top moves to the pane above
    o.press("middle");
    expect(o.panes).toEqual(["w2:full:white"]);
    expect(o.scene.dots).toEqual({
      at: 1,
      statuses: ["working", "notice", "needs-you", "calm", "calm"],
    });
    o.press("bottom");
    expect(o.scene.dots?.at).toBe(2);
    o.press("top").press("top").press("top");
    expect(o.scene.dots?.at).toBe(4);
  });

  test("a quiet notice is calm", () => {
    const o = many(2).status("w2", "notice").press("middle");
    expect(o.scene.dots?.statuses).toEqual(["calm", "notice"]);
    o.tick(NOTICE_CALM_MS + 1);
    expect(o.scene.dots?.statuses).toEqual(["calm", "calm"]);
  });

  test("none with one widget, in a stack, in an accordion", () => {
    expect(os().add("pasta").scene.dots).toBeUndefined();
    expect(many(2).scene.dots).toBeUndefined();
    expect(many(3).scene.dots).toBeUndefined();
    expect(many(6).scene.dots).toBeUndefined();
    expect(os({ focus: "pasta" }).add("pasta").add("web").scene.dots).toEqual({
      at: 0,
      statuses: ["calm", "calm"],
    });
  });

  test("an ask elsewhere changes its dot, not the focus", () => {
    const o = many(3).press("middle").press("bottom");
    o.status("w3", "needs-you");
    // The ask rises as a peek over the focused pane; the dots say where it sits.
    expect(o.scene.peek?.widget).toBe("w3");
    expect(o.scene.dots).toEqual({ at: 1, statuses: ["calm", "calm", "needs-you"] });
  });

  test("parked widgets are not paged through and get no dot", () => {
    const o = many(7).press("middle");
    expect(o.scene.overflow).toBe(1);
    expect(o.scene.dots?.statuses).toHaveLength(6);
  });
});

describe("touch (#145): a tap is the middle button on the thing touched", () => {
  const open = (o: ReturnType<typeof many>) => o.scene.panes.findIndex((p) => p.open);

  test("a tap opens a pane, a tap on the open pane focuses it, a tap at full screen goes back", () => {
    const o = many(3);
    o.tap("w2");
    expect(open(o)).toBe(1);
    o.tap("w3");
    expect(open(o)).toBe(2);
    o.tap("w3");
    expect(o.panes).toEqual(["w3:full:black"]);
    o.tap("w3");
    expect(o.scene.layout).not.toBe("focus");
    expect(open(o)).toBe(2);
    // A split of two: the tapped half opens, then it goes full screen.
    const two = many(2).tap("w1");
    expect(open(two)).toBe(0);
    two.tap("w1");
    expect(two.panes).toEqual(["w1:full:black"]);
  });

  test("a tap in an accordion opens the strip touched", () => {
    const o = many(6).tap("w2");
    expect(o.scene.panes[1]!.open).toBe(true);
    expect(o.state.open).toEqual({ widget: "w2", by: "user" });
  });

  test("a tap on a rising peek looks at it; a tap on the pane under it settles it", () => {
    const o = os().add("timer", "working").add("ask", "needs-you");
    expect(o.scene.peek?.widget).toBe("ask");
    o.tap("ask");
    expect(o.panes).toEqual(["ask:full:orange"]);
    const p = os().add("timer", "working").add("ask", "needs-you").tap("timer");
    expect(p.scene.peek).toBeUndefined();
    expect(p.scene.layout).toBe("stack");
  });

  test("a tap does nothing with one widget, on a widget off screen or unknown", () => {
    const one = os().add("pasta");
    const before = one.state;
    expect(one.tap("pasta").state).toBe(before);
    expect(one.tap("nobody").state).toBe(before);
    const full = many(7);
    const parked = full.state.widgets.find((w) => w.parked)!.id;
    const was = full.state;
    expect(full.tap(parked).state).toBe(was);
  });

  test("at full screen a tap on another widget's id does nothing (it is not on screen)", () => {
    const o = many(3).press("middle");
    const before = o.state;
    expect(o.tap("w2").state).toBe(before);
  });

  test("a tap counts as the user's press for the calm period", () => {
    const o = many(3).at(5000).tap("w1");
    expect(o.state.touched).toBe(5000);
  });
});

describe("seeing and dismissing (round 7)", () => {
  test("a notice opened and then left goes quiet and keeps its place; its mark stays its own", () => {
    const o = many(3).status("w2", "notice");
    expect(o.panes[1]).toBe("w2:third:white");
    o.tap("w2").tap("w2");
    expect(o.panes).toEqual(["w2:full:white"]);
    // Paging on leaves it: seen.
    o.press("bottom");
    expect(o.panes).toEqual(["w3:full:black"]);
    const w2 = o.state.widgets.find((w) => w.id === "w2")!;
    expect(w2.quiet).toBe(true);
    expect(w2.status).toBe("notice");
    expect(o.state.widgets.map((w) => w.id)).toEqual(["w1", "w2", "w3"]);
    o.press("middle");
    expect(o.panes.map((p) => p.split(":")[2])).not.toContain("white");
  });

  test("going back to the stack with it open is not leaving it; opening another pane is", () => {
    const o = many(3).status("w2", "notice").tap("w2").tap("w2").tap("w2");
    expect(o.state.open).toEqual({ widget: "w2", by: "user" });
    expect(o.state.widgets.find((w) => w.id === "w2")!.quiet).toBe(false);
    o.tap("w1");
    expect(o.state.widgets.find((w) => w.id === "w2")!.quiet).toBe(true);
  });

  test("a notice the user never opened stays news when the user moves elsewhere", () => {
    const o = many(3).status("w3", "notice").tap("w1").tap("w2");
    expect(o.state.widgets.find((w) => w.id === "w3")!.quiet).toBe(false);
  });

  test("the buttons see the same way: a notice focused with middle and left is seen", () => {
    const o = many(2).status("w2", "notice").press("middle");
    expect(o.panes).toEqual(["w2:full:white"]);
    o.press("bottom");
    expect(o.state.widgets.find((w) => w.id === "w2")!.quiet).toBe(true);
  });
});

describe("buttons (left = top = up, right = bottom = down)", () => {
  // The user's rule (2026-12-11): from an even split right (bottom) selects the first widget and
  // every further press the next; left (top) the other way round. Under #60's rule each button
  // opened the pane at its own end, so its next press was already past the end: a toggle.
  test("from an even split bottom opens the first pane, top the last", () => {
    const open = (o: ReturnType<typeof many>) => o.scene.panes.findIndex((p) => p.open);
    expect(open(many(3).press("bottom"))).toBe(0);
    expect(open(many(3).press("top"))).toBe(2);
    expect(open(many(2).press("bottom"))).toBe(0);
    expect(open(many(2).press("top"))).toBe(1);
  });

  for (const n of [2, 3]) {
    test(`${n} widgets: bottom steps through every pane, past the last back to the even split`, () => {
      const o = many(n);
      const open = () => o.scene.panes.findIndex((p) => p.open);
      for (let i = 0; i < n; i++) {
        o.press("bottom");
        expect(open()).toBe(i);
      }
      o.press("bottom");
      expect(o.scene.layout).toBe("stack");
      expect(open()).toBe(-1);
      o.press("bottom");
      expect(open()).toBe(0);
    });

    test(`${n} widgets: top steps back through every pane, past the first back to the even split`, () => {
      const o = many(n);
      const open = () => o.scene.panes.findIndex((p) => p.open);
      for (let i = n - 1; i >= 0; i--) {
        o.press("top");
        expect(open()).toBe(i);
      }
      o.press("top");
      expect(o.scene.layout).toBe("stack");
      expect(open()).toBe(-1);
      o.press("top");
      expect(open()).toBe(n - 1);
    });
  }

  test("top moves up and bottom down; past the end the stack is equal again", () => {
    const o = many(3);
    const open = () => o.scene.panes.findIndex((p) => p.open);
    o.press("bottom");
    expect(open()).toBe(0);
    o.press("bottom");
    expect(open()).toBe(1);
    o.press("top");
    expect(open()).toBe(0);
    o.press("top");
    expect(o.scene.layout).toBe("stack");
    expect(open()).toBe(-1);
    o.press("top");
    expect(open()).toBe(2);
    o.press("bottom");
    expect(o.scene.layout).toBe("stack");
    expect(open()).toBe(-1);
  });

  test("an accordion always keeps a pane open: moving stops at the ends", () => {
    const o = many(5);
    for (let i = 0; i < 6; i++) o.press("bottom");
    expect(o.scene.panes.at(-1)!.open).toBe(true);
    for (let i = 0; i < 6; i++) o.press("top");
    expect(o.scene.panes[0]!.open).toBe(true);
    for (let i = 0; i < 6; i++) o.press("bottom");
    expect(o.scene.panes.at(-1)!.open).toBe(true);
  });

  test("middle focuses the open pane; again goes back to the stack with it open", () => {
    const o = many(4).press("bottom").press("bottom");
    o.press("middle");
    expect(o.panes).toEqual(["w2:full:calm2"]);
    o.press("middle");
    expect(o.panes[1]).toBe("w2:half:calm2*");
  });

  test("middle in an equal stack focuses the most urgent widget", () => {
    const o = many(3).status("w3", "notice").press("middle");
    expect(o.panes).toEqual(["w3:full:white"]);
  });

  test("top and bottom page through widgets in focus", () => {
    const o = many(3).press("middle");
    expect(o.panes).toEqual(["w1:full:black"]);
    o.press("bottom");
    expect(o.panes).toEqual(["w2:full:calm2"]);
    o.press("top").press("top");
    expect(o.panes).toEqual(["w3:full:black"]);
  });

  test("buttons do nothing with one widget or none", () => {
    for (const b of ["top", "middle", "bottom"] as const) {
      const o = os().add("pasta");
      const before = o.state;
      o.press(b);
      expect(o.state).toBe(before);
    }
    expect(os().press("middle").scene.panes).toEqual([]);
  });

  test("long top (the left button held) dismisses a notice, never an ask or a calm widget", () => {
    const o = os().add("api", "notice").press("top", "long");
    expect(o.scene.panes).toEqual([]);
    const ask = os().add("docs", "needs-you").press("top", "long");
    expect(ask.panes).toEqual(["docs:full:orange"]);
    const calm = os().add("pasta").press("top", "long");
    expect(calm.panes).toEqual(["pasta:full:black"]);
    const acc = many(4).status("w2", "notice").press("bottom").press("bottom").press("top", "long");
    expect(acc.scene.panes.map((p) => p.widget)).toEqual(["w1", "w3", "w4"]);
  });

  test("long middle and long bottom change nothing (the device keeps them)", () => {
    const o = many(3).status("w2", "notice");
    const before = o.state;
    o.press("middle", "long").press("bottom", "long");
    expect(o.state).toBe(before);
    const notice = os().add("api", "notice").press("middle", "long").press("bottom", "long");
    expect(notice.panes).toEqual(["api:full:white"]);
  });

  test("during a peek, middle looks at it and top or bottom settle it", () => {
    const look = os().add("pasta").add("docs", "needs-you").press("middle");
    expect(look.panes).toEqual(["docs:full:orange"]);
    expect(look.scene.peek).toBeUndefined();
    look.status("docs", "working").dismiss("docs");
    expect(look.panes).toEqual(["pasta:full:black"]);
    const settle = os().add("pasta").add("docs", "needs-you").press("bottom");
    expect(settle.panes).toEqual(["pasta:half:black", "docs:half:orange"]);
  });

  test("long top during a peek dismisses a peeking notice", () => {
    const o = os().add("pasta").add("api", "notice").press("top", "long");
    expect(o.panes).toEqual(["pasta:full:black"]);
  });
});

describe("touch input", () => {
  test("touching a choice settles a peek; otherwise the answer arrives as a status change", () => {
    const input: OsInput = {
      type: "input",
      widget: "docs",
      element: "c",
      event: "choose",
      value: "run",
    };
    const o = os().add("pasta").add("docs", "needs-you").do(input);
    expect(o.scene.layout).toBe("stack");
    const before = o.state;
    o.do(input);
    expect(o.state).toBe(before);
  });

  test("an answered widget that is dismissed stays a moment (the got-it beat), then goes", () => {
    const choose: OsInput = {
      type: "input",
      widget: "docs",
      element: "c",
      event: "choose",
      value: "run",
    };
    const o = os().add("pasta").add("docs", "needs-you").tick(PEEK_MS);
    o.at(5000).do(choose);
    expect(o.state.widgets[1]!.answered).toEqual({ element: "c", value: "run", at: 5000 });
    o.at(5010).dismiss("docs");
    expect(o.panes).toEqual(["pasta:half:black", "docs:half:orange"]);
    expect(nextDeadline(o.state)).toBe(5000 + ANSWERED_MS);
    o.tick(5000 + ANSWERED_MS - 1);
    expect(o.panes).toHaveLength(2);
    o.tick(5000 + ANSWERED_MS);
    expect(o.panes).toEqual(["pasta:full:black"]);
    expect(nextDeadline(o.state)).toBeNull();
    // Dismissed later than that, or never answered: at once.
    const late = os().add("pasta").add("docs", "needs-you").tick(PEEK_MS).at(5000).do(choose);
    late.at(5000 + ANSWERED_MS).dismiss("docs");
    expect(late.panes).toEqual(["pasta:full:black"]);
    const unanswered = os().add("pasta").add("docs", "needs-you").tick(PEEK_MS).dismiss("docs");
    expect(unanswered.panes).toEqual(["pasta:full:black"]);
  });

  test("a held widget that is added again stays (the dismissal is called off)", () => {
    const o = os()
      .add("pasta")
      .add("docs", "needs-you")
      .tick(PEEK_MS)
      .at(5000)
      .do({ type: "input", widget: "docs", element: "c", event: "choose", value: "run" })
      .dismiss("docs");
    o.at(5500).add("docs", "needs-you");
    expect(o.state.widgets[1]!.leaving).toBeUndefined();
    expect(o.state.widgets[1]!.answered).toBeUndefined();
    o.tick(5000 + ANSWERED_MS);
    expect(o.panes).toHaveLength(2);
  });

  test("a new status forgets the answer (a later question starts unanswered)", () => {
    const o = os()
      .add("pasta")
      .add("docs", "needs-you")
      .do({ type: "input", widget: "docs", element: "c", event: "choose", value: "run" })
      .status("docs", "working");
    expect(o.state.widgets[1]!.answered).toBeUndefined();
    o.status("docs", "needs-you").dismiss("docs");
    expect(o.panes).toEqual(["pasta:full:black"]);
  });
});

describe("purity", () => {
  test("the state is plain JSON and the reducer never mutates its input", () => {
    const o = many(5).status("w2", "needs-you");
    const before = JSON.stringify(o.state);
    const s = o.state;
    reduce(s, { type: "dismiss", widget: "w2" }, 10);
    expect(JSON.stringify(s)).toBe(before);
    expect(JSON.parse(before)).toEqual(s);
  });

  test("an unknown widget is ignored", () => {
    const o = many(2);
    const before = o.state;
    o.status("nope", "needs-you").dismiss("nope");
    expect(o.state).toBe(before);
  });

  test("adding a widget twice is an update", () => {
    const o = many(2).add("w1", "notice");
    expect(o.panes).toEqual(["w1:half:white", "w2:half:black"]);
  });
});

describe("arrange (the hub's attention order, #86)", () => {
  const order = (o: ReturnType<typeof os>) => o.state.widgets.map((w) => w.id);
  const arrange = (o: ReturnType<typeof os>, ...widgets: string[]) =>
    o.do({ type: "arrange", widgets });

  test("the named widgets take that order in the places they hold; the others keep theirs", () => {
    const o = many(4);
    arrange(o, "w4", "w2");
    expect(order(o)).toEqual(["w1", "w4", "w3", "w2"]);
    // Unknown ids are ignored, the first mention wins.
    arrange(o, "nope", "w2", "w4", "w2");
    expect(order(o)).toEqual(["w1", "w2", "w3", "w4"]);
  });

  test("an order already in place returns the same state", () => {
    const o = many(3);
    const before = o.state;
    arrange(o, "w1", "w3");
    expect(o.state).toBe(before);
  });

  test("the open pane, the dots and left / right follow the widgets", () => {
    const o = many(3).status("w3", "needs-you");
    expect(o.state.open).toEqual({ widget: "w3", by: "attention" });
    arrange(o, "w3", "w1", "w2");
    expect(o.panes).toEqual(["w3:half:orange*", "w1:strip:black", "w2:strip:calm2"]);
    o.press("middle");
    expect(o.scene.dots).toEqual({
      at: 0,
      statuses: ["needs-you", "calm", "calm"],
    });
    o.press("bottom");
    expect(o.scene.panes[0]!.widget).toBe("w1");
  });

  test("held while a widget is full screen among others, also under a rising peek", () => {
    const o = many(2).press("middle");
    expect(o.scene.layout).toBe("focus");
    arrange(o, "w2", "w1");
    expect(order(o)).toEqual(["w1", "w2"]);
    o.press("middle");
    expect(o.scene.layout).toBe("stack");
    arrange(o, "w2", "w1");
    expect(order(o)).toEqual(["w2", "w1"]);

    const p = os().add("a", "working").press("middle").add("b", "needs-you");
    expect(p.scene.peek?.widget).toBe("b");
    arrange(p, "b", "a");
    expect(order(p)).toEqual(["a", "b"]);
    p.tick(PEEK_MS);
    arrange(p, "b", "a");
    expect(order(p)).toEqual(["b", "a"]);
  });

  test("held while the user moves through the stack (a pane they opened)", () => {
    // Also back from full screen among three: the pane the user looked at stays open.
    const o = many(3).press("bottom");
    expect(o.state.open).toEqual({ widget: "w1", by: "user" });
    arrange(o, "w3", "w1");
    expect(order(o)).toEqual(["w1", "w2", "w3"]);
    // Up past the first pane closes it again: the order lands.
    o.press("top");
    expect(o.state.open).toBeNull();
    arrange(o, "w3", "w1");
    expect(order(o)).toEqual(["w3", "w2", "w1"]);
  });

  test("held for the got-it beat after a choice; the hold says until when", () => {
    const o = many(3).status("w3", "needs-you").at(100).do({
      type: "input",
      widget: "w3",
      element: "c",
      event: "choose",
      value: "0",
    });
    expect(orderHold(o.state, 100)).toEqual({ until: 100 + ANSWERED_MS });
    // Not a deadline of the OS: scenarios play as before.
    expect(nextDeadline(o.state)).toBeNull();
    arrange(o, "w3", "w1", "w2");
    expect(order(o)).toEqual(["w1", "w2", "w3"]);
    o.at(100 + ANSWERED_MS);
    expect(orderHold(o.state, 100 + ANSWERED_MS)).toBeNull();
    arrange(o, "w3", "w1", "w2");
    expect(order(o)).toEqual(["w3", "w1", "w2"]);
  });

  test("the calm period: a user hold ends ORDER_CALM_MS after the last press that changed something", () => {
    const o = many(3).press("middle");
    expect(o.scene.layout).toBe("focus");
    expect(orderHold(o.state, 0)).toEqual({ until: ORDER_CALM_MS });
    // A press that changes nothing (long middle) does not extend it; one that pages does.
    o.at(10_000).press("middle", "long");
    expect(orderHold(o.state, 10_000)).toEqual({ until: ORDER_CALM_MS });
    o.at(20_000).press("bottom");
    expect(orderHold(o.state, 20_000)).toEqual({ until: 20_000 + ORDER_CALM_MS });
    arrange(o, "w3", "w2", "w1");
    expect(order(o)).toEqual(["w1", "w2", "w3"]);
    // Nobody presses: the hold is over, and the order lands with the next input (the hub ticks).
    expect(orderHold(o.state, 20_000 + ORDER_CALM_MS)).toBeNull();
    o.at(20_000 + ORDER_CALM_MS);
    arrange(o, "w3", "w2", "w1");
    expect(order(o)).toEqual(["w3", "w2", "w1"]);
    expect(o.scene.panes[0]!.widget).toBe("w2"); // the full screen one stays
    // Not a deadline of the OS: scenarios play as before.
    expect(nextDeadline(o.state)).toBeNull();
  });

  test("a focus nobody pressed for (the hint) holds nothing; a pane the user opened does, for the calm", () => {
    const hinted = os({ focus: "w1" }).add("w1").add("w2");
    expect(hinted.scene.layout).toBe("focus");
    expect(orderHold(hinted.state, 0)).toBeNull();
    const opened = many(3).at(500).press("bottom");
    expect(opened.state.open).toEqual({ widget: "w1", by: "user" });
    expect(orderHold(opened.state, 500)).toEqual({ until: 500 + ORDER_CALM_MS });
  });
});

describe("the shelf: put away and bring back (ADR 0017)", () => {
  const putAway = (o: ReturnType<typeof os>, widget: string) => o.do({ type: "put-away", widget });
  const bringBack = (o: ReturnType<typeof os>, widget: string) =>
    o.do({ type: "bring-back", widget });

  test("putting away decides by the widget's state", () => {
    expect(putAwayAs({ status: "notice" })).toBe("dismiss");
    expect(putAwayAs({ status: "calm" })).toBe("hide");
    expect(putAwayAs({ status: "working" })).toBe("hide");
    expect(putAwayAs({ status: "needs-you" })).toBe("spare");
  });

  test("a living widget goes to the shelf: off screen, still live, counted in the scene", () => {
    const o = many(3, "working");
    putAway(o, "w2");
    expect(o.panes).toEqual(["w1:half:grey", "w3:half:grey"]);
    expect(o.state.widgets.map((w) => w.id)).toEqual(["w1", "w2", "w3"]);
    expect(shelved(o.state).map((w) => w.id)).toEqual(["w2"]);
    expect(o.scene.shelf).toBe(1);
    expect(o.scene.overflow).toBeUndefined();
  });

  test("a finished widget is dismissed for good; a question is spared", () => {
    const o = os().add("done", "notice").add("ask", "needs-you").add("run", "working");
    putAway(o, "done");
    expect(o.state.widgets.map((w) => w.id)).toEqual(["ask", "run"]);
    expect(o.scene.shelf).toBeUndefined();
    const before = o.state;
    putAway(o, "ask");
    expect(o.state).toBe(before);
    putAway(o, "nobody");
    expect(o.state).toBe(before);
  });

  test("putting away the last widget leaves the empty screen and the count", () => {
    const o = os().add("timer", "working");
    putAway(o, "timer");
    expect(o.scene.panes).toEqual([]);
    expect(o.scene.shelf).toBe(1);
    // Already on the shelf: nothing changes.
    const before = o.state;
    putAway(o, "timer");
    expect(o.state).toBe(before);
  });

  test("its place goes to a widget waiting for room", () => {
    const o = many(7);
    expect(o.scene.overflow).toBe(1);
    putAway(o, "w2");
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["w1", "w3", "w4", "w5", "w6", "w7"]);
    expect(o.scene.overflow).toBeUndefined();
    expect(o.scene.shelf).toBe(1);
  });

  test("focus, the open pane and the dots let go of a hidden widget", () => {
    const o = many(3).press("bottom").press("middle");
    expect(o.state.focus?.widget).toBe("w1");
    expect(o.scene.dots?.statuses).toHaveLength(3);
    putAway(o, "w1");
    expect(o.state.focus).toBeNull();
    expect(o.panes).toEqual(["w2:half:black", "w3:half:calm2"]);
    const opened = many(3).press("bottom");
    putAway(opened, "w1");
    expect(opened.state.open).toBeNull();
    // Stepping skips it.
    opened.press("bottom");
    expect(opened.state.open?.widget).toBe("w2");
  });

  test("hiding the widget a peek rises over settles the peek", () => {
    const o = os().add("a").add("b").press("bottom").press("middle");
    o.add("news", "notice");
    expect(o.scene.peek?.widget).toBe("news");
    putAway(o, "a");
    expect(o.scene.peek).toBeUndefined();
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["b", "news"]);
  });

  test("it comes back by itself when it finishes", () => {
    const o = os().add("a").add("agent", "working");
    putAway(o, "agent");
    o.status("agent", "working");
    expect(o.scene.shelf).toBe(1);
    // The agent finishes: news, back in its place.
    o.status("agent", "notice");
    expect(o.scene.shelf).toBeUndefined();
    // As any newcomer over a widget alone on screen: it peeks, then settles into the split.
    expect(o.scene.peek?.widget).toBe("agent");
    o.tick(PEEK_MS);
    expect(o.panes).toEqual(["a:half:black", "agent:half:white"]);
  });

  test("back by itself over a focus, it peeks as any newcomer does", () => {
    const o = os().add("a").add("b").add("timer", "working").press("bottom").press("middle");
    putAway(o, "timer");
    expect(o.state.focus?.widget).toBe("a");
    expect(o.scene.layout).toBe("focus");
    o.status("timer", "needs-you");
    expect(o.scene.peek?.widget).toBe("timer");
  });

  test("news while it wants attention brings it back; calm news does not", () => {
    const o = os().add("a").add("mail", "calm");
    putAway(o, "mail");
    o.do({ type: "update", widget: "mail", status: "calm", news: true });
    expect(o.scene.shelf).toBe(1);
    o.do({ type: "update", widget: "mail", status: "notice", news: true });
    expect(o.scene.shelf).toBeUndefined();
  });

  test("starting work again keeps it on the shelf (calm to working is not news)", () => {
    const o = os().add("a").add("app", "calm");
    putAway(o, "app");
    o.status("app", "working");
    expect(o.scene.shelf).toBe(1);
    o.do({ type: "update", widget: "app", status: "working", news: true });
    expect(o.scene.shelf).toBe(1);
    o.status("app", "calm");
    expect(o.scene.shelf).toBe(1);
    // It fails (a notice with a cross): back.
    o.status("app", "notice");
    expect(o.scene.shelf).toBeUndefined();
  });

  test("the shelf never holds a finished widget: a settled ending comes back, quiet", () => {
    const o = os().add("a").add("job", "working");
    putAway(o, "job");
    o.do({ type: "update", widget: "job", status: "notice", quiet: true });
    expect(o.scene.shelf).toBeUndefined();
    expect(o.state.widgets.find((w) => w.id === "job")).toMatchObject({ quiet: true });
    expect(o.state.widgets.find((w) => w.id === "job")?.hidden).toBeUndefined();
    // Quiet: no peek, it takes its place.
    expect(o.scene.peek).toBeUndefined();
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["a", "job"]);
    // Neither a notice nor a question can be hidden in the first place.
    putAway(o, "job");
    expect(o.state.widgets.map((w) => w.id)).toEqual(["a"]);
  });

  test("a hidden widget the owner ends is gone from the shelf", () => {
    const o = os().add("a").add("timer", "working");
    putAway(o, "timer");
    o.dismiss("timer");
    expect(o.state.widgets.map((w) => w.id)).toEqual(["a"]);
    expect(o.scene.shelf).toBeUndefined();
  });

  test("brought back, it is full screen in its old place; middle gives the stack", () => {
    const o = many(3);
    putAway(o, "w2");
    bringBack(o, "w2");
    expect(o.scene.shelf).toBeUndefined();
    expect(o.panes).toEqual(["w2:full:calm2"]);
    expect(o.scene.dots).toEqual({ at: 1, statuses: ["calm", "calm", "calm"] });
    expect(o.state.focus).toEqual({ widget: "w2", by: "user" });
    o.press("middle");
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["w1", "w2", "w3"]);
  });

  test("brought back onto a full screen, the lowest-ranked widget waits", () => {
    const o = os().add("hid", "working");
    putAway(o, "hid");
    for (const [id, st] of [
      ["a", "working"],
      ["b", "calm"],
      ["c", "working"],
      ["d", "working"],
      ["e", "working"],
      ["f", "working"],
    ] as const)
      o.add(id, st);
    bringBack(o, "hid");
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["hid"]);
    expect(o.state.widgets.find((w) => w.id === "b")?.parked).toBe(true);
    expect(o.scene.overflow).toBe(1);
    expect(o.scene.dots?.statuses).toHaveLength(6);
  });

  test("bringing back never sends a question or news away; with only those, it waits", () => {
    const o = os().add("timer", "working");
    putAway(o, "timer");
    for (const id of ["q1", "q2", "q3", "q4", "q5", "q6"]) o.add(id, "needs-you");
    o.tick(PEEK_MS);
    bringBack(o, "timer");
    expect(o.scene.shelf).toBeUndefined();
    expect(o.state.widgets.find((w) => w.id === "timer")?.parked).toBe(true);
    expect(o.state.widgets.filter((w) => w.parked).map((w) => w.id)).toEqual(["timer"]);
    expect(o.scene.overflow).toBe(1);
    expect(o.scene.panes.map((p) => p.widget)).not.toContain("timer");
    // With a calm widget among them, that one waits instead.
    const p = os().add("timer", "working");
    putAway(p, "timer");
    for (const id of ["q1", "q2", "q3", "q4", "q5"]) p.add(id, "needs-you");
    p.add("calm", "calm").tick(PEEK_MS);
    bringBack(p, "timer");
    expect(p.state.widgets.filter((w) => w.parked).map((w) => w.id)).toEqual(["calm"]);
    expect(p.scene.panes.map((x) => x.widget)).toEqual(["timer"]);
  });

  test("an owner's order (ADR 0011) keeps a hidden widget's place; brought back, it is there", () => {
    const o = many(4);
    putAway(o, "w2");
    o.do({ type: "arrange", widgets: ["w4", "w2", "w1"] });
    expect(o.state.widgets.map((w) => w.id)).toEqual(["w4", "w2", "w3", "w1"]);
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["w4", "w3", "w1"]);
    expect(o.scene.shelf).toBe(1);
    bringBack(o, "w2");
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["w2"]);
    o.press("middle");
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["w4", "w2", "w3", "w1"]);
  });

  test("bringing back a widget waiting for room, or one on screen, focuses it", () => {
    const o = many(7);
    bringBack(o, "w7");
    expect(o.scene.panes.map((p) => `${p.widget}:${p.size}`)).toEqual(["w7:full"]);
    expect(o.state.widgets.find((w) => w.id === "w1")?.parked).toBe(true);
    const p = many(2);
    bringBack(p, "w2");
    expect(p.state.focus).toEqual({ widget: "w2", by: "user" });
  });

  test("every scene with a shelf is a valid scene", () => {
    const o = many(5, "working");
    for (const id of ["w1", "w3", "w5"]) {
      putAway(o, id);
      expect(Scene.safeParse(sceneOf(o.state)).success).toBe(true);
    }
    expect(o.scene.shelf).toBe(3);
  });
});

describe("the shelf screen (#252)", () => {
  const hide = (o: ReturnType<typeof os>, widget: string) => o.do({ type: "put-away", widget });
  const open = (o: ReturnType<typeof os>) => o.do({ type: "shelf" });
  const item = (o: ReturnType<typeof os>, widget: string) =>
    shelfItemId(o.state.widgets.find((w) => w.id === widget)!);
  const choose = (o: ReturnType<typeof os>, value: string) =>
    o.do({ type: "input", widget: SHELF_WIDGET, element: "items", event: "choose", value });

  test("opens only while something is on it, full screen on the calm surface, no hint", () => {
    const o = many(2, "working");
    const before = o.state;
    open(o);
    expect(o.state).toBe(before);
    hide(o, "w2");
    open(o);
    expect(o.panes).toEqual([`${SHELF_WIDGET}:full:black`]);
    expect(o.scene.layout).toBe("focus");
    expect(o.scene.shelf).toBeUndefined();
    expect(o.scene.dots).toBeUndefined();
  });

  test("left or right past the bar's ends closes it: back where the user was", () => {
    for (const b of ["top", "bottom"] as const) {
      const o = many(3, "working").press("bottom");
      hide(o, "w3");
      const was = o.panes;
      open(o).press(b);
      expect(o.state.shelf).toBeUndefined();
      expect(o.panes).toEqual(was);
    }
  });

  test("choosing an item brings its widget back full screen and closes the shelf", () => {
    const o = many(3, "working");
    hide(o, "w1");
    hide(o, "w2");
    open(o);
    choose(o, item(o, "w2"));
    expect(o.state.shelf).toBeUndefined();
    expect(o.panes).toEqual(["w2:full:grey"]);
    expect(shelved(o.state).map((w) => w.id)).toEqual(["w1"]);
    // Middle again: the stack, with it in it.
    o.press("middle");
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["w2", "w3"]);
  });

  test("an unknown item, or a choose while closed, changes nothing", () => {
    const o = many(2, "working");
    hide(o, "w1");
    const closed = o.state;
    choose(o, item(o, "w1"));
    expect(o.state).toBe(closed);
    open(o);
    const opened = o.state;
    choose(o, "w99");
    expect(o.state).toBe(opened);
  });

  test("closes by itself after the calm period, and when the last widget leaves it", () => {
    const o = many(2, "working");
    hide(o, "w1");
    open(o.at(1000));
    expect(nextDeadline(o.state)).toBe(1000 + ORDER_CALM_MS);
    o.tick(1000 + ORDER_CALM_MS - 1);
    expect(o.state.shelf).toBeDefined();
    o.tick(1000 + ORDER_CALM_MS);
    expect(o.state.shelf).toBeUndefined();

    open(o);
    o.status("w1", "notice"); // it finished: off the shelf, which is empty now
    expect(o.state.shelf).toBeUndefined();
    o.do({ type: "bring-back", widget: "w1" });
  });

  test("in use (its bar stepped on the device): the calm time starts again; open false closes", () => {
    const o = many(2, "working");
    hide(o, "w1");
    open(o.at(1000));
    o.at(40_000).do({ type: "shelf" });
    expect(o.state.shelf).toEqual({ at: 40_000 });
    expect(nextDeadline(o.state)).toBe(40_000 + ORDER_CALM_MS);
    o.tick(1000 + ORDER_CALM_MS);
    expect(o.state.shelf).toBeDefined();
    // The device covered it (the control centre): closed, the screen underneath as it was.
    o.at(50_000).do({ type: "shelf", open: false });
    expect(o.state.shelf).toBeUndefined();
    expect(o.panes).toEqual(["w2:full:grey"]);
    const closed = o.state;
    o.do({ type: "shelf", open: false });
    expect(o.state).toBe(closed);
  });

  test("an open question never waits behind it: it peeks, before or after the shelf opened", () => {
    // Before: a split with a question, a widget hidden, the shelf opened over it.
    const o = many(2, "working").add("ask", "needs-you");
    hide(o, "w1");
    open(o);
    expect(o.panes).toEqual([`${SHELF_WIDGET}:full:black`]);
    expect(o.scene.peek?.widget).toBe("ask");
    expect(nextDeadline(o.state)).toBe(o.state.shelf!.at + ORDER_CALM_MS);
    // After: it rises over the shelf and stays its peek while the shelf is open.
    const p = many(2, "working");
    hide(p, "w1");
    open(p.at(0)).add("ask", "needs-you");
    expect(p.scene.peek?.widget).toBe("ask");
    p.tick(PEEK_MS);
    expect(p.state.shelf).toBeDefined();
    expect(p.panes).toEqual([`${SHELF_WIDGET}:full:black`]);
    expect(p.scene.peek?.widget).toBe("ask");
    // Answered (its "got it"): no longer a question that waits.
    p.do({ type: "input", widget: "ask", element: "c", event: "choose", value: "yes" });
    expect(p.scene.peek).toBeUndefined();
  });

  test("a tap on the question looks at it; leaving the shelf finds it on screen", () => {
    const o = many(2, "working").add("ask", "needs-you");
    hide(o, "w1");
    open(o).tap("ask");
    expect(o.state.shelf).toBeUndefined();
    expect(o.panes).toEqual(["ask:full:orange"]);
    const p = many(2, "working").add("ask", "needs-you");
    hide(p, "w1");
    open(p).press("top");
    expect(p.state.shelf).toBeUndefined();
    expect(p.scene.panes.map((x) => x.widget)).toContain("ask");
  });

  test("a notice rises over the shelf and settles underneath; the shelf stays", () => {
    const o = many(2, "working");
    hide(o, "w1");
    open(o.at(0)).add("done", "notice");
    expect(o.scene.peek?.widget).toBe("done");
    o.tick(PEEK_MS);
    expect(o.state.shelf).toBeDefined();
    expect(o.scene.peek).toBeUndefined();
  });

  test("a tap on the shelf itself is the device's; any other tap closes it; a hold does nothing", () => {
    const o = many(2, "working");
    hide(o, "w1");
    open(o);
    const opened = o.state;
    o.tap(SHELF_WIDGET).press("top", "long");
    expect(o.state).toBe(opened);
    o.tap("w2");
    expect(o.state.shelf).toBeUndefined();
  });
});

describe("the shelf's widget (#252)", () => {
  const spec = (elements: WidgetSpec["elements"]): WidgetSpec =>
    ({ schemaVersion: SCHEMA_VERSION, root: "w", elements }) as WidgetSpec;
  const specs: Record<string, WidgetSpec> = {
    api: spec({
      w: { type: "Widget", props: { status: "working", kind: "agent" }, children: ["l", "h"] },
      l: { type: "Label", props: { text: "api" } },
      h: { type: "Headline", props: { text: "Fixing the login redirect" } },
    }),
    pasta: spec({
      w: { type: "Widget", props: { status: "calm", kind: "timer" }, children: ["l", "v", "d"] },
      l: { type: "Label", props: { text: "Pasta" } },
      v: { type: "Value", props: { text: { $countdown: "2026-12-14T12:00:00Z" } } },
      d: { type: "Detail", props: { text: "of 20 min" } },
    }),
    mail: spec({
      w: { type: "Widget", props: { status: "calm", kind: "mail", mark: "info" }, children: ["v"] },
      v: { type: "Value", props: { text: 3 } },
    }),
  };

  test("the hidden widgets as a roster grid with the caption, by attention, valid", () => {
    const o = os().add("pasta").add("api", "working").add("mail").add("here");
    o.at(10).do({ type: "put-away", widget: "pasta" });
    o.at(20).do({ type: "put-away", widget: "mail" });
    o.at(30).do({ type: "put-away", widget: "api" });
    const s = shelfSpec(o.state, (id) => specs[id], Date.parse("2026-12-14T11:40:00Z"))!;
    expect(validateWidget(s).ok).toBe(true);
    const el = s.elements.items!.props as {
      items: { id: string; name: string; headline: string; status: string }[];
      roster: boolean;
      title: string;
    };
    expect(el.roster).toBe(true);
    expect(el.title).toBe("Shelf");
    // At work first; among the calm ones the one put away last first.
    expect(el.items.map((i) => [i.id, i.name, i.headline, i.status])).toEqual([
      ["w1", "api", "Fixing the login redirect", "working"],
      ["w2", "Mail", "3", "calm"],
      // A countdown would stand still: when it ends, as a clock time (never its Detail).
      ["w0", "Pasta", "until 12:00", "calm"],
    ]);
    expect((el.items[1] as { mark?: string }).mark).toBe("info");
  });

  test("a countdown says its end in the hub's time zone; an elapsed time runs in the byline", () => {
    const more: Record<string, WidgetSpec> = {
      ...specs,
      run: spec({
        w: {
          type: "Widget",
          props: { status: "working", kind: "timer" },
          children: ["l", "v", "d"],
        },
        l: { type: "Label", props: { text: "Run" } },
        v: { type: "Value", props: { text: { $elapsed: "2026-12-14T11:00:00Z" } } },
        d: { type: "Detail", props: { text: "5 km" } },
      }),
      tea: {
        ...spec({
          w: { type: "Widget", props: { status: "calm", kind: "timer" }, children: ["l", "v"] },
          l: { type: "Label", props: { text: "Tea" } },
          v: { type: "Value", props: { text: { $countdown: { $state: "/end" } } } },
        }),
        state: { end: "2026-12-14T11:58:00Z" },
      } as WidgetSpec,
      cpu: {
        ...spec({
          w: { type: "Widget", props: { status: "calm" }, children: ["l", "v"] },
          l: { type: "Label", props: { text: "CPU" } },
          v: { type: "Value", props: { text: { $state: "/cpu" } } },
        }),
        state: { cpu: 21 },
      } as WidgetSpec,
    };
    const o = os().add("pasta").add("run", "working").add("tea").add("cpu").add("here");
    for (const id of ["pasta", "run", "tea", "cpu"]) o.do({ type: "put-away", widget: id });
    // One hour east of UTC.
    const s = shelfSpec(
      o.state,
      (id) => more[id],
      Date.parse("2026-12-14T11:40:00Z"),
      () => 60,
    )!;
    const items = (s.elements.items!.props as { items: Record<string, unknown>[] }).items;
    const by = (name: string) => items.find((i) => i.name === name)!;
    expect(by("Pasta").headline).toBe("until 13:00");
    expect(by("Tea").headline).toBe("until 12:58");
    expect(by("Run")).toMatchObject({
      headline: "since 12:00",
      since: { $elapsed: "2026-12-14T11:00:00Z" },
    });
    expect(by("CPU").headline).toBe("21");
    expect(validateWidget(s).ok).toBe(true);
  });

  test("nothing on the shelf: no widget", () => {
    expect(shelfSpec(os().add("a").state, () => undefined, 0)).toBeNull();
  });
});

describe("Clear, the control centre's tile (#255)", () => {
  const putAway = (o: ReturnType<typeof os>, widget: string) => o.do({ type: "put-away", widget });

  test("the scene counts what Clear takes: all but the open questions", () => {
    // As round 9's board: two agents (one finished), a question, a timer and two standing
    // widgets (the weather and the mail, calm here).
    const o = os()
      .add("api", "working")
      .add("firmware", "notice")
      .add("ask", "needs-you")
      .add("timer", "working")
      .add("weather", "calm")
      .add("mail", "calm");
    expect(o.state.widgets.filter((w) => !w.parked && w.hidden === undefined)).toHaveLength(6);
    expect(o.scene.clearable).toBe(5);
    // Put away one by one, as the hub does: the question alone stays, and nothing is left.
    for (const w of o.state.widgets.map((x) => x.id)) putAway(o, w);
    expect(o.scene.panes.map((p) => p.widget)).toEqual(["ask"]);
    expect(shelved(o.state).map((w) => w.id)).toEqual(["api", "timer", "weather", "mail"]);
    expect(o.scene.clearable).toBeUndefined();
  });

  test("absent with nothing to clear: the empty screen, only questions, only the shelf", () => {
    expect(os().scene.clearable).toBeUndefined();
    expect(os().add("q", "needs-you").scene.clearable).toBeUndefined();
    const o = os().add("timer", "working");
    putAway(o, "timer");
    expect(o.scene.clearable).toBeUndefined();
  });

  test("a widget waiting for room counts too (Clear takes it, so it does not take the room)", () => {
    const o = many(7);
    expect(o.scene.overflow).toBe(1);
    expect(o.scene.clearable).toBe(7);
  });

  test("the open shelf carries no count (the tiles close it first)", () => {
    const o = many(2);
    putAway(o, "w1");
    o.do({ type: "shelf" });
    expect(o.scene.panes[0]?.widget).toBe(SHELF_WIDGET);
    expect(o.scene.clearable).toBeUndefined();
  });
});
