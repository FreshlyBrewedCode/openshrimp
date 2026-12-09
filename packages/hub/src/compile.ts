import type { Define, DefinedElement } from "@openshrimp/protocol";
import {
  bindTimes,
  ELEMENTS,
  ELEMENT_TYPES,
  isTimeDirective,
  timeFields,
  type ElementType,
  type WidgetSpec,
} from "@openshrimp/schema";

/**
 * The compile step: a validated widget spec + its state → the `define` a given device gets.
 * `$state` bindings are resolved, elements the device lacks are replaced by their fallbacks
 * (the catalog names each fallback; converting the props is done here), and only the typed time
 * bindings are left for the device to evaluate (principle 3). Pure: no clock, no I/O.
 */

/** What a device draws (from its `hello`); all elements when it said nothing. */
export type Support = ReadonlySet<ElementType>;
export const FULL_SUPPORT: Support = new Set(ELEMENT_TYPES);

export type Props = Record<string, unknown>;
export type CompiledWidget = Omit<Define, "t" | "id" | "rev">;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Read a JSON Pointer (`/a/b/0`) out of a value. */
export function getPointer(root: unknown, pointer: string): { found: boolean; value?: unknown } {
  let cur: unknown = root;
  for (const raw of pointer.split("/").slice(1)) {
    const part = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(cur) && /^\d+$/.test(part) && Number(part) < cur.length)
      cur = cur[Number(part)];
    else if (isObject(cur) && Object.hasOwn(cur, part)) cur = cur[part];
    else return { found: false };
  }
  return { found: true, value: cur };
}

/** Write a JSON Pointer into a state object (creating objects on the way), immutably. */
export function setPointer(
  root: Record<string, unknown>,
  pointer: string,
  value: unknown,
): Record<string, unknown> {
  const parts = pointer
    .split("/")
    .slice(1)
    .map((p) => p.replaceAll("~1", "/").replaceAll("~0", "~"));
  const write = (node: unknown, i: number): unknown => {
    if (i === parts.length) return value;
    const obj = isObject(node) ? { ...node } : {};
    obj[parts[i]!] = write(obj[parts[i]!], i + 1);
    return obj;
  };
  return write(root, 0) as Record<string, unknown>;
}

const isStateRef = (v: unknown): v is { $state: string } =>
  isObject(v) && typeof v.$state === "string";

/** Every `$state` path a widget binds, with where (for error messages). */
export function stateBindings(spec: WidgetSpec): { path: string; at: string }[] {
  const out: { path: string; at: string }[] = [];
  for (const [key, el] of Object.entries(spec.elements))
    for (const [prop, value] of Object.entries(el.props as Props)) {
      const values = Array.isArray(value) ? value : [value];
      for (const v of values) {
        if (isStateRef(v)) out.push({ path: v.$state, at: `/elements/${key}/props/${prop}` });
        // A time value's times may be bound too (#96): { "$countdown": { "$state": "/end" } }.
        else if (isTimeDirective(v)) {
          const k = Object.keys(v).find((x) => x.startsWith("$")) as "$countdown";
          for (const f of timeFields(k)) {
            const t = (v as Record<string, unknown>)[f];
            if (isStateRef(t))
              out.push({ path: t.$state, at: `/elements/${key}/props/${prop}/${f}` });
          }
        }
      }
    }
  return out;
}

/**
 * Bindings the state does not hold. The device can't draw a missing value, so the hub refuses
 * such a widget (seed every bound path in `state`) instead of inventing a placeholder.
 */
export function missingBindings(spec: WidgetSpec, state: unknown): string[] {
  return stateBindings(spec)
    .filter((b) => !getPointer(state, b.path).found)
    .map(
      (b) =>
        `Error at ${b.at}: binds ${b.path}, which the widget's state does not hold; add it to "state".`,
    );
}

function resolveValue(value: unknown, state: unknown): unknown {
  if (isStateRef(value)) return getPointer(state, value.$state).value;
  // The device gets timestamps only: a time value's bound times are read here.
  return bindTimes(value, (p) => getPointer(state, p).value);
}

function resolveProps(type: ElementType, props: Props, state: unknown): Props {
  const out: Props = {};
  for (const [prop, raw] of Object.entries(props)) {
    let v: unknown = resolveValue(raw, state);
    if (type === "Detail" && prop === "text" && Array.isArray(v))
      v = v.map((part) => {
        const r = resolveValue(part, state);
        return isTimeDirective(r) || typeof r === "string" ? r : String(r);
      });
    else if (type === "Detail" && prop === "text" && isObject(v) && !isTimeDirective(v))
      v = String(v);
    else if (type === "Detail" && prop === "text" && isTimeDirective(v)) v = [v];
    if (v !== undefined) out[prop] = v;
  }
  return out;
}

type Row = { text: string; state: "done" | "current" | "todo" };

/** Props of `from` converted for its fallback `to`; null drops the element. */
export function convert(from: ElementType, to: ElementType, props: Props): Props | null {
  switch (`${from}>${to}`) {
    case "EdgeGauge>Bar":
      return { value: props.value };
    case "Steps>Bar": {
      const count = Number(props.count);
      return { value: count > 0 ? Math.min(1, Number(props.done) / count) : 0 };
    }
    case "List>Detail": {
      // The current row (or the next to do) with the count done, like the checklist's strip.
      const rows = (props.rows as Row[]) ?? [];
      const row =
        rows.find((r) => r.state === "current") ??
        rows.find((r) => r.state === "todo") ??
        rows.at(-1);
      const done = rows.filter((r) => r.state === "done").length;
      return { text: [row?.text ?? "List", `${done}/${rows.length}`] };
    }
    case "Toggle>Value":
      return { text: props.on ? "On" : "Off" };
    case "ShortCode>Value":
      return { text: props.code };
    case "PhoneOption>Choice": {
      const options = (props.options as { label: string; value: string }[]).map((o) => ({
        label: o.label,
        value: o.value,
      }));
      return { options };
    }
    default:
      return null;
  }
}

/**
 * Compile a widget for a device. Elements come out in keep-order; an element the device lacks
 * walks its fallback chain, and is dropped when the chain ends or the fallback would exceed its
 * type's limit (a second Bar, a second Value).
 */
export function compile(
  spec: WidgetSpec,
  state: unknown,
  support: Support = FULL_SUPPORT,
): CompiledWidget {
  const root = spec.elements[spec.root]!;
  if (root.type !== "Widget") throw new Error("compile: the root is not a Widget");
  const counts = new Map<ElementType, number>();
  const elements: DefinedElement[] = [];
  for (const key of root.children) {
    const el = spec.elements[key];
    if (!el || el.type === "Widget") continue;
    let type: ElementType = el.type;
    let props: Props | null = resolveProps(type, el.props as Props, state);
    while (props && !support.has(type)) {
      const next = ELEMENTS[type].fallback;
      props = next ? convert(type, next, props) : null;
      if (next) type = next;
    }
    if (!props) continue;
    const n = counts.get(type) ?? 0;
    if (n >= ELEMENTS[type].max) continue;
    counts.set(type, n + 1);
    elements.push({ key, type, props });
  }
  return { ...rootOf(root.props), elements };
}

/** The root's props as a `define` carries them (unset ones left out). */
function rootOf(p: Extract<WidgetSpec["elements"][string], { type: "Widget" }>["props"]) {
  return {
    status: p.status,
    ...(p.surface ? { surface: p.surface } : {}),
    ...(p.kind ? { kind: p.kind } : {}),
    ...(p.mark ? { mark: p.mark } : {}),
    ...(p.since !== undefined ? { since: p.since } : {}),
  };
}

/**
 * The shape of a widget: everything but prop values. Two specs with the same shape differ only
 * in values, so the change goes out as a `patch` under the same `rev`; anything else (the root's
 * props: status, surface, kind, mark, since; elements, their order or which props are set) is a
 * new `rev` and a `define`.
 */
export function shapeOf(spec: WidgetSpec): string {
  const root = spec.elements[spec.root]!;
  if (root.type !== "Widget") return "";
  return JSON.stringify([
    rootOf(root.props),
    root.children.map((k) => {
      const el = spec.elements[k];
      return el ? [k, el.type, Object.keys(el.props as Props).sort()] : [k];
    }),
  ]);
}

/**
 * The patch from one compiled form to the next, or null when the structure differs (then a
 * `define` is due). Empty when nothing changed.
 */
export function diff(prev: CompiledWidget, next: CompiledWidget): Record<string, Props> | null {
  const { elements: _a, ...rootA } = prev;
  const { elements: _b, ...rootB } = next;
  if (JSON.stringify(rootA) !== JSON.stringify(rootB)) return null;
  if (prev.elements.length !== next.elements.length) return null;
  const set: Record<string, Props> = {};
  for (let i = 0; i < next.elements.length; i++) {
    const a = prev.elements[i]!;
    const b = next.elements[i]!;
    if (a.key !== b.key || a.type !== b.type) return null;
    const keys = new Set([...Object.keys(a.props), ...Object.keys(b.props)]);
    for (const k of keys) {
      if (!(k in b.props)) return null;
      if (JSON.stringify(a.props[k]) !== JSON.stringify(b.props[k]))
        (set[b.key] ??= {})[k] = b.props[k];
    }
  }
  return set;
}
