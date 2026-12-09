import { describe, expect, test } from "bun:test";
import { agentWidget } from "@openshrimp/hub";
import {
  resolveWidget,
  SCHEMA_VERSION,
  scenarios,
  validateScenario,
  type PaneName,
  type Scenario,
  type WidgetSpec,
} from "@openshrimp/schema";
import { spaceGroteskMeasure } from "./advances.ts";
import type { GlyphDraw, RectDraw, TextDraw } from "./draw.ts";
import { withAnswer } from "./answered.ts";
import { layoutWidget, type Layout, type Size } from "./layout.ts";
import { estimateMeasure } from "./measure.ts";
import { stepFor, STEPS } from "./tokens.ts";

/**
 * The layout's rules (round 5, "Refined direction"; docs/design/README.md): the byline, the
 * headline's steps and cuts, the drop order, outcomes, the ask forms, the answered state, strips.
 * Texts are measured with Space Grotesk's real advances (`advances.ts`, the table the boards
 * were fitted with), so these tests pin what the boards show.
 */

function ladder(id: string, key: string): { widget: WidgetSpec; now: number } {
  const s = validateScenario(scenarios[id]).scenario as Scenario;
  return { widget: s.widgets[key]!, now: Date.parse(s.start) };
}

function layout(id: string, key: string, size: Size, corners = 0) {
  const { widget, now } = ladder(id, key);
  return layoutWidget(resolveWidget(widget, now), size, { measure: estimateMeasure, corners });
}

// ---- the boards' agents -----------------------------------------------------------------------

type Look = "working" | "ask" | "done" | "failed" | "warning" | "info";
const NAMES = ["api", "shrimp-firmware", "customer-portal-frontend"];
const HEADS: Record<Look, string[]> = {
  working: ["Running tests", "Fixing the login redirect", "Migrating the session store to SQLite"],
  ask: ["Delete dist?", "Delete the dist folder?", "Run the migration on the staging server?"],
  done: ["Tests pass", "Login redirect fixed", "Session store migrated to SQLite"],
  failed: [
    "3 tests fail",
    "Build broke in the auth module",
    "Migration stopped at the users table",
  ],
  warning: ["Rate limited", "Rate limit hit, retrying", "Disk almost full, builds may fail soon"],
  info: ["PR approved", "Review comments arrived", "Two review comments arrived on the PR"],
};
const SINCE: Record<Look, string> = {
  working: "2m 14s",
  ask: "1m 05s",
  done: "now",
  failed: "now",
  warning: "3m",
  info: "8m",
};
const ROOT: Record<Look, Record<string, string>> = {
  working: { status: "working" },
  ask: { status: "needs-you" },
  done: { status: "notice", mark: "check" },
  failed: { status: "notice", surface: "black", mark: "cross" },
  warning: { status: "notice", mark: "warning" },
  info: { status: "notice", mark: "info" },
};

function agentSpec(look: Look, name: string, head: string, detail = "Edit · auth.ts"): WidgetSpec {
  const ask = look === "ask";
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: { ...ROOT[look], kind: "agent", since: SINCE[look] },
        children: ["headline", "name", ask ? "choice" : "detail"],
      },
      headline: { type: "Headline", props: { text: head } },
      name: { type: "Label", props: { text: name } },
      ...(ask
        ? {
            choice: {
              type: "Choice",
              props: {
                options: [
                  { label: "Keep", value: "keep" },
                  { label: "Delete", value: "delete" },
                ],
              },
            },
          }
        : { detail: { type: "Detail", props: { text: detail } } }),
    },
  } as unknown as WidgetSpec;
}

const HEIGHT: Record<PaneName, number> = {
  full: 240,
  half: 119,
  third: 79,
  quarter: 59,
  strip: 34,
};
const SIZES = Object.keys(HEIGHT) as PaneName[];

function lay(spec: WidgetSpec, h: number, now = 0): Layout {
  return layoutWidget(
    resolveWidget(spec, now),
    { w: 240, h },
    {
      measure: spaceGroteskMeasure,
      corners: h === 240 ? 46 : 12,
    },
  );
}

const textDraw = (l: Layout, key: string) =>
  l.draws.find((d): d is TextDraw => d.key === key && d.kind === "text");
const lineTexts = (d?: TextDraw) => d?.lines.map((ln) => ln.map((r) => r.text).join("")) ?? [];

/**
 * One pane in a few words: the arrangement (and the ask's form), the headline as size × lines
 * (… when cut), the byline's time, whether the name is cut, whether a Detail shows.
 */
function summary(l: Layout): string {
  const h = textDraw(l, "headline");
  const head = h
    ? `${h.lines[0]![0]!.size}x${h.lines.length}${lineTexts(h).some((t) => t.includes("…")) ? "…" : ""}`
    : "-";
  const time = lineTexts(textDraw(l, "byline/time"))[0] ?? "-";
  const name = lineTexts(textDraw(l, "name"))[0];
  const detail = l.shown.some((s) => s.type === "Detail") ? " detail" : "";
  return `${l.arrangement}${l.ask ? `:${l.ask}` : ""} ${head} ${time}${name?.includes("…") ? " name…" : ""}${detail}`;
}

const board = (look: Look, i: number) =>
  Object.fromEntries(
    SIZES.map((s) => [s, summary(lay(agentSpec(look, NAMES[i]!, HEADS[look][i]!), HEIGHT[s]))]),
  );

describe("every size, every status (R5bSizes, the medium agent)", () => {
  test("working: the headline steps down, the time takes minutes, the detail drops first", () => {
    expect(board("working", 1)).toEqual({
      full: "column 44x3 2m",
      half: "column 28x2 2m",
      third: "row 22x1… 2m",
      quarter: "row 17x1… 2m",
      strip: "row - -",
    });
  });

  test("an ask keeps its buttons down to a third; below, the ordinary row", () => {
    expect(board("ask", 1)).toEqual({
      full: "ask:full 28x2 1m",
      half: "ask:half 17x2 -",
      third: "ask:third 15x1… -",
      quarter: "row 17x1… 1m",
      strip: "row - 1m",
    });
  });

  test("done: the big icon at full screen, the ordinary byline below", () => {
    expect(board("done", 1)).toEqual({
      full: "outcome 28x2 now detail",
      half: "column 28x2 -",
      third: "row 22x1… -",
      quarter: "row 17x1 -",
      strip: "row - -",
    });
  });

  test("failed, warning and info take the same forms", () => {
    expect(board("failed", 1)).toEqual({
      full: "outcome 28x3 now",
      half: "column 22x2 -",
      third: "row 22x1… -",
      quarter: "row 17x1… -",
      strip: "row - -",
    });
    expect(board("warning", 1).full).toBe("outcome 28x2 3m detail");
    expect(board("info", 1)).toEqual({
      full: "outcome 28x3 8m",
      half: "column 22x2… 8m",
      third: "row 22x1… 8m",
      quarter: "row 17x1… 8m",
      strip: "row - -",
    });
  });

  test("the badge goes with the mark; an ask with a question wears the OS's question", () => {
    const badge = (look: Look) => lay(agentSpec(look, "api", HEADS[look][0]!), 119).badge;
    expect(badge("working")).toBeUndefined();
    expect(badge("ask")).toBe("question");
    expect(badge("done")).toBe("check");
    expect(badge("failed")).toBe("cross");
    expect(badge("warning")).toBe("warning");
    expect(badge("info")).toBe("info");
  });
});

describe("the drop order with short, medium and long names and headlines (R5bLen*)", () => {
  test("working", () => {
    expect(board("working", 0)).toEqual({
      full: "column 44x2 2m 14s detail",
      half: "column 28x1 2m 14s",
      third: "row 28x1 2m 14s",
      quarter: "row 17x1 2m 14s",
      strip: "row 15x1 -",
    });
    expect(board("working", 2)).toEqual({
      full: "column 28x3 - name… detail",
      half: "column 22x2… - name…",
      third: "row 22x1… - name…",
      quarter: "row 17x1… - name…",
      strip: "row - - name…",
    });
  });

  test("an ask", () => {
    expect(board("ask", 0)).toEqual({
      full: "ask:full 36x2 1m 05s",
      half: "ask:half 17x1 -",
      third: "ask:third 15x1 -",
      quarter: "row 17x1 1m 05s",
      strip: "row 15x1 -",
    });
    expect(board("ask", 2)).toEqual({
      full: "ask:full 22x3 - name…",
      half: "ask:half 15x2… -",
      third: "ask:third 15x1… -",
      quarter: "row 17x1… - name…",
      strip: "row - - name…",
    });
  });

  test("done", () => {
    expect(board("done", 0)).toEqual({
      full: "outcome 44x2 now",
      half: "column 32x1 now",
      third: "row 28x1 now",
      quarter: "row 17x1 now",
      strip: "row 15x1 -",
    });
    expect(board("done", 2)).toEqual({
      full: "outcome 28x3 - name…",
      half: "column 22x2… - name…",
      third: "row 22x1… - name…",
      quarter: "row 17x1… - name…",
      strip: "row - - name…",
    });
  });

  test("crossed strips: the headline stays while ten of its characters fit, else the time", () => {
    const strip = (look: Look, name: number, head: number) => {
      const l = lay(agentSpec(look, NAMES[name]!, HEADS[look][head]!), 34);
      return [
        lineTexts(textDraw(l, "name"))[0],
        lineTexts(textDraw(l, "headline"))[0] ?? null,
        lineTexts(textDraw(l, "byline/time"))[0] ?? null,
      ];
    };
    expect(strip("working", 0, 2)).toEqual(["api", "Migrating the…", null]);
    expect(strip("working", 1, 0)).toEqual(["shrimp-firmware", null, null]);
    expect(strip("ask", 1, 0)).toEqual(["shrimp-firmware", null, "1m"]);
    expect(strip("done", 0, 2)).toEqual(["api", "Session store…", null]);
  });

  test("the name is cut only after the time is gone; the headline is never dropped above a strip", () => {
    for (const look of Object.keys(HEADS) as Look[])
      for (const i of [0, 1, 2])
        for (const s of SIZES) {
          const l = lay(agentSpec(look, NAMES[i]!, HEADS[look][i]!), HEIGHT[s]);
          const name = lineTexts(textDraw(l, "name"))[0] ?? "";
          if (name.includes("…")) expect(textDraw(l, "byline/time")).toBeUndefined();
          if (s !== "strip") expect(textDraw(l, "headline")).toBeDefined();
        }
  });
});

describe("the byline", () => {
  test("icon, badge, name and time keep their keys at every size (they morph)", () => {
    const spec = agentSpec("done", "api", "Tests pass");
    for (const s of SIZES) {
      const keys = lay(spec, HEIGHT[s]).draws.map((d) => d.key);
      expect(keys).toContain("byline/icon");
      expect(keys).toContain("byline/badge");
      expect(keys).toContain("name");
    }
  });

  test("one icon size, 22, from a half to the strip; 56 only for the full-screen outcome", () => {
    const size = (spec: WidgetSpec, h: number) =>
      (lay(spec, h).draws.find((d) => d.key === "byline/icon") as GlyphDraw).w;
    for (const look of ["working", "ask", "done"] as Look[])
      for (const s of SIZES) {
        const want = s === "full" && look === "done" ? 56 : 22;
        expect(size(agentSpec(look, "api", HEADS[look][0]!), HEIGHT[s])).toBe(want);
      }
  });

  test("the shrimp takes its heavier cut at 22 and the regular one at 56; kinds pick icons", () => {
    const glyph = (spec: WidgetSpec, h: number) =>
      (lay(spec, h).draws.find((d) => d.key === "byline/icon") as GlyphDraw).glyph;
    expect(glyph(agentSpec("done", "api", "Tests pass"), 119)).toBe("kindAgent");
    expect(glyph(agentSpec("done", "api", "Tests pass"), 240)).toBe("kindAgentLarge");
    const { widget, now } = ladder("ladder-timer", "pasta");
    expect(
      (
        layoutWidget(
          resolveWidget(widget, now),
          { w: 240, h: 60 },
          { measure: estimateMeasure },
        ).draws.find((d) => d.key === "byline/icon") as GlyphDraw
      ).glyph,
    ).toBe("kindTimer");
  });

  test("with a cross the icon is pale and the badge is the accent", () => {
    const l = lay(agentSpec("failed", "api", "3 tests fail"), 119);
    const icon = l.draws.find((d) => d.key === "byline/icon") as GlyphDraw;
    const badge = l.draws.find((d) => d.key === "byline/badge") as GlyphDraw;
    expect(icon.colors.body).toBe(l.colors.dim);
    expect(badge.glyph).toBe("badgeCross");
    expect(badge.colors.badge).toBe(l.colors.accent);
  });

  test("a ticking since keeps its size: the short form reserves its widest shape", () => {
    const spec = agentSpec("working", "shrimp-firmware", "Fixing the login redirect");
    (spec.elements.widget!.props as Record<string, unknown>).since = {
      $elapsed: "2026-12-04T09:00:00Z",
    };
    const start = Date.parse("2026-12-04T09:00:00Z");
    const forms = new Set<string>();
    for (let s = 60; s < 600; s += 7) {
      const t = lineTexts(textDraw(lay(spec, 240, start + s * 1000), "byline/time"))[0]!;
      forms.add(/^\d+m$/.test(t) ? "short" : "long");
    }
    expect([...forms]).toEqual(["short"]); // "shrimp-firmware" leaves room for "9m", never "9m 59s"
  });
});

describe("the ask in a half and a third (R5bMoments)", () => {
  const buttons = (l: Layout) =>
    l.draws.filter((d): d is RectDraw => d.kind === "rect" && /option\d\/button$/.test(d.key!));

  test("a half: the question beside the icon, no name, buttons of 40 that take touches", () => {
    const l = lay(agentSpec("ask", "docs", "Delete the dist folder?"), 119);
    expect(l.ask).toBe("half");
    expect(textDraw(l, "name")).toBeUndefined();
    expect(buttons(l).map((b) => b.h)).toEqual([40, 40]);
    expect(l.hits.map((h) => h.value)).toEqual(["keep", "delete"]);
    const q = textDraw(l, "headline")!;
    expect(q.x).toBeGreaterThan(30 + 22);
  });

  test("a third: one line of question and buttons of 34 with 15-unit labels", () => {
    const l = lay(agentSpec("ask", "docs", "Run the migration on the staging server?"), 79);
    expect(l.ask).toBe("third");
    expect(buttons(l).map((b) => b.h)).toEqual([34, 34]);
    expect(textDraw(l, "headline")!.lines).toHaveLength(1);
    expect(textDraw(l, "choice/option0/text")!.lines[0]![0]!.size).toBe(15);
  });

  test("an opened pane (120 usable or more): the byline, two lines, buttons of 40", () => {
    const l = lay(agentSpec("ask", "docs", "Delete the dist folder?"), 168);
    expect(l.ask).toBe("opened");
    expect(textDraw(l, "name")).toBeDefined();
    expect(buttons(l).map((b) => b.h)).toEqual([40, 40]);
  });

  test("full: buttons of 46; a question still cut takes four lines and buttons of 40", () => {
    expect(buttons(lay(agentSpec("ask", "api", "Delete dist?"), 240)).map((b) => b.h)).toEqual([
      46, 46,
    ]);
    const long = lay(
      agentSpec("ask", "api", "Run every migration of the whole staging server?"),
      240,
    );
    expect(buttons(long).map((b) => b.h)).toEqual([40, 40]);
    expect(textDraw(long, "headline")!.lines).toHaveLength(4);
  });

  test("no buttons below a third", () => {
    for (const h of [59, 34])
      expect(lay(agentSpec("ask", "docs", "Delete it?"), h).hits).toEqual([]);
  });

  test("a reminder that asks no question has no question badge (R5bMixed)", () => {
    const card = agentSpec("ask", "Reminders", "Take the trash out");
    (card.elements.widget!.props as Record<string, unknown>).kind = "reminder";
    expect(lay(card, 119).badge).toBeUndefined();
    expect(lay(card, 119).ask).toBe("half");
  });
});

describe("the answered state", () => {
  test("the chosen button is filled with a check, the other dimmed to the opaque off colour", () => {
    const { widget, now } = ladder("split-in-motion", "fix-auth");
    const key = Object.keys(widget.elements).find((k) => widget.elements[k]!.type === "Choice")!;
    const size = { w: 240, h: 240 };
    const before = layoutWidget(resolveWidget(widget, now), size, { measure: estimateMeasure });
    expect(before.hits.filter((h) => h.key === key)).toHaveLength(2);
    const answered = withAnswer(widget, { element: key, value: "yes" });
    const l = layoutWidget(resolveWidget(answered, now), size, { measure: estimateMeasure });
    expect(l.hits.filter((h) => h.key === key)).toEqual([]);
    const byKey = (k: string) => l.draws.find((d) => d.key === `${key}/${k}`);
    expect(byKey("option1/check")).toMatchObject({ kind: "glyph", glyph: "markCheck" });
    expect((byKey("option1/button") as RectDraw).fill).toBe(l.colors.accent);
    const dimmed = byKey("option0/button") as RectDraw;
    expect(dimmed.fill).toBeUndefined();
    expect(dimmed.stroke).toBe(l.colors.off);
    expect(l.colors.off).toBe("#C9502C"); // on orange: the track colour, opaque
    expect(byKey("option0/check")).toBeUndefined();
  });

  test("a label too long to sit beside the check gives way to it; in a third too", () => {
    const spec = agentSpec("ask", "docs", "Delete the dist folder?");
    for (const [h, value, i, alone] of [
      [119, "delete", 1, true],
      [79, "keep", 0, false],
    ] as const) {
      const l = lay(withAnswer(spec, { element: "choice", value }), h);
      expect(l.draws.some((d) => d.key === `choice/option${i}/check`)).toBe(true);
      expect(l.draws.some((d) => d.key === `choice/option${i}/text`)).toBe(!alone);
    }
  });
});

describe("strips and rows of value widgets", () => {
  const valueSpec = (value: string, unit?: string): WidgetSpec =>
    ({
      schemaVersion: SCHEMA_VERSION,
      root: "widget",
      elements: {
        widget: {
          type: "Widget",
          props: { status: "calm", kind: "mail" },
          children: ["value", ...(unit ? ["unit"] : []), "name"],
        },
        value: { type: "Value", props: { text: value } },
        ...(unit ? { unit: { type: "Unit", props: { text: unit } } } : {}),
        name: { type: "Label", props: { text: "Mail" } },
      },
    }) as unknown as WidgetSpec;

  test("one row: icon, name … value; the unit rides smaller above the strip", () => {
    const at = (h: number) => textDraw(lay(valueSpec("3", "unread"), h), "value")!.lines[0]!;
    expect(at(79).map((r) => [r.text, r.size])).toEqual([
      ["3", 28],
      ["\u2009unread", 14],
    ]);
    expect(at(34).map((r) => [r.text, r.size])).toEqual([
      ["3", 15],
      ["\u2009unread", 15],
    ]);
  });

  test("a value widget at full and half: the byline over the value at 72 and 48", () => {
    expect(textDraw(lay(valueSpec("12:40"), 240), "value")!.lines[0]![0]!.size).toBe(72);
    expect(textDraw(lay(valueSpec("12:40"), 119), "value")!.lines[0]![0]!.size).toBe(48);
  });
});

describe("every scenario widget lays out at every size", () => {
  test("the hero (or a List, the content beside it) never drops above a strip; nothing is drawn below 14 units", () => {
    for (const id of Object.keys(scenarios)) {
      const s = validateScenario(scenarios[id]).scenario as Scenario;
      for (const [key, w] of Object.entries(s.widgets))
        for (const st of STEPS) {
          const l = layoutWidget(
            resolveWidget(w, Date.parse(s.start)),
            { w: 240, h: st.size },
            {
              measure: spaceGroteskMeasure,
            },
          );
          for (const d of l.draws)
            if (d.kind === "text")
              for (const r of d.lines.flat())
                expect([key, st.name, r.size >= 14]).toEqual([key, st.name, true]);
          // A List is the content (#95): below a half its next row takes the headline's place.
          const els = Object.values(w.elements);
          const hero =
            els.find((e) => e.type === "List") ??
            els.find((e) => e.type === "Headline" || e.type === "Value");
          if (hero && st.name !== "strip" && l.arrangement !== "celebrate")
            expect([key, st.name, l.shown.some((e) => e.type === hero.type)]).toEqual([
              key,
              st.name,
              true,
            ]);
        }
    }
  });
});

describe("the hub's agent widget", () => {
  test("its headline and the shrimp show at every size", () => {
    const now = Date.parse("2026-12-04T18:00:00Z");
    const spec = agentWidget({
      project: "openshrimp",
      state: "working",
      headline: "Fix the login redirect",
      detail: "Bash · bun test",
      since: now - 90_000,
    });
    for (const st of STEPS) {
      const l = layoutWidget(
        resolveWidget(spec, now),
        { w: 240, h: st.size },
        { measure: estimateMeasure },
      );
      expect((l.draws.find((d) => d.key === "byline/icon") as GlyphDraw).glyph).toBe("kindAgent");
    }
  });
});

describe("pane sizes", () => {
  test("a size takes the largest step it reaches, stack gaps included", () => {
    expect(stepFor({ w: 240, h: 240 })).toBe("full");
    expect(stepFor({ w: 240, h: 200 })).toBe("half");
    expect(stepFor({ w: 240, h: 119 })).toBe("half"); // two panes and a gap
    expect(stepFor({ w: 240, h: 78.67 })).toBe("third");
    expect(stepFor({ w: 240, h: 58.5 })).toBe("quarter"); // four panes and three gaps
    expect(stepFor({ w: 240, h: 34 })).toBe("strip");
    expect(stepFor({ w: 240, h: 20 })).toBe("strip");
  });

  test("in-between heights render with the step below them", () => {
    for (const h of [100, 150, 200, 45]) {
      const l = layout("ladder-timer", "pasta", { w: 240, h });
      expect(l.step).toBe(stepFor({ w: 240, h }));
      expect(l.shown.some((e) => e.type === "Value")).toBe(true);
    }
  });

  test("the value never drops, even in a pane too small for anything", () => {
    for (const id of ["ladder-timer", "ladder-checklist", "ladder-temperature"]) {
      const key = Object.keys((validateScenario(scenarios[id]).scenario as Scenario).widgets)[0]!;
      for (const h of [12, 34, 70, 110]) {
        expect(layout(id, key, { w: 240, h }).shown.some((e) => e.type === "Value")).toBe(true);
      }
    }
  });

  test("a narrow column keeps only value and label", () => {
    const l = layout("ladder-temperature", "living-room", { w: 58, h: 240 });
    expect(l.arrangement).toBe("narrow");
    expect(l.shown.map((e) => e.type).sort()).toEqual(["Label", "Unit", "Value"]);
  });
});

describe("the bar as the bottom edge", () => {
  test("runs between the corner radii, never under a rounded corner", () => {
    for (const [h, r] of [
      [60, 18],
      [34, 12],
      [58.5, 46],
    ] as const) {
      const l = layout("ladder-timer", "pasta", { w: 240, h }, r);
      const edge = l.draws.find(
        (d): d is RectDraw => d.kind === "rect" && d.y + d.h === h && d.r === 0,
      );
      expect(edge).toBeDefined();
      expect(edge!.x).toBe(r);
      expect(edge!.x + edge!.w).toBeLessThanOrEqual(240 - r);
    }
  });

  test("square corners (a middle pane) give the full width", () => {
    const l = layout("ladder-timer", "pasta", { w: 240, h: 60 });
    const edge = l.draws.find((d): d is RectDraw => d.kind === "rect" && d.y + d.h === 60);
    expect(edge!.x).toBe(0);
  });
});

/** A working agent with a Detail that ends in an elapsed time (the version-1 agent's detail). */
function timedAgent(detail: string, start: number): WidgetSpec {
  const since = new Date(start).toISOString().replace(".000Z", "Z");
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: { status: "working", kind: "agent" },
        children: ["state", "name", "detail"],
      },
      state: { type: "Headline", props: { text: "Pushing the fix" } },
      name: { type: "Label", props: { text: "openshrimp" } },
      detail: { type: "Detail", props: { text: [detail, { $elapsed: since }] } },
    },
  } as unknown as WidgetSpec;
}

describe("time values keep their fit while they tick", () => {
  const textOf = (l: ReturnType<typeof layoutWidget>, key: string) => {
    const d = l.draws.find((x) => x.kind === "text" && x.key === key);
    return d && d.kind === "text" ? d.lines.flat() : [];
  };

  test("a Detail with an elapsed time: cut (or whole) the same way every second, the time whole", () => {
    const start = Date.parse("2026-12-04T09:00:00Z");
    let cutSomewhere = false;
    let wholeSomewhere = false;
    // Details of every length around where a full pane starts to cut them.
    const long = "Bash · git push origin";
    for (let n = 4; n <= long.length; n++) {
      const spec = timedAgent(long.slice(0, n), start);
      const heads = new Set<string>();
      // 1m 0s … 9m 59s: one shape (#m ##s).
      for (let s = 60; s < 600; s += 7) {
        const now = start + s * 1000;
        const resolved = resolveWidget(spec, now);
        const l = layoutWidget(resolved, { w: 240, h: 240 }, { measure: estimateMeasure });
        const text = textOf(l, "detail")
          .map((r) => r.text)
          .join("");
        const time = resolved.times![0]!;
        expect(text.endsWith(` · ${time}`)).toBe(true);
        heads.add(text.slice(0, -time.length));
      }
      expect([...heads]).toHaveLength(1);
      if ([...heads][0]!.includes("…")) cutSomewhere = true;
      else wholeSomewhere = true;
    }
    expect(wholeSomewhere).toBe(true);
    expect(cutSomewhere).toBe(true);
  });

  test("a countdown Value keeps its size and is never cut while it ticks", () => {
    const { widget, now } = ladder("ladder-timer", "pasta");
    for (const size of [
      { w: 240, h: 240 },
      { w: 240, h: 120 },
      { w: 120, h: 120 },
      { w: 240, h: 80 },
      { w: 240, h: 34 },
      { w: 96, h: 96 },
    ]) {
      const sizes = new Set<number>();
      // 12:40 … 10:01: one shape (##:##).
      for (let s = 0; s < 159; s++) {
        const l = layoutWidget(resolveWidget(widget, now + s * 1000), size, {
          measure: estimateMeasure,
        });
        const runs = textOf(l, "value");
        expect(runs.some((r) => r.text.includes("…"))).toBe(false);
        sizes.add(runs[0]?.size ?? 0);
      }
      expect([...sizes]).toHaveLength(1);
    }
  });

  test("a text cut before a time it ends with keeps the space before the time", () => {
    const start = Date.parse("2026-12-04T09:00:00Z");
    const spec = timedAgent("Bash", start);
    const resolved = resolveWidget(spec, start + 192_000);
    const d = resolved.elements.detail!.props as { text: string };
    // A text that ends with a time after a space, not after a Detail's " · ".
    d.text = `Waiting for the build to finish since ${resolved.times![0]}`;
    const l = layoutWidget(resolved, { w: 240, h: 240 }, { measure: estimateMeasure });
    const text = textOf(l, "detail")
      .map((r) => r.text)
      .join("");
    expect(text).toContain("…");
    expect(text.endsWith("… 3m 12s")).toBe(true);
  });

  test("a time is one word: it never wraps across lines", () => {
    const start = Date.parse("2026-12-04T09:00:00Z");
    const spec = timedAgent("a", start);
    spec.elements.state = { type: "Value", props: { text: { $elapsed: "2026-12-04T09:00:00Z" } } };
    const l = layoutWidget(
      resolveWidget(spec, start + 192_000),
      { w: 240, h: 240 },
      {
        measure: estimateMeasure,
      },
    );
    const d = l.draws.find((x) => x.kind === "text" && x.key === "state");
    expect(d && d.kind === "text" && d.lines.map((ln) => ln.map((r) => r.text).join(""))).toEqual([
      "3m 12s",
    ]);
  });
});

describe("a List is the content (#95)", () => {
  const todo = (children: string[]) =>
    ({
      schemaVersion: 2,
      root: "w",
      elements: {
        w: { type: "Widget", props: { status: "calm" }, children },
        h: { type: "Headline", props: { text: "1 of 3 done" } },
        l: {
          type: "List",
          props: {
            rows: [
              { text: "Dentist", state: "done" },
              { text: "Rent", state: "todo" },
              { text: "Plants", state: "todo" },
            ],
          },
        },
        n: { type: "Label", props: { text: "Todo" } },
      },
    }) as WidgetSpec;
  const at = (spec: WidgetSpec, h: number) =>
    layoutWidget(spec, { w: 240, h }, { measure: estimateMeasure });
  const rows = (l: ReturnType<typeof at>) =>
    l.draws.filter((d) => d.kind === "text" && d.key?.startsWith("l/row")).length;
  const size = (l: ReturnType<typeof at>, key: string) =>
    l.draws.find((d) => d.kind === "text" && d.key?.startsWith(key)) as
      | { lines: { size: number }[][] }
      | undefined;

  test("beside a headline: the headline is a 17 caption, the rows take the room", () => {
    const full = at(todo(["h", "l", "n"]), 240);
    expect(size(full, "h")!.lines[0]![0]!.size).toBe(17);
    expect(rows(full)).toBe(3);
    const half = at(todo(["h", "l", "n"]), 120);
    expect(size(half, "h")!.lines[0]![0]!.size).toBe(17);
    expect(rows(half)).toBe(1);
  });

  test("alone: four rows fit at full (as many as it has), two at half", () => {
    expect(rows(at(todo(["l", "n"]), 240))).toBe(3);
    // The real half is 119 (a pane gap): the list gives up its gap above for the byline's
    // (#95 review); beside a caption one row.
    expect(rows(at(todo(["l", "n"]), 119))).toBe(2);
    expect(rows(at(todo(["h", "l", "n"]), 119))).toBe(1);
  });

  test("below a half the next row (the first not done) takes the second line; a strip drops it", () => {
    for (const h of [80, 60]) {
      const l = at(todo(["h", "l", "n"]), h);
      expect(l.draws.some((d) => d.key === "l/row1/text")).toBe(true);
      expect(rows(l)).toBe(1);
    }
    expect(rows(at(todo(["h", "l", "n"]), 34))).toBe(0);
  });

  test("all done: the last rows at every size, as a third and a quarter show the last (#95 review)", () => {
    const done = todo(["h", "l", "n"]);
    const l = done.elements.l as unknown as { props: { rows: { text: string; state: string }[] } };
    l.props.rows = ["Dentist", "Rent", "Plants", "Insurance", "Taxes"].map((text) => ({
      text,
      state: "done",
    }));
    const texts = (h: number) =>
      at(done, h)
        .draws.filter((d) => d.kind === "text" && d.key?.startsWith("l/row"))
        .map((d) => d.key);
    expect(texts(240)).toEqual(["l/row2/text", "l/row3/text", "l/row4/text"]);
    for (const h of [119, 80, 60]) expect(texts(h)).toEqual(["l/row4/text"]);
  });

  test("the keep-order does not matter: the list keeps its place either way", () => {
    expect(rows(at(todo(["l", "h", "n"]), 120))).toBe(rows(at(todo(["h", "l", "n"]), 120)));
  });
});
