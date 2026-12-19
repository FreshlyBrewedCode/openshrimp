import { Define, type HubMessage, type Scene, type SetRowEvent } from "@openshrimp/protocol";
import { aloneFull } from "../sim/grid.ts";
import { PAGE_ROWS } from "../render/checklist.ts";
import { P } from "../render/tokens.ts";
import type { DeviceState } from "./state.ts";

interface Drawing {
  widget: string;
  rev: number;
  token: string;
  rows: { text: string; state: "done" | "current" | "todo" }[];
  /** Absent until first focus. After that the reader owns the page. */
  first?: number;
}

/** Identity is the render receipt. Even a round trip to the same page replaces it. */
export interface RowPage extends Drawing {
  first: number;
  offer?: string;
}
export interface RowLink {
  drawings: ReadonlyMap<string, Drawing>;
  page: RowPage | null;
  spent?: string;
  pending?: { n: number; widget: string };
  feedback?: { widget: string; stale: boolean; until: number };
}

export function beginRows(): RowLink {
  return { drawings: new Map(), page: null };
}

const focus = (s: Scene) =>
  s.layout === "focus" && !s.peek && s.panes[0]?.length === P.canvas.height ? aloneFull(s) : null;
const startOf = (index: number) => index - (index % PAGE_ROWS);

function focused(link: RowLink, scene: Scene, offer?: string): RowLink {
  const id = focus(scene);
  let d = id && link.drawings.get(id);
  if (d && d.first === undefined) {
    const current = d.rows.findIndex((r) => r.state !== "done");
    d = { ...d, first: startOf(current < 0 ? d.rows.length - 1 : current) };
    link = { ...link, drawings: new Map(link.drawings).set(d.widget, d) };
  }
  const spent = link.page?.offer && link.page.offer !== offer ? link.page.offer : link.spent;
  return {
    ...link,
    spent,
    page: d ? { ...d, first: d.first!, offer: offer === spent ? undefined : offer } : null,
  };
}

export function turnPage(link: RowLink, forward: boolean): RowLink | null {
  const p = link.page;
  if (!p) return null;
  const first = p.first + (forward ? PAGE_ROWS : -PAGE_ROWS);
  if (first < 0 || first >= p.rows.length) return null;
  const drawings = new Map(link.drawings).set(p.widget, { ...link.drawings.get(p.widget)!, first });
  return { ...link, drawings, page: { ...p, first } };
}

/** Apply metadata alongside the very same widget update. Null discards both and requests full state. */
export function receiveRows(
  link: RowLink,
  before: DeviceState,
  m: HubMessage,
  next: DeviceState,
  now: number,
): RowLink | null {
  switch (m.t) {
    case "define":
    case "patch":
    case "forget": {
      const old = link.drawings.get(m.id);
      const token = m.t === "forget" ? undefined : m.rowDrawing;
      if (!old && !token) return link;
      const previous = before.widgets[m.id]?.define;
      if (m.t === "define" && previous?.rev === m.rev)
        return JSON.stringify(previous) === JSON.stringify(m) ? link : null;
      const drawings = new Map(link.drawings);
      drawings.delete(m.id);
      if (m.t === "patch" && (!old || !token || old.rev !== m.rev || !m.set.list?.rows))
        return null;
      if (token) {
        const applied = next.widgets[m.id]?.define;
        // Patch values on the wire are arbitrary JSON. Check the entire resulting definition.
        if (!applied || applied.rowDrawing !== token || !Define.safeParse(applied).success)
          return null;
        const lists = applied.elements.filter((e) => e.key === "list" || e.type === "List");
        const list = lists[0];
        if (lists.length !== 1 || list?.key !== "list" || list.type !== "List") return null;
        if (old?.token === token)
          return m.t === "patch" && JSON.stringify(previous) === JSON.stringify(applied)
            ? link
            : null;
        if (drawings.size >= 8 || [...drawings.values()].some((d) => d.token === token))
          return null;
        const rows = list.props.rows as Drawing["rows"];
        if (rows.filter((r) => r.state === "current").length > 1) return null;
        const first =
          m.t === "patch" && old?.first !== undefined
            ? Math.min(old.first, startOf(rows.length - 1))
            : undefined;
        drawings.set(m.id, { widget: m.id, rev: applied.rev, token, rows, first });
      }
      const updated = { ...link, drawings };
      return focus(next.scene) === m.id ? focused(updated, next.scene) : updated;
    }
    case "scene": {
      const id = focus(m.scene);
      if (m.rowOffer && (!id || link.drawings.get(id)?.token !== m.rowOffer.drawing)) return null;
      const offer = next.talk.state === "idle" ? m.rowOffer?.offer : undefined;
      if (offer === link.page?.offer && JSON.stringify(before.scene) === JSON.stringify(m.scene))
        return link;
      return focused(link, m.scene, offer);
    }
    case "talk":
      return m.state === "idle" ? link : focused(link, next.scene);
    case "ack":
      return link.pending?.n === m.n ? result(link, now, m.rowResult) : link;
    case "grids":
      // Unnegotiated grid traffic cannot update a shared drawing.
      return m.changes.some((c) => link.drawings.has(c.id)) ? null : link;
    case "challenge":
      return null;
    default:
      return link;
  }
}

function result(link: RowLink, now: number, outcome?: "saved" | "stale" | "unavailable"): RowLink {
  const widget = link.pending?.widget;
  const feedback =
    widget && outcome !== "saved"
      ? { widget, stale: outcome === "stale", until: now + 3000 }
      : undefined;
  return { ...link, pending: undefined, feedback };
}

/** Keep only the disconnected picture. A lost acknowledgement has an unknown outcome. */
export function endRows(state: DeviceState, now: number): DeviceState {
  const link = state.rows;
  if (!link) return state;
  const { page, feedback } = link.pending ? result(link, now) : link;
  return {
    ...state,
    rows: page ? { ...beginRows(), page: { ...page, offer: undefined }, feedback } : null,
  };
}

export interface RowPress {
  page: RowPage;
  row: number;
  done: boolean;
}

/** Same sequence as the ordinary outbox, but no path into it. */
export function setRow(
  s: DeviceState,
  press: RowPress,
): { state: DeviceState; event: SetRowEvent } | null {
  const link = s.rows;
  const { page, row, done } = press;
  if (
    s.link !== "connected" ||
    !s.encrypted ||
    link?.page !== page ||
    !page.offer ||
    link.pending ||
    row < page.first ||
    row >= page.first + PAGE_ROWS ||
    !page.rows[row] ||
    done !== (page.rows[row].state !== "done")
  )
    return null;
  const n = s.next;
  const rows = {
    ...link,
    page: { ...page, offer: undefined },
    spent: page.offer,
    pending: { n, widget: page.widget },
    feedback: undefined,
  };
  return {
    state: { ...s, rows, next: (n + 1) >>> 0 },
    event: { t: "event", kind: "set-row", n, offer: page.offer, row, done },
  };
}
