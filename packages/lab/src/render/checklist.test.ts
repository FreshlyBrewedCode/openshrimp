import { expect, test } from "bun:test";
import { renderable } from "../device/renderable.ts";
import { spaceGroteskMeasure } from "./advances.ts";
import { rowSlot, type Checklist } from "./checklist.ts";
import { layoutWidget } from "./layout.ts";

function draw(checklist?: Checklist) {
  const rows = ["Potatoes", "Olive oil", "Whole wheat crackers", "Lemons", "Lemons"].map(
    (text, i) => ({ text, state: i === 0 ? "done" : i === 1 ? "current" : "todo" }),
  );
  const widget = renderable({
    status: "calm",
    elements: [
      { key: "list", type: "List", props: { rows } },
      { key: "label", type: "Label", props: { text: "Checklist" } },
    ],
  });
  return layoutWidget(widget, { w: 240, h: 240 }, { measure: spaceGroteskMeasure, checklist })
    .draws;
}

test("fixed 44-unit slots span dot and text and keep their original keys on a short last page", () => {
  const page = draw({ first: 0 });
  for (const [i, y] of [48, 92, 136, 180].entries()) {
    expect(rowSlot(30, y)).toBe(i);
    expect(rowSlot(209, y + 43)).toBe(i);
    expect(rowSlot(210, y)).toBeNull();
    expect(page.find((d) => d.key === `list/row${i}/dot`)).toMatchObject({
      kind: "rect",
      x: 30,
      y: y + 14,
    });
  }
  expect(rowSlot(120, 47)).toBeNull();
  expect(rowSlot(120, 224)).toBeNull();
  expect(page.find((d) => d.key === "list/row2/text")).toMatchObject({
    x: 56,
    lines: [[{ text: "Whole wheat", size: 15 }], [{ text: "crackers", size: 15 }]],
  });
  const last = draw({ first: 4 });
  expect(last.find((d) => d.key === "list/row4/dot")).toMatchObject({ y: 62 });
  expect(last.find((d) => d.key === "byline/time")).toMatchObject({ lines: [[{ text: "5/5" }]] });
  expect(last.filter((d) => d.key?.endsWith("/dot"))).toHaveLength(1);
  expect(draw().some((d) => d.key === "byline/time")).toBe(false);
  const rows = (items: typeof page) => items.filter((d) => d.key?.startsWith("list/"));
  expect(rows(draw({ first: 0, feedback: ["List changed.", "Check again."] }))).toEqual(rows(page));
});
