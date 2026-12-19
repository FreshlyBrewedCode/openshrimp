import { expect, test } from "bun:test";
import { validateWidget } from "@openshrimp/schema";
import { rosterIn } from "../sim/touch.ts";
import { spaceGroteskMeasure as measure } from "./advances.ts";
import { layoutQuestionGrid, layoutWidget, type GridAgent, type Layout } from "./layout.ts";

function draw(states: GridAgent["state"][], pointer?: number, h = 240, w = 240) {
  return layoutQuestionGrid(
    {
      project: "a-very-long-project-name",
      pointer,
      agents: states.map((state) => ({
        state,
        headline: "Supercalifragilisticexpialidocious?",
        since: "2m",
      })),
    },
    { w, h },
    { measure },
  );
}

const part = (l: Layout, key: string) => l.draws.find((d) => d.key === key);
function text(l: Layout, key: string) {
  const d = part(l, key);
  if (d?.kind !== "text") throw new Error(key);
  return d.lines.map((line) => line.map((r) => r.text).join("")).join(" ");
}

test("only explicit waits count, and the head follows the pointed agent", () => {
  const states: GridAgent["state"][] = [
    "attention",
    "asking",
    "deferred",
    "failed",
    "done",
    "asking",
    "working",
  ];
  const l = draw(states)!;
  expect(part(l, "agents/fill")).toMatchObject({ h: 142, fill: "#FF6A3D" });
  expect(l.surface).toBe("black");
  expect(l.questionHead).toEqual({ x: 0, y: 0, w: 240, h: 142 });
  expect(text(l, "byline/time")).toBe("1 of 2");
  expect(part(l, "agents/item0/badge")).toBeUndefined();
  for (const [i, glyph, badge] of [
    [1, "badgeQuestion", "#FF6A3D"],
    [2, "badgeQuestion", "#F4EFE8"],
    [3, "badgeCross", "#FF6A3D"],
    [4, "badgeCheck", "#F4EFE8"],
  ]) {
    expect(part(l, `agents/item${i}/badge`)).toMatchObject({ glyph, colors: { badge } });
  }
  for (const [i, badge] of [
    [0, undefined],
    [2, "question"],
    [4, "check"],
  ] as const) {
    const p = draw(states, i)!;
    expect(p.surface).toBe("black");
    expect(p.questionHead).toBeUndefined();
    expect(p.badge).toBe(badge);
    expect(part(p, "agents/fill")).toBeUndefined();
    expect(part(p, "agents/item1/badge")).toEqual(part(l, "agents/item1/badge"));
  }
  expect(text(draw(states, 5, 119)!, "byline/time")).toBe("2 of 2");
  const single = draw(["asking"])!;
  expect(single.surface).toBe("orange");
  expect(single.questionHead).toEqual({ x: 0, y: 0, w: 240, h: 240 });
  expect(part(single, "agents/pointer")).toBeUndefined();
  expect(draw([])).toBeUndefined();
  expect(draw(Array(13).fill("asking"))).toBeUndefined();
  expect(draw(["asking"], 1)).toBeUndefined();
});

test("roster taps follow the painted icons and +N cell", () => {
  for (const n of [2, 3, 7, 12]) {
    const l = draw(Array(n).fill("asking"), n - 1)!;
    for (let i = 0; i < n; i++) {
      const d = part(l, `agents/item${i}/icon`);
      if (d?.kind !== "glyph") throw new Error("missing icon");
      expect(rosterIn(l, d.x + d.w / 2, d.y + d.h / 2)).toBe(i);
    }
    expect(rosterIn(l, 45, 120)).toBeNull();
  }
  for (let i = 0; i < 12; i++) {
    const grid = draw(Array(12).fill("asking"), i)!;
    const bar = part(grid, "agents/pointer");
    if (bar?.kind !== "rect") throw new Error("missing pointer");
    for (const dy of [0, bar.h / 2, bar.h - 0.1])
      expect(rosterIn(grid, bar.x + bar.w / 2, bar.y + dy)).toBe(i);
  }
  const half = draw(Array(12).fill("asking"), 11, 119)!;
  expect(text(half, "agents/more")).toBe("+7");
  expect(rosterIn(half, 195, 94)).toBe(5);
  expect(rosterIn(half, 45, 74)).toBeNull();
});

test("a long word and a double digit count fit every step", () => {
  const all = Array(12).fill("asking");
  for (const h of [240, 168, 119, 79, 59, 34, 30]) {
    const l = draw(all, 11, h)!;
    expect(l.hits).toEqual([]);
    expect(text(l, "byline/time")).toBe(h <= 34 ? "12 ask" : "12 of 12");
    expect(text(l, "agents/name")).toEndWith("…");
    if (h <= 34) expect(part(l, "agents")).toBeUndefined();
    else expect(text(l, "agents")).toEndWith("…");
    if (h < 119) {
      expect(l.surface).toBe("orange");
      expect(part(l, "agents/pointer")).toBeUndefined();
    }
    for (const d of l.draws)
      if (d.kind === "text") {
        expect(d.x).toBeGreaterThanOrEqual(30);
        expect(d.x + d.w).toBeLessThanOrEqual(210.01);
        expect(d.y).toBeGreaterThanOrEqual(0);
        expect(d.y + d.lineHeight * d.lines.length).toBeLessThanOrEqual(h);
        for (const line of d.lines)
          for (const r of line)
            expect(measure(r.text, r.size, r.weight, r.letterSpacing)).toBeLessThanOrEqual(
              d.w + 0.01,
            );
      }
  }
  for (const w of [119, 79, 59, 30]) {
    const l = draw(all, 0, 240, w)!;
    expect(l.draws.every((d) => d.kind === "glyph" && d.x >= 0 && d.x + d.w <= w)).toBe(true);
    expect(rosterIn(l, w / 2, 120)).toBeNull();
  }
});

test("widget data cannot supply a question grid", () => {
  const item = { id: "a", name: "shop", headline: "Allow?", status: "needs-you" };
  const spec = (props: unknown) => ({
    schemaVersion: 2,
    root: "root",
    elements: {
      root: { type: "Widget", props: { kind: "agent", status: "working" }, children: ["grid"] },
      grid: { type: "Entities", props },
    },
  });
  expect(validateWidget(spec({ items: [item], questions: [{ state: "asking" }] })).ok).toBe(false);
  expect(validateWidget(spec({ items: [{ ...item, state: "asking" }] })).ok).toBe(false);
  const old = validateWidget(spec({ items: [item] })).widget!;
  const l = layoutWidget(old, { w: 240, h: 240 }, { measure, surface: "black" });
  expect(part(l, "grid/fill")).toBeUndefined();
  expect(part(l, "grid/pointer")).toBeUndefined();
  expect(l.badge).toBeUndefined();
  expect(part(l, "grid/item0/name")).toBeDefined();
});
