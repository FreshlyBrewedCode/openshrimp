import { ResourceRowId, ResourceSchema, ResourceVersion, type Resource } from "@openshrimp/schema";
import { z } from "zod";

/** Internal operations after the hub resolves and authorises a binding. Never a peer request. */
const command = z.discriminatedUnion("op", [
  ResourceVersion.extend({ op: z.literal("set"), rowId: ResourceRowId, done: z.boolean() }),
  ResourceVersion.extend({ op: z.literal("retire") }),
  ResourceVersion.extend({ op: z.literal("cancel") }),
  ResourceVersion.extend({ op: z.literal("complete") }),
]);
export type ResourceCommand = z.infer<typeof command>;
type Transition =
  | { ok: true; next: Resource }
  | {
      ok: false;
      reason:
        | "invalid"
        | "stale"
        | "retired"
        | "exhausted"
        | "unknown-row"
        | "unchanged"
        | "ended"
        | "early";
    };

/**
 * Compare against the latest committed state. Only the hub scheduler can request completion,
 * using the hub clock. Commit the winning transition before publishing any result (ADR 0018).
 */
export function transitionResource(
  current: Resource,
  request: ResourceCommand,
  nowMs: number,
): Transition {
  const state = ResourceSchema.safeParse(current);
  const input = command.safeParse(request);
  if (!state.success || !input.success) return { ok: false, reason: "invalid" };
  const resource = state.data;
  const edit = input.data;
  const { resourceId, generation, revision } = resource;
  if (
    edit.resourceId !== resourceId ||
    edit.generation !== generation ||
    edit.revision !== revision
  )
    return { ok: false, reason: "stale" };
  if (resource.kind === "retired") return { ok: false, reason: "retired" };
  if (revision === Number.MAX_SAFE_INTEGER) return { ok: false, reason: "exhausted" };

  switch (edit.op) {
    case "retire":
      return {
        ok: true,
        next: { kind: "retired", resourceId, generation, revision: revision + 1 },
      };
    case "set": {
      if (resource.kind !== "list") return { ok: false, reason: "invalid" };
      const row = resource.rows.find((item) => item.rowId === edit.rowId);
      if (!row) return { ok: false, reason: "unknown-row" };
      if (row.done === edit.done) return { ok: false, reason: "unchanged" };
      // Parsing above gave us our own copy of the rows.
      row.done = edit.done;
      return { ok: true, next: { ...resource, revision: revision + 1 } };
    }
    case "cancel":
    case "complete": {
      if (resource.kind !== "countdown") return { ok: false, reason: "invalid" };
      if (resource.status !== "running") return { ok: false, reason: "ended" };
      if (edit.op === "complete") {
        if (!Number.isSafeInteger(nowMs)) return { ok: false, reason: "invalid" };
        if (nowMs < Date.parse(resource.deadline)) return { ok: false, reason: "early" };
      }
      const status = edit.op === "cancel" ? "cancelled" : "completed";
      return { ok: true, next: { ...resource, revision: revision + 1, status } };
    }
  }
}
