import { expect, test } from "bun:test";
import { Event, OwnerRequest } from "@openshrimp/protocol";
import { Page, evaluateTime } from "@openshrimp/schema";
import { Hub } from "./hub.ts";
import { LivePage } from "./live-page.ts";

test("one deadline, one revision for both writers, independent lifetime", () => {
  const hub = new Hub();
  try {
    const live = new LivePage(hub, 12500);
    const page = live.snapshot();
    const part = page.parts.find((p) => p.type === "Value");
    if (!part?.time) throw Error("missing deadline");
    expect(hub.get("rise")?.spec.elements.remaining?.props).toEqual({ text: part.time });
    expect(evaluateTime(part.time, page.sent)).toBe("0:13");
    expect(evaluateTime(part.time, page.sent + 13000)).toBe("0:00");
    expect(live.check(1, "tomato", true)).toBe(true);
    expect(live.fromDevice("ticks1", 1, false)).toBe(false);
    expect(live.fromDevice("ticks2", 5, true)).toBe(false);
    expect(live.fromDevice("ticks2", 1, false)).toBe(true);
    expect(live.check(2, "cheese", true)).toBe(false);
    expect(live.check(3, "cheese", true)).toBe(true);
    expect(live.check(3, "cheese", true)).toBe(false);
    expect(live.snapshot().parts.find((p) => p.type === "List")?.source?.rev).toBe(4);
    expect(hub.get("shopping")?.spec.elements.count?.props).toEqual({ text: "1 of 3 done" });
    live.removeSources();
    expect(live.fromDevice("ticks4", 0, false)).toBe(false);
    expect(live.snapshot().parts.find((p) => p.type === "List")?.source).toBeNull();
    expect(live.snapshot().parts.find((p) => p.type === "Value")?.time).toBeNull();
    expect(live.snapshot().parts[0]).toEqual(page.parts[0]);
  } finally {
    hub.close();
  }
});

test("strict data and action boundaries", () => {
  const page = {
    version: 1,
    title: "Recipe",
    sent: 1,
    parts: [{ type: "Markdown", text: "A note" }],
  };
  expect(Page.safeParse(page).success).toBe(true);
  for (const part of [
    { type: "Script" },
    { type: "Markdown", text: "Hello", onClick: "call" },
    { type: "Value", label: "Time", time: { $state: "/other" } },
    {
      type: "Bars",
      title: "Data",
      caption: "",
      unit: "",
      points: [
        { label: "a", value: 0 },
        { label: "b", value: -1 },
      ],
    },
  ]) {
    expect(Page.safeParse({ ...page, parts: [part] }).success).toBe(false);
  }
  expect(
    Page.safeParse({ ...page, parts: Array(10).fill({ type: "Markdown", text: "x".repeat(1500) }) })
      .success,
  ).toBe(false);
  const action = { t: "req", id: 1, op: "page-check", rev: 1, row: "basil", done: true };
  expect(OwnerRequest.safeParse(action).success).toBe(true);
  for (const patch of [
    { rev: 0 },
    { row: "../store" },
    { tool: "write" },
    { done: "yes" },
    { widget: "other" },
  ]) {
    expect(OwnerRequest.safeParse({ ...action, ...patch }).success).toBe(false);
  }
  expect(
    Event.safeParse({
      t: "event",
      kind: "list-check",
      widget: "shopping",
      element: "ticks1",
      index: 4,
      done: true,
    }).success,
  ).toBe(false);
});
