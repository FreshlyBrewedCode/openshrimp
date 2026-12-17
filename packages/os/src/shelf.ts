import {
  bindTimes,
  ENTITIES_MAX,
  EntityCount,
  HEADLINE_MAX,
  isTimeDirective,
  MARK_STATUSES,
  SCHEMA_VERSION,
  Since,
  type ElementType,
  type EntityItem,
  type Kind,
  type Mark,
  type TimeDirective,
  type WidgetSpec,
} from "@openshrimp/schema";
import { rank, shelfItemId, shelved, type OsState } from "./state.ts";

/** The shelf's caption (design round 9: "The shelf has a label, 'Shelf', at the top"). */
export const SHELF_TITLE = "Shelf";

/** The kind words a widget without a Label goes by on the shelf. */
const KIND_NAMES: Record<Kind, string> = {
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
 * the first thing it says besides the name: its Headline, else its Value, else its Detail, else
 * what its other elements say in words ("2 of 4 done", "60%", "On"). The name stands twice only
 * when the widget has nothing else to say (#327). A time would stand still on the shelf, so it is
 * not copied: a countdown says when it ends and an elapsed time when it began, as a clock time
 * worked out at `now` ("until 18:12", "since 17:40", in the hub's time zone: `utcOffset`, minutes
 * east of UTC), and nothing once it has ended or when it is a day or more away: a clock time has
 * no day. An elapsed Value is also the item's `since` (the byline's time runs), if the root has
 * none. The Detail of a time is never the headline (it explains the time: "of 20
 * minutes"). A grid says which grid it is and its counts by state (`gridLine`). The element is
 * a `roster` (the hero and the roster from the first item) with the caption "Shelf". The item
 * ids are `shelfItemId`s, short and stable whatever the widget's id; `choose` with one brings
 * that widget back. Null while nothing is on the shelf. `specOf` gives a widget's spec as last
 * shown (with its `state`).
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
  const said = reader(spec, now, utcOffset);
  const root = spec.elements[spec.root];
  const props = root?.props as { kind?: Kind; mark?: Mark; since?: unknown } | undefined;
  const own = {
    kind: props?.kind,
    mark: props?.mark,
    since: Since.safeParse(props?.since).data,
  };
  const grid = said.props("Entities");
  const { name, headline, kind, mark, since } = grid
    ? gridLine(grid, own.kind)
    : { ...own, ...widgetLine(said, root?.type === "Widget" ? root.children : [], own) };
  return {
    id,
    name: cut(name, 24),
    headline: cut(headline, HEADLINE_MAX),
    status,
    ...(mark && MARK_STATUSES[mark]?.includes(status) ? { mark } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(kind ? { kind } : {}),
  };
}

/** What a shelf item says: everything but its id and its status (the OS's). */
type Line = Pick<EntityItem, "name" | "headline" | "kind" | "mark" | "since">;

/** The line of every widget but a grid: its name, and the first thing it says besides that. */
function widgetLine(
  said: Reader,
  children: readonly string[],
  own: { kind?: Kind; since?: EntityItem["since"] },
): Pick<Line, "name" | "headline" | "since"> {
  const name = said.text("Label") || KIND_NAMES[own.kind ?? "app"];
  let since = own.since;
  const time = said.time("Value");
  if (time && "$elapsed" in time) since ??= Since.safeParse({ $elapsed: time.$elapsed }).data;
  const value = said.text("Value");
  const unit = said.text("Unit");
  const lines = [
    said.text("Headline"),
    value && unit ? `${value} ${unit}` : value,
    // A Value that is a time is explained by its Detail ("of 20 minutes"), never replaced by it.
    ...(time ? [] : said.texts("Detail")),
    ...children.map((key) => said.element(key)),
  ];
  return { name, headline: lines.find((l) => l && l !== name) ?? name, since };
}

/**
 * A grid's line (#327). It stands for one entity (`count.n` 1, or one item and no count: the
 * rule it is drawn by below a half, #316): that entity, under the grid's name if it has one. Else the
 * grid's name and how many are in which state.
 */
function gridLine(grid: Record<string, unknown>, kind: Kind | undefined): Line {
  const items = (Array.isArray(grid.items) ? grid.items : []) as EntityItem[];
  const count = EntityCount.safeParse(grid.count).data;
  const name = typeof grid.name === "string" ? grid.name.trim() : "";
  const one = (count?.n ?? items.length) === 1 ? items[0] : undefined;
  if (one) return { ...one, name: name || one.name, kind: one.kind ?? kind };
  return { name: name || kindNames(kind), headline: countLine(items, count, kind), kind };
}

/**
 * "1 asking, 1 failed, 2 done, 3 at work": a grid's states in the words and the order of the
 * roster, the empty ones left out. Every item sent is in one of them. `count` stands for all its
 * entities but knows only the questions, the failed and the done, so those not sent whose state it
 * does not tell are "2 more", never guessed. What is past `HEADLINE_MAX` is dropped, the calmest
 * first.
 */
function countLine(
  items: readonly EntityItem[],
  count: EntityCount | undefined,
  kind: Kind | undefined,
): string {
  const n = { asking: 0, failed: 0, warning: 0, done: 0, working: 0, notice: 0, calm: 0 };
  for (const i of items) n[stateOf(i)]++;
  if (count) {
    // `count` takes an ask with a warning by its mark, so not as a question: add those sent.
    const warned = items.filter((i) => i.status === "needs-you" && i.mark === "warning").length;
    n.asking = Math.max(n.asking, (count.question ?? 0) + warned);
    n.failed = Math.max(n.failed, count.cross ?? 0);
    n.done = Math.max(n.done, count.check ?? 0);
  }
  const parts = [
    [n.asking, "asking"],
    [n.failed, "failed"],
    [n.warning, n.warning === 1 ? "warning" : "warnings"],
    [n.done, "done"],
    [n.notice, n.notice === 1 ? "notice" : "notices"],
    [n.working, "at work"],
    [n.calm, "quiet"],
  ] as const;
  const said = parts.filter(([k]) => k > 0).map(([k, word]) => `${k} ${word}`);
  const total = count?.n ?? items.length;
  if (!said.length) return `${total} ${kindNames(kind).toLowerCase()}`;
  const more = total - parts.reduce((sum, [k]) => sum + k, 0);
  if (more > 0) said.push(`${more} more`);
  while (said.length > 1 && said.join(", ").length > HEADLINE_MAX) said.pop();
  return said.join(", ");
}

/** The one state an entity counts as: a cross is failed even when it asks, else an ask is an ask. */
function stateOf({ status, mark }: EntityItem) {
  if (mark === "cross") return "failed";
  if (status === "needs-you") return "asking";
  if (mark === "check") return "done";
  return mark === "warning" ? mark : status;
}

/** Several of a kind, in the words of the grid's count line ("4 agents"). */
const kindNames = (kind: Kind | undefined): string =>
  kind === "agent" ? "Agents" : kind === "device" || kind === "battery" ? "Devices" : "Items";

type Reader = ReturnType<typeof reader>;

/**
 * A widget's elements as words that stay true while they stand still: `$state` read from the
 * widget's state, a time as a clock time ("until 18:12", "since 17:40"). A clock time is said
 * only where it can mean one moment: an end in the next 24 hours, a start in the last 24.
 */
function reader(spec: WidgetSpec, now: number, utcOffset: (ms: number) => number) {
  const read = (v: unknown): unknown =>
    isObject(v) && typeof v.$state === "string" ? pointer(spec.state, v.$state) : v;
  const timed = (v: unknown): TimeDirective | null => {
    const t = bindTimes(v, (p) => pointer(spec.state, p));
    return isTimeDirective(t) ? t : null;
  };
  const until = (time: string): string => {
    const ms = Date.parse(time);
    return ms > now && ms - now < DAY_MS ? `until ${clockTime(ms, utcOffset(ms))}` : "";
  };
  const since = (time: string): string => {
    const ms = Date.parse(time);
    return ms <= now && now - ms < DAY_MS ? `since ${clockTime(ms, utcOffset(ms))}` : "";
  };
  const words = (v: unknown): string => {
    const t = timed(v);
    if (t && "$countdown" in t) return until(t.$countdown);
    if (t && "$elapsed" in t) return since(t.$elapsed);
    if (t) return until(t.to);
    const plain = read(v);
    if (Array.isArray(plain)) return plain.map(words).filter(Boolean).join(" · ");
    return typeof plain === "string" || typeof plain === "number" ? String(plain).trim() : "";
  };
  const find = (type: ElementType) => Object.values(spec.elements).find((e) => e.type === type);
  const textOf = (el: WidgetSpec["elements"][string]) =>
    words((el.props as { text?: unknown }).text);
  const propsOf = (el: WidgetSpec["elements"][string]): Record<string, unknown> =>
    Object.fromEntries(Object.entries(el.props).map(([k, v]) => [k, read(v)]));
  return {
    /** The props of the first element of `type`; null without one. */
    props(type: ElementType) {
      const el = find(type);
      return el ? propsOf(el) : null;
    },
    /** The time a text element shows; null when it shows none. */
    time(type: ElementType) {
      const el = find(type);
      return el ? timed((el.props as { text?: unknown }).text) : null;
    },
    /** A text element's words; "" without one. */
    text(type: ElementType): string {
      const el = find(type);
      return el ? textOf(el) : "";
    },
    /** The words of every text element of `type`, in the widget's order. */
    texts(type: ElementType): string[] {
      return Object.values(spec.elements)
        .filter((e) => e.type === type)
        .map(textOf);
    },
    /** What the element `key` says in words when nothing beside it does; "" if nothing. */
    element(key: string): string {
      const el = spec.elements[key];
      if (!el) return "";
      const p = propsOf(el);
      switch (el.type) {
        case "List": {
          const rows = Array.isArray(p.rows) ? (p.rows as { state?: string }[]) : [];
          if (!rows.length) return "";
          return `${rows.filter((r) => r.state === "done").length} of ${rows.length} done`;
        }
        case "Steps":
          return typeof p.count === "number" && typeof p.done === "number"
            ? `${p.done} of ${p.count} done`
            : "";
        case "Bar":
        case "EdgeGauge":
          return typeof p.value === "number" ? percent(p.value) : words(p.value);
        case "Toggle":
          return typeof p.on === "boolean" ? (p.on ? "On" : "Off") : "";
        case "Trend": {
          const last = Array.isArray(p.values) ? (p.values as unknown[]).at(-1) : undefined;
          return typeof last === "number" ? String(Math.round(last * 100) / 100) : "";
        }
        case "ShortCode":
          return words(p.code);
        case "Choice":
        case "PhoneOption": {
          const options = Array.isArray(p.options) ? (p.options as { label?: unknown }[]) : [];
          return options.map((o) => words(o.label)).join(" / ");
        }
        case "Handoff":
          return "On your phone";
        case "ScanCode":
          return "Code to scan";
        default:
          return "";
      }
    },
  };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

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

const DAY_MS = 24 * 60 * 60_000;

/** A share of 1 in percent: "100%" only when it is all there, "0%" only when nothing is. */
function percent(value: number): string {
  if (value <= 0) return "0%";
  if (value >= 1) return "100%";
  return `${Math.min(99, Math.max(1, Math.round(value * 100)))}%`;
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
