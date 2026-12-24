import { expect, test } from "bun:test";
import { spaceGroteskMeasure as measure } from "./advances.ts";
import { layoutQuestionCard, type Layout } from "./layout.ts";

function lines(l: Layout, key: string) {
  const d = l.draws.find((d) => d.key === key);
  if (d?.kind !== "text") throw new Error(key);
  return d.lines.map((line) => line.map((r) => r.text).join(""));
}

const card = {
  kind: "reading" as const,
  project: "webshop",
  task: "Rework the checkout",
  position: "1 of 3",
  text: "Which database for the orders?",
  options: ["PostgreSQL", "SQLite", "Keep the files"],
  multiple: false,
  hold: 0,
};

test("R12Answer first version has words and no choice targets", () => {
  const l = layoutQuestionCard(card, measure);
  expect(l.hits).toEqual([]);
  expect(lines(l, "question")).toEqual(["Which database", "for the orders?"]);
  expect(lines(l, "options")).toEqual(["PostgreSQL · SQLite", "or Keep the files"]);
  expect(lines(l, "byline/time")).toEqual(["1 of 3"]);
  expect(lines(l, "later/label")).toEqual(["Later"]);
  expect(l.surface).toBe("orange");
  const gone = layoutQuestionCard({ kind: "gone", project: "webshop" }, measure);
  expect(lines(gone, "gone")).toEqual(["It went on"]);
  expect(gone.surface).toBe("black");
  expect(gone.draws.some((d) => d.key === "later")).toBe(false);
});

test("word cuts reserve the options and position even at the batch limits", () => {
  for (const options of [[], Array<string>(4).fill("every label ".repeat(16))]) {
    const l = layoutQuestionCard(
      {
        ...card,
        project: "a long project ".repeat(6),
        text: "one two three ".repeat(280),
        options,
      },
      measure,
    );
    expect(lines(l, "byline/time")).toEqual(["1 of 3"]);
    expect(lines(l, "question").join(" ")).toMatch(
      /^(one two three )*(one|one two|one two three)…$/,
    );
    if (options.length) expect(lines(l, "options")).toHaveLength(4);
    for (const d of l.draws)
      if (d.kind === "text") {
        expect(d.y + d.lineHeight * d.lines.length).toBeLessThanOrEqual(210);
        for (const line of d.lines)
          expect(
            line.reduce((sum, r) => sum + measure(r.text, r.size, r.weight, r.letterSpacing), 0),
          ).toBeLessThanOrEqual(d.w);
      }
  }
  expect(
    lines(layoutQuestionCard({ ...card, text: "x".repeat(4000) }, measure), "question"),
  ).toEqual(["…"]);
});
