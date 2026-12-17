import { encode, type GridChange } from "@openshrimp/protocol";
import type { EntityItem } from "@openshrimp/schema";
import type { CompiledWidget, Props } from "./compile.ts";
import type { Clock } from "./hub.ts";

/** Specialize only an items-only patch. A mixed patch stays atomic on the ordinary path. */
export function gridChange(
  id: string,
  rev: number,
  previous: CompiledWidget,
  set: Record<string, Props>,
): GridChange | null {
  const keys = Object.keys(set);
  if (keys.length !== 1) return null;
  const key = keys[0]!;
  const props = set[key]!;
  if (Object.keys(props).length !== 1 || !Array.isArray(props.items)) return null;
  const element = previous.elements.find((e) => e.key === key);
  if (element?.type !== "Entities") return null;
  const before = element.props.items as EntityItem[];
  const items = props.items as EntityItem[];
  const byId = new Map(before.map((i) => [i.id, i]));
  const upsert = items.filter((i) => JSON.stringify(byId.get(i.id)) !== JSON.stringify(i));
  const reordered = before.length !== items.length || items.some((i, n) => i.id !== before[n]?.id);
  return { id, rev, key, upsert, ...(reordered ? { order: items.map((i) => i.id) } : {}) };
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
