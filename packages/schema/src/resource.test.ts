import { expect, test } from "bun:test";
import { LIST_ROWS_MAX, LIST_TEXT_MAX } from "./catalog.ts";
import { ResourceSchema } from "./resource.ts";
import { evaluateTime } from "./time.ts";

const version = {
  resourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  generation: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  revision: 1,
};
const row = { rowId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", text: "Rice", done: false };
const list = { ...version, kind: "list", rows: [row] };
const valid = (value: unknown) => ResourceSchema.safeParse(value).success;

test("resource state has no view, authority, private state or name-based references", () => {
  expect(valid(list)).toBe(true);
  for (const extra of [
    { sender: "app" },
    { deliveryId: version.resourceId },
    { widgetId: "shopping" },
    { $state: "/store" },
    { resourceId: "shopping" },
    { generation: "shopping" },
    { revision: 0 },
    { revision: 1.1 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
  ])
    expect(valid({ ...list, ...extra })).toBe(false);
  expect(valid({ ...list, kind: "retired" })).toBe(false);
});

test("rows fit List, have unique canonical identities and use plain text", () => {
  const full = Array.from({ length: LIST_ROWS_MAX }, (_, i) => ({
    rowId: `aaaaaaaa-aaaa-4aaa-8aaa-${i.toString(16).padStart(12, "0")}`,
    text: "a".repeat(LIST_TEXT_MAX),
    done: false,
  }));
  expect(valid({ ...list, rows: full })).toBe(true);
  for (const rows of [[], [...full, row], [row, row], [row, { ...row, text: "Beans" }]])
    expect(valid({ ...list, rows })).toBe(false);
  for (const extra of [
    { rowId: "Rice" },
    { rowId: row.rowId.toUpperCase() },
    { text: "a".repeat(LIST_TEXT_MAX + 1) },
    { text: " " },
    { text: "a\nb" },
    { text: { $state: "/item" } },
    { done: 1 },
    { state: "current" },
  ])
    expect(valid({ ...list, rows: [{ ...row, ...extra }] })).toBe(false);
});

test("a countdown uses a zoned device timestamp and reaches zero without changing status", () => {
  const timer = {
    ...version,
    kind: "countdown",
    status: "running",
    deadline: "2026-12-18T13:00:00.125+01:00",
  };
  expect(valid(timer)).toBe(true);
  const due = Date.parse("2026-12-18T12:00:00.125Z");
  expect(evaluateTime({ $countdown: timer.deadline }, due - 1)).toBe("0:01");
  expect(evaluateTime({ $countdown: timer.deadline }, due)).toBe("0:00");
  expect(timer.status).toBe("running");
  for (const deadline of [
    "2026-12-18T12:00:00",
    "2026-12-18T12:00Z",
    "2026-02-31T12:00:00Z",
    "2026-12-18T12:00:00.0001Z",
    { $state: "/end" },
    due,
  ])
    expect(valid({ ...timer, deadline })).toBe(false);
  expect(valid({ ...timer, status: "paused" })).toBe(false);
});
