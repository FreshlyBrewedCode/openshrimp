import { encode, type GridChange } from "@openshrimp/protocol";
import type { EntityItem } from "@openshrimp/schema";
import type { CompiledWidget } from "./compile.ts";
import type { Clock } from "./hub.ts";

/** Entities is the sole element. A change to the root always needs a definition.
 * Leave changes to other props (including a shelf caption) on the ordinary path. */
export function gridChange(
  id: string,
  rev: number,
  previous: CompiledWidget,
  next: CompiledWidget,
  nextRev: number,
): GridChange | null {
  const element = next.elements[0];
  const old = previous.elements[0];
  if (element?.type !== "Entities" || old?.type !== "Entities") return null;
  const { items: before, name: oldName, count: oldCount, ...rest } = old.props;
  const { items, name, count, ...other } = element.props;
  if (JSON.stringify(rest) !== JSON.stringify(other)) return null;
  const change: GridChange = { id, rev, key: element.key, upsert: [] };
  if (rev !== nextRev) {
    // Adding or clearing either optional prop changes shape. Older readers require
    // a new definition revision to clear a prop. Other revision changes stay defines.
    const { elements: _a, ...rootA } = previous;
    const { elements: _b, ...rootB } = next;
    if (
      old.key !== element.key ||
      JSON.stringify(rootA) !== JSON.stringify(rootB) ||
      ((oldName === undefined) === (name === undefined) &&
        (oldCount === undefined) === (count === undefined))
    )
      return null;
    change.nextRev = nextRev;
  }
  if (oldName !== name) change.name = (name ?? null) as GridChange["name"];
  if (JSON.stringify(oldCount) !== JSON.stringify(count))
    change.count = (count ?? null) as GridChange["count"];
  const was = before as EntityItem[];
  const now = items as EntityItem[];
  const byId = new Map(was.map((i) => [i.id, i]));
  change.upsert = now.filter((i) => JSON.stringify(byId.get(i.id)) !== JSON.stringify(i));
  if (was.length !== now.length || now.some((i, n) => i.id !== was[n]?.id))
    change.order = now.map((i) => i.id);
  return change;
}

/**
 * One connection. Collect grids due on the same turn, after each widget's rate limit.
 * Keep a combined frame within one 1 KiB receive buffer including the encrypted envelope.
 * A larger change travels alone. Drain before any other message can overtake a change.
 */
export class GridBatch {
  private changes: GridChange[] = [];
  private cancel: (() => void) | null = null;

  constructor(
    private clock: Clock,
    private send: (text: string) => void,
  ) {}

  add(change: GridChange) {
    if (
      this.changes.length &&
      Buffer.byteLength(encode({ t: "grids", changes: [...this.changes, change] })) > 990
    )
      this.flush();
    this.changes.push(change);
    this.cancel ??= this.clock.later(0, () => this.flush());
  }

  flush() {
    if (!this.changes.length) return;
    const changes = this.changes;
    this.clear();
    this.send(encode({ t: "grids", changes }));
  }

  clear() {
    this.cancel?.();
    this.cancel = null;
    this.changes = [];
  }
}
