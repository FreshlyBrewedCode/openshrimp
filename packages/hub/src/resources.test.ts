import { expect, test } from "bun:test";
import { ResourceRowId, ResourceVersion, type Resource } from "@openshrimp/schema";
import { transitionResource, type ResourceCommand } from "./resources.ts";

const version = ResourceVersion.parse({
  resourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  generation: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  revision: 1,
});
const rowId = ResourceRowId.parse("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
const other = ResourceRowId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
const list: Resource = {
  ...version,
  kind: "list",
  rows: [
    { rowId, text: "Rice", done: false },
    { rowId: other, text: "Rice", done: false },
  ],
};
const set = { ...version, op: "set", rowId: other, done: true } as const;
const timer: Resource = {
  ...version,
  kind: "countdown",
  status: "running",
  deadline: "2026-12-18T13:00:00.125+01:00",
};
const due = Date.parse("2026-12-18T12:00:00.125Z");
const complete = { ...version, op: "complete" } as const;
const cancel = { ...version, op: "cancel" } as const;
const retire = { ...version, op: "retire" } as const;

function apply(current: Resource, edit: ResourceCommand, now = due) {
  const result = transitionResource(current, edit, now);
  if (!result.ok) throw new Error(result.reason);
  return result.next;
}
const refused = <T extends string>(reason: T) => ({ ok: false, reason }) as const;

test("set one row by identity, reject replays and concurrent edits, undo at the new revision", () => {
  const checked = apply(list, set);
  expect(list.rows[1]!.done).toBe(false);
  expect(checked).toEqual({
    ...list,
    revision: 2,
    rows: [list.rows[0]!, { ...list.rows[1]!, done: true }],
  });
  expect(transitionResource(checked, set, due)).toEqual(refused("stale"));
  expect(transitionResource(checked, { ...set, rowId }, due)).toEqual(refused("stale"));
  expect(transitionResource(checked, { ...set, revision: 2 }, due)).toEqual(refused("unchanged"));
  const undone = apply(checked, { ...set, revision: 2, done: false });
  expect(undone).toEqual({ ...list, revision: 3 });
  expect(transitionResource(undone, set, due)).toEqual(refused("stale"));
});

test("neither an identical replacement nor a new generation accepts an old command", () => {
  const replacement = ResourceVersion.parse({
    resourceId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    generation: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    revision: 2,
  });
  for (const change of [
    { generation: replacement.generation },
    { resourceId: replacement.resourceId },
    { revision: replacement.revision },
  ]) {
    expect(transitionResource({ ...list, ...change }, set, due)).toEqual(refused("stale"));
    expect(transitionResource(timer, { ...complete, ...change }, due)).toEqual(refused("stale"));
    expect(transitionResource(list, { ...retire, ...change }, due)).toEqual(refused("stale"));
  }
});

test("only an explicit boolean for a member of this list can change it", () => {
  const missing = ResourceRowId.parse("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  expect(transitionResource(list, { ...set, rowId: missing }, due)).toEqual(refused("unknown-row"));
  for (const extra of [{ op: "toggle" }, { rowId: "Rice" }, { done: 1 }, { $state: "/items" }])
    expect(transitionResource(list, { ...set, ...extra } as ResourceCommand, due)).toEqual(
      refused("invalid"),
    );
  expect(transitionResource(list, cancel, due)).toEqual(refused("invalid"));
  expect(transitionResource(timer, set, due)).toEqual(refused("invalid"));
});

test("retiring either source drops the data and blocks even fresh edits and callbacks", () => {
  for (const source of [list, timer]) {
    const retired = apply(source, retire);
    expect(retired).toEqual({ ...version, kind: "retired", revision: 2 });
    for (const edit of [set, cancel, complete, retire])
      expect(transitionResource(retired, { ...edit, revision: 2 }, due)).toEqual(
        refused("retired"),
      );
  }
});

test("the last safe revision cannot wrap or stall on any operation", () => {
  const revision = Number.MAX_SAFE_INTEGER;
  for (const edit of [set, retire, cancel, complete]) {
    const source = edit.op === "set" ? list : timer;
    const last = apply({ ...source, revision: revision - 1 }, { ...edit, revision: revision - 1 });
    expect(last.revision).toBe(revision);
    expect(transitionResource({ ...source, revision }, { ...edit, revision }, due)).toEqual(
      refused("exhausted"),
    );
  }
});

test("a due or late callback completes once, even if called again with the latest revision", () => {
  expect(transitionResource(timer, complete, NaN)).toEqual(refused("invalid"));
  expect(transitionResource(timer, complete, due - 1)).toEqual(refused("early"));
  for (const now of [due, due + 60_000]) {
    const finished = apply(timer, complete, now);
    expect(finished).toEqual({ ...timer, status: "completed", revision: 2 });
    expect(transitionResource(finished, complete, now)).toEqual(refused("stale"));
    for (const edit of [complete, cancel])
      expect(transitionResource(finished, { ...edit, revision: 2 }, now)).toEqual(refused("ended"));
  }
});

test("cancelling wins against a pending deadline and cannot be undone by the scheduler", () => {
  const cancelled = apply(timer, cancel, due - 1);
  expect(cancelled).toEqual({ ...timer, status: "cancelled", revision: 2 });
  expect(transitionResource(cancelled, complete, due)).toEqual(refused("stale"));
  for (const edit of [cancel, complete])
    expect(transitionResource(cancelled, { ...edit, revision: 2 }, due)).toEqual(refused("ended"));
});
