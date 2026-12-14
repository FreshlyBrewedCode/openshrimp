import type { Scene } from "@openshrimp/os";
import { SHELF_WIDGET } from "@openshrimp/protocol";
import type { EntityItem, LiveWidgets, WidgetSpec } from "@openshrimp/schema";
import { metric } from "../render/tokens.ts";

/**
 * The grid's device state in the simulator (#215, #222): the twin of `shrimp_core::hub::Hub`'s
 * pointer and opened item, so the simulator does with a grid what the board does. Never on the
 * wire. Pure: every function returns a new state.
 *
 * - **The pointer** is held by item `id`, per grid; a new version keeps it on its item, else
 *   the first. (The board moves it to the item that changed last: #226.)
 * - **Left and right** on a grid alone full screen in its roster form step the pointer; at
 *   either end, and on text rows, the press is not taken (it goes on to the OS or the hub).
 * - **Middle** there opens the pointed item as an ordinary widget (`openedSpec`), and middle
 *   again goes back. With an item open, left and right open the neighbouring one.
 * - **The opened item closes** when the grid is no longer alone full screen, when the item
 *   leaves it, or when the grid falls to text rows (`gridFollow`).
 * - **Touch** (#223): a tap on a roster icon points at it (`gridPoint`), a tap on the pointed
 *   one opens it, a tap on the opened item goes back (`sim/touch.ts` decides, `gridTouch` says
 *   which grid takes taps); flicks step as left and right do.
 */
export interface GridLocal {
  /** Each grid's pointed item, by the grid's widget id. */
  pointers: Readonly<Record<string, string>>;
  /** The grid whose pointed item is open. */
  open: string | null;
}

export const NO_GRID: GridLocal = { pointers: {}, open: null };

/**
 * The key of an opened item's name (`shrimp_core::widget::OPENED_NAME`): the device's own, so it
 * never meets a key the hub chose.
 */
export const OPENED_NAME = "~name";

/**
 * Where the lab's drawing finds a grid's pointer: a device-only prop on the Entities element of
 * the spec as drawn (`drawnSpecs`), read by `layoutEntities` when no `pointer` option is given.
 * The specs as sent never carry it.
 */
export const POINTER_PROP = "~pointer";

/** A grid shows text rows up to this many items at full screen; past it, it has a pointer. */
const textRows = () => metric("Entities", "textUpTo", "full");

/** How many items a grid shows as text rows at full screen: none for a `roster` grid (the shelf). */
const rowsOf = (g: { roster: boolean }) => (g.roster ? 0 : textRows());

/** The widget the scene shows alone full screen with nothing rising over it (`Scene::alone_full`). */
export function aloneFull(scene: Scene): string | null {
  const [p, ...rest] = scene.panes;
  // The open shelf keeps its bar and its choice under a peek (`Scene::alone_full`, #252).
  const free = !scene.peek || p?.widget === SHELF_WIDGET;
  return p && rest.length === 0 && p.size === "full" && free ? p.widget : null;
}

/** The spec's Entities element: its key and items. */
export function entitiesOf(
  spec: WidgetSpec | undefined,
): { key: string; items: EntityItem[]; roster: boolean } | null {
  if (!spec) return null;
  for (const [key, el] of Object.entries(spec.elements))
    if (el.type === "Entities") {
      const props = el.props as { items?: EntityItem[]; roster?: boolean };
      return { key, items: (props.items ?? []) as EntityItem[], roster: props.roster === true };
    }
  return null;
}

/** The pointer's index in `items`: its item by id, else the first. */
export function pointerIn(local: GridLocal, id: string, items: readonly EntityItem[]): number {
  const at = items.findIndex((i) => i.id === local.pointers[id]);
  return Math.max(0, at);
}

/** The pointed item of a grid that has a pointer at full screen (more items than text rows). */
function pointed(local: GridLocal, id: string, spec: WidgetSpec | undefined) {
  const g = entitiesOf(spec);
  if (!g || g.items.length <= rowsOf(g)) return null;
  const at = pointerIn(local, id, g.items);
  return { ...g, at, item: g.items[at]! };
}

/**
 * The pointed item opened full screen (`Widget::opened`): the ordinary agent widget built from
 * the item's fields: the root's status, kind, mark and since, its headline (keyed as the grid's
 * element, so the hero's lines morph into it) and its name. An item that asks wears the
 * question badge, as in the roster and the hero.
 */
export function openedSpec(spec: WidgetSpec, item: EntityItem, gridKey: string): WidgetSpec {
  const rootEl = spec.elements[spec.root];
  const rootKind = rootEl?.type === "Widget" ? (rootEl.props as { kind?: string }).kind : undefined;
  const mark = item.mark ?? (item.status === "needs-you" ? "question" : undefined);
  return {
    schemaVersion: spec.schemaVersion,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: {
          status: item.status,
          kind: item.kind ?? rootKind,
          ...(mark ? { mark } : {}),
          ...(item.since !== undefined ? { since: item.since } : {}),
        },
        children: [gridKey, OPENED_NAME],
      },
      [gridKey]: { type: "Headline", props: { text: item.headline } },
      [OPENED_NAME]: { type: "Label", props: { text: item.name } },
    },
  } as WidgetSpec;
}

/** The grid whose roster takes taps (`Hub::pointer_grid`, `sceneAction`'s `grid`). */
export interface GridTouch {
  id: string;
  /** One of its items is open: a tap on it goes back. */
  open: boolean;
  /** The pointed item's index. */
  pointer: number;
}

/** The grid alone full screen with a pointer, if any: touch on its roster is the device's. */
export function gridTouch(local: GridLocal, scene: Scene, specs: LiveWidgets): GridTouch | null {
  const id = aloneFull(scene);
  const p = id === null ? null : pointed(local, id, specs[id]);
  return id !== null && p ? { id, open: local.open === id, pointer: p.at } : null;
}

/**
 * A tap on the roster points at item `index` (`Hub::point`): the new state, else null (an item
 * open, no grid alone full screen with a pointer, no such item, or the pointer there already).
 */
export function gridPoint(
  local: GridLocal,
  scene: Scene,
  specs: LiveWidgets,
  index: number,
): GridLocal | null {
  const id = aloneFull(scene);
  if (id === null || local.open !== null) return null;
  const p = pointed(local, id, specs[id]);
  const to = p?.items[index];
  if (!p || !to || index === p.at) return null;
  return { ...local, pointers: { ...local.pointers, [id]: to.id } };
}

/**
 * The shelf alone full screen (#252, `Hub::shelf_choice`): its Entities element's key and its
 * pointed item's id, for the `choose` that brings that widget back; else null.
 */
export function shelfChoice(
  local: GridLocal,
  scene: Scene,
  specs: LiveWidgets,
): { element: string; value: string } | null {
  if (aloneFull(scene) !== SHELF_WIDGET) return null;
  const p = pointed(local, SHELF_WIDGET, specs[SHELF_WIDGET]);
  return p ? { element: p.key, value: p.item.id } : null;
}

/**
 * A short press on the scene: the new state when the grid took it, else null (the press goes on
 * to the OS or the hub, as `Hub::press` returns false).
 */
export function gridPress(
  local: GridLocal,
  scene: Scene,
  specs: LiveWidgets,
  button: "top" | "middle" | "bottom",
): GridLocal | null {
  const id = aloneFull(scene);
  if (!id) return null;
  const p = pointed(local, id, specs[id]);
  if (!p) return null;
  // The shelf brings back instead (`shelfChoice`, #252): middle goes on.
  if (button === "middle" && id === SHELF_WIDGET) return null;
  // Opening holds the pointed item by id (`Hub`'s `Opened::item`): a re-sort while open keeps
  // the same agent open.
  if (button === "middle")
    return local.open === id
      ? { ...local, open: null }
      : { pointers: { ...local.pointers, [id]: p.item.id }, open: id };
  const to = p.at + (button === "bottom" ? 1 : -1);
  if (to < 0 || to >= p.items.length) return null;
  return { ...local, pointers: { ...local.pointers, [id]: p.items[to]!.id } };
}

/**
 * After the scene or the specs changed: the pointer stays on its item by id (else the first),
 * and an opened item closes unless its grid is still alone full screen with a pointer and the
 * item still in it.
 */
export function gridFollow(local: GridLocal, scene: Scene, specs: LiveWidgets): GridLocal {
  let pointers = local.pointers;
  for (const [id, item] of Object.entries(pointers)) {
    const g = entitiesOf(specs[id]);
    if (!g || !g.items.some((i) => i.id === item)) {
      const { [id]: _, ...rest } = pointers;
      pointers = rest;
    }
  }
  let open = local.open;
  if (open !== null) {
    const held = local.pointers[open];
    const g = entitiesOf(specs[open]);
    const stays =
      aloneFull(scene) === open &&
      g !== null &&
      g.items.length > rowsOf(g) &&
      (held === undefined ? g.items.length > 0 : g.items.some((i) => i.id === held));
    if (!stays) open = null;
  }
  return pointers === local.pointers && open === local.open ? local : { pointers, open };
}

/**
 * The specs as the screen draws them: a grid's pointer in its Entities element
 * (`POINTER_PROP`), and the opened item in its grid's place. Everything else (holds, touch,
 * the OS) keeps the specs as sent.
 */
export function drawnSpecs(specs: LiveWidgets, local: GridLocal): LiveWidgets {
  let out: LiveWidgets | null = null;
  for (const [id, spec] of Object.entries(specs)) {
    const g = entitiesOf(spec);
    if (!g) continue;
    const at = pointerIn(local, id, g.items);
    let drawn: WidgetSpec;
    if (local.open === id && g.items.length > rowsOf(g))
      drawn = openedSpec(spec, g.items[at]!, g.key);
    else if (at === 0) continue;
    else {
      const el = spec.elements[g.key]!;
      drawn = {
        ...spec,
        elements: {
          ...spec.elements,
          [g.key]: { ...el, props: { ...el.props, [POINTER_PROP]: at } },
        },
      } as WidgetSpec;
    }
    (out ??= { ...specs })[id] = drawn;
  }
  return out ?? specs;
}
