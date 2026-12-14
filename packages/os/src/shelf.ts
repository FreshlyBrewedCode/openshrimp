import {
  ENTITIES_MAX,
  HEADLINE_MAX,
  MARK_STATUSES,
  resolveWidget,
  SCHEMA_VERSION,
  Since,
  type EntityItem,
  type Mark,
  type WidgetSpec,
} from "@openshrimp/schema";
import { rank, shelfItemId, shelved, type OsState } from "./state.ts";

/** The shelf's caption (design round 9: "The shelf has a label, 'Shelf', at the top"). */
export const SHELF_TITLE = "Shelf";

/** The kind words a widget without a Label goes by on the shelf. */
const KIND_NAMES: Record<string, string> = {
  agent: "Agent",
  timer: "Timer",
  reminder: "Reminder",
  mail: "Mail",
  battery: "Battery",
  device: "Device",
  app: "App",
};

/**
 * The shelf (ADR 0017, #252) as a widget: one Entities element whose items are the widgets on
 * the shelf, in the order of attention (at work before calm; among equals the one put away last
 * first), at most `ENTITIES_MAX`. Each item is its widget folded to the grid's fields: the
 * root's status (the OS's), kind, mark and `since`, its Label as the name and its Headline (else
 * a Value that is not a time, else its Detail, else the name) as the headline. A time Value is
 * not copied: it would stand still on the shelf. The element is a `roster` (the hero and the
 * roster from the first item) with the caption "Shelf". The item ids are `shelfItemId`s, short
 * and stable whatever the widget's id; `choose` with one brings that widget back. Null while
 * nothing is on the shelf. `specOf` gives a widget's spec as last shown; `now` resolves its
 * bindings.
 */
export function shelfSpec(
  s: OsState,
  specOf: (id: string) => WidgetSpec | undefined,
  now: number,
): WidgetSpec | null {
  const order = shelved(s)
    .slice()
    .sort((a, b) => rank(b) - rank(a) || b.hidden! - a.hidden! || b.seq - a.seq);
  const items: EntityItem[] = [];
  for (const w of order) {
    if (items.length >= ENTITIES_MAX) break;
    const spec = specOf(w.id);
    if (!spec) continue;
    items.push(shelfItem(spec, shelfItemId(w), w.status, now));
  }
  if (!items.length) return null;
  return {
    schemaVersion: SCHEMA_VERSION,
    root: "shelf",
    elements: {
      shelf: { type: "Widget", props: { status: "calm" }, children: ["items"] },
      items: { type: "Entities", props: { items, roster: true, title: SHELF_TITLE } },
    },
  } as WidgetSpec;
}

/** One widget folded to a shelf item (see `shelfSpec`). */
function shelfItem(
  spec: WidgetSpec,
  id: string,
  status: EntityItem["status"],
  now: number,
): EntityItem {
  const shown = resolveWidget(spec, now);
  const root = spec.elements[spec.root]?.props as
    | { kind?: EntityItem["kind"]; mark?: Mark; since?: unknown }
    | undefined;
  const first = (type: string): { raw: unknown; text: string } | null => {
    for (const [key, el] of Object.entries(spec.elements)) {
      if (el.type !== type) continue;
      const raw = (el.props as { text?: unknown }).text;
      const t = (shown.elements[key]?.props as { text?: unknown } | undefined)?.text;
      const text = Array.isArray(t) ? t.join(" · ") : t == null ? "" : String(t);
      if (text.trim()) return { raw, text: text.trim() };
    }
    return null;
  };
  const kind = root?.kind;
  const name = cut(first("Label")?.text ?? KIND_NAMES[kind ?? "app"] ?? "App", 24);
  const value = first("Value");
  const plainValue = value && (typeof value.raw === "string" || typeof value.raw === "number");
  const unit = first("Unit")?.text;
  const headline = cut(
    first("Headline")?.text ??
      (plainValue ? `${value.text}${unit ? ` ${unit}` : ""}` : undefined) ??
      first("Detail")?.text ??
      name,
    HEADLINE_MAX,
  );
  const since = Since.safeParse(root?.since);
  const mark = root?.mark && MARK_STATUSES[root.mark]?.includes(status) ? root.mark : undefined;
  return {
    id,
    name,
    headline,
    status,
    ...(mark ? { mark } : {}),
    ...(since.success ? { since: since.data } : {}),
    ...(kind ? { kind } : {}),
  };
}

/** At most `max` characters, the last an ellipsis when cut. */
function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
