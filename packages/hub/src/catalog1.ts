import { ELEMENT_TYPES, type ElementType } from "@openshrimp/schema";
import type { DefinedElement } from "@openshrimp/protocol";
import type { CompiledWidget, Support } from "./compile.ts";

/**
 * The compatibility path for a device on catalog version 1: a board whose firmware is from
 * before the Headline epic (#65). The hub speaks catalog version 2; until the firmware follows
 * (#68) and is flashed, the board on the desk must not go blank, so the hub compiles each
 * version-2 widget down to what a version-1 device draws:
 *
 *   Headline        → its Value (the hero), or its Detail when the widget has a Value already
 *   Label           → its Label (the byline's name was the Label in version 1 too)
 *   kind: "agent"   → a Shrimp (working, asks for needs-you, idle otherwise)
 *   mark            → a Result (check, cross; warning and info have no version-1 form)
 *   since           → the last part of its Detail (the version-1 agent widget's elapsed time)
 *   kind, mark, since leave the root; status and surface stay.
 *
 * Remove this file, `CATALOG_1_ONLY` in packages/protocol and the `catalog === 1` branch in
 * hub.ts once the board runs the firmware of #68 (it announces catalog 2 in `hello`).
 */

export const COMPAT_CATALOG = 1;

/** Version-1 element types (version 2's minus Headline, plus Shrimp and Result). */
type V1Type = Exclude<ElementType, "Headline"> | "Shrimp" | "Result";
type V1Element = { key: string; type: V1Type; props: Record<string, unknown> };

/** What compile() may produce for a version-1 device: what it announced, plus Headline (converted here). */
export function catalog1Support(announced: readonly string[] | undefined): Support {
  const v2 = announced
    ? ELEMENT_TYPES.filter((t) => announced.includes(t))
    : ELEMENT_TYPES.filter((t) => t !== "Headline");
  return new Set<ElementType>([...v2, "Headline"]);
}

const SHRIMP = { working: "working", "needs-you": "asks", notice: "idle", calm: "idle" } as const;
const PART_MAX = 32;
const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

/** A compiled version-2 widget as a version-1 device draws it. */
export function toCatalog1(
  w: CompiledWidget,
  announced: readonly string[] | undefined,
): CompiledWidget {
  const has = (t: V1Type) => !announced || announced.includes(t);
  const hasValue = w.elements.some((e) => e.type === "Value");
  const out: V1Element[] = [];
  const taken = new Set<string>();
  const push = (e: V1Element) => {
    if (!has(e.type) || taken.has(e.type)) return;
    taken.add(e.type);
    out.push(e);
  };
  for (const e of w.elements as DefinedElement[]) {
    if (e.type === "Headline") {
      if (!hasValue) push({ key: e.key, type: "Value", props: { text: e.props.text } });
      else if (!w.elements.some((x) => x.type === "Detail"))
        push({ key: e.key, type: "Detail", props: { text: e.props.text } });
    } else push(e as V1Element);
    // The shrimp stood after the name; a mark after the hero.
    if (e.type === "Label" && w.kind === "agent")
      push({ key: "shrimp", type: "Shrimp", props: { state: SHRIMP[w.status] } });
    if ((e.type === "Headline" || e.type === "Value") && (w.mark === "check" || w.mark === "cross"))
      push({ key: "mark", type: "Result", props: { mark: w.mark } });
  }
  if (w.kind === "agent")
    push({ key: "shrimp", type: "Shrimp", props: { state: SHRIMP[w.status] } });
  if (w.since !== undefined && has("Detail")) {
    const at = out.findIndex((e) => e.type === "Detail");
    if (at < 0) out.push({ key: "since", type: "Detail", props: { text: [w.since] } });
    else {
      const text = out[at]!.props.text;
      const parts = (Array.isArray(text) ? text : [text]).slice(0, 2);
      out[at] = {
        ...out[at]!,
        props: {
          text: [...parts.map((p) => (typeof p === "string" ? cut(p, PART_MAX) : p)), w.since],
        },
      };
    }
  }
  return {
    status: w.status,
    ...(w.surface ? { surface: w.surface } : {}),
    elements: out as unknown as DefinedElement[],
  };
}
