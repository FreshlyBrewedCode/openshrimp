import type { KnownItem } from "../question.ts";

/**
 * What the hub saw of a connection's things lately (an event's title and start, a mail's
 * subject), by their ids, from the results the brain got through `connection_call`. So a
 * question for a call that names a thing only by id ("delete event e1") can name it ("Delete
 * from Calendar: Dentist, Fri 15:00?") without a call to the outside service that the person did
 * not approve.
 *
 * Small and in memory only: `RECENT_MAX` items per connection, the newest kept. What it holds is
 * data from outside like any argument (question.ts puts it in a headline only when it fits a
 * slot). A result that is not JSON, or has no id next to a title, adds nothing.
 */
export const RECENT_MAX = 200;
/** How deep and how much of a result is looked at. */
const DEPTH_MAX = 6;
const NODES_MAX = 5000;

const ID_KEYS = ["id", "eventid", "messageid", "threadid", "draftid"];
const TITLE_KEYS = ["summary", "subject", "title", "name"];
const WHEN_KEYS = ["start", "starttime", "startdatetime", "date", "datetime", "when"];

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

export class RecentItems {
  private readonly byConnection = new Map<string, Map<string, KnownItem>>();

  /**
   * Remember the things a result of `connection` names: its `structuredContent`, else its one
   * text part when that whole part is JSON (a text among others, a mail's body that happens to
   * parse, is never read). Within one result the first mention of an id wins (an item's own
   * title, not a later one nested in, say, a message quoting it); a later result replaces it.
   */
  seen(connection: string, result: { content?: unknown; structuredContent?: unknown }) {
    const found: [string, KnownItem][] = [];
    const budget = { nodes: 0 };
    const parts = Array.isArray(result.content) ? result.content : [];
    if (result.structuredContent !== undefined) walk(result.structuredContent, 0, found, budget);
    else if (parts.length === 1) {
      const text = (parts[0] as { type?: unknown; text?: unknown }).text;
      if (typeof text === "string" && /^\s*[[{]/.test(text)) {
        try {
          walk(JSON.parse(text), 0, found, budget);
        } catch {
          // Not JSON as a whole: nothing to remember.
        }
      }
    }
    if (!found.length) return;
    const firsts = new Map<string, KnownItem>();
    for (const [id, item] of found) if (!firsts.has(id)) firsts.set(id, item);
    let items = this.byConnection.get(connection);
    if (!items) this.byConnection.set(connection, (items = new Map()));
    for (const [id, item] of firsts) {
      items.delete(id);
      items.set(id, item);
    }
    for (const id of items.keys()) {
      if (items.size <= RECENT_MAX) break;
      items.delete(id);
    }
  }

  /** What is known of the thing a call names by id (`eventId`, `id`, …), if anything. */
  known(connection: string, args: Record<string, unknown>): KnownItem | undefined {
    const items = this.byConnection.get(connection);
    if (!items) return undefined;
    const byNorm = new Map(Object.keys(args).map((k) => [norm(k), k]));
    for (const want of ID_KEYS) {
      const k = byNorm.get(want);
      const v = k === undefined ? undefined : args[k];
      if (typeof v === "string" && items.has(v)) return items.get(v);
    }
    return undefined;
  }

  /** Forget a connection's things (it was removed or changed). */
  forget(connection: string) {
    this.byConnection.delete(connection);
  }
}

function walk(v: unknown, depth: number, out: [string, KnownItem][], budget: { nodes: number }) {
  if (depth > DEPTH_MAX || ++budget.nodes > NODES_MAX || !v || typeof v !== "object") return;
  if (Array.isArray(v)) {
    for (const x of v) walk(x, depth + 1, out, budget);
    return;
  }
  const o = v as Record<string, unknown>;
  const byNorm = new Map(Object.keys(o).map((k) => [norm(k), k]));
  const first = (keys: string[], ok: (x: unknown) => boolean) => {
    for (const want of keys) {
      const k = byNorm.get(want);
      if (k !== undefined && ok(o[k])) return o[k];
    }
    return undefined;
  };
  const id = first(ID_KEYS, (x) => typeof x === "string" && x.length > 0 && x.length <= 256);
  const title = first(TITLE_KEYS, (x) => typeof x === "string" && x.trim().length > 0);
  const when = first(
    WHEN_KEYS,
    (x) =>
      typeof x === "string" || (!!x && typeof x === "object" && ("dateTime" in x || "date" in x)),
  );
  // A repeating event: its series has a `recurrence`; one of its repeats names the series.
  const series = Array.isArray(o.recurrence) && o.recurrence.length > 0;
  const base = typeof o.recurringEventId === "string" ? o.recurringEventId : undefined;
  if (typeof id === "string" && (title !== undefined || when !== undefined))
    out.push([
      id,
      {
        ...(typeof title === "string" ? { title: title.slice(0, 300) } : {}),
        // A series' start is its first repeat's: not a date to name for the series.
        ...(when !== undefined && !series ? { when: whenOf(when) } : {}),
        ...(series ? { repeats: true } : {}),
      },
    ]);
  if (base && base.length <= 256 && base !== id)
    out.push([
      base,
      { ...(typeof title === "string" ? { title: title.slice(0, 300) } : {}), repeats: true },
    ]);
  for (const x of Object.values(o)) if (x && typeof x === "object") walk(x, depth + 1, out, budget);
}

/** A start as a short string, or Google's `{dateTime}` / `{date}` alone. */
function whenOf(x: unknown): unknown {
  if (typeof x === "string") return x.slice(0, 64);
  const r = x as { dateTime?: unknown; date?: unknown };
  return typeof r.dateTime === "string"
    ? { dateTime: r.dateTime.slice(0, 64) }
    : { date: String(r.date).slice(0, 64) };
}
