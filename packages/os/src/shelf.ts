import {
  bindTimes,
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
 * root's status (the OS's), kind, mark and `since`, its Label as the name and as the headline
 * its Headline, else its Value, else its Detail, else the name. A Value that is a time would
 * stand still on the shelf, so it is not copied: a countdown says when it ends, as a clock time
 * worked out once ("until 18:12", in the hub's time zone: `utcOffset`, minutes east of UTC); an
 * elapsed time becomes the item's `since` (the byline's time runs) and the headline is the name.
 * Its Detail is never the headline then (it explains the time: "of 20 minutes"). The element is
 * a `roster` (the hero and the roster from the first item) with the caption "Shelf". The item
 * ids are `shelfItemId`s, short and stable whatever the widget's id; `choose` with one brings
 * that widget back. Null while nothing is on the shelf. `specOf` gives a widget's spec as last
 * shown (with its `state`); `now` resolves its bindings.
 */
export function shelfSpec(
  s: OsState,
  specOf: (id: string) => WidgetSpec | undefined,
  now: number,
  utcOffset: (ms: number) => number = () => 0,
): WidgetSpec | null {
  const order = shelved(s)
    .slice()
    .sort((a, b) => rank(b) - rank(a) || b.hidden! - a.hidden! || b.seq - a.seq);
  const items: EntityItem[] = [];
  for (const w of order) {
    if (items.length >= ENTITIES_MAX) break;
    const spec = specOf(w.id);
    if (!spec) continue;
    items.push(shelfItem(spec, shelfItemId(w), w.status, now, utcOffset));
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
  utcOffset: (ms: number) => number,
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
  let since = Since.safeParse(root?.since).data;
  const headlineOf = (): string => {
    const h = first("Headline");
    if (h) return h.text;
    const value = valueOf(spec);
    if (value) {
      const time = bindTimes(value, (p) => pointer(spec.state, p));
      if (typeof time === "object" && time !== null && "$countdown" in time) {
        const end = Date.parse(String(time.$countdown));
        return Number.isNaN(end) ? name : `until ${clockTime(end, utcOffset(end))}`;
      }
      if (typeof time === "object" && time !== null && "$elapsed" in time) {
        const at = Since.safeParse({ $elapsed: time.$elapsed });
        if (since === undefined && at.success) since = at.data;
        return name;
      }
      const text = first("Value")?.text;
      const unit = first("Unit")?.text;
      if (text) return `${text}${unit ? ` ${unit}` : ""}`;
    }
    return first("Detail")?.text ?? name;
  };
  const headline = cut(headlineOf(), HEADLINE_MAX);
  const mark = root?.mark && MARK_STATUSES[root.mark]?.includes(status) ? root.mark : undefined;
  return {
    id,
    name,
    headline,
    status,
    ...(mark ? { mark } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(kind ? { kind } : {}),
  };
}

/** The first Value's raw `text` (a literal, a `$state` binding or a time), if any. */
function valueOf(spec: WidgetSpec): unknown {
  for (const el of Object.values(spec.elements))
    if (el.type === "Value") return (el.props as { text?: unknown }).text;
  return undefined;
}

/** The value at JSON Pointer `p` in `state` (undefined when it is not there). */
function pointer(state: unknown, p: string): unknown {
  let cur = state;
  for (const raw of p.split("/").slice(1)) {
    const part = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    cur =
      typeof cur === "object" && cur !== null ? (cur as Record<string, unknown>)[part] : undefined;
  }
  return cur;
}

/** `HH:MM` of `ms` at `offset` minutes east of UTC (24 hours, as the tiles' clock). */
function clockTime(ms: number, offset: number): string {
  const d = new Date(ms + offset * 60_000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** At most `max` characters, the last an ellipsis when cut. */
function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
