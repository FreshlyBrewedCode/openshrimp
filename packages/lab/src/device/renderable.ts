import type { Define } from "@openshrimp/protocol";
import { SCHEMA_VERSION, type WidgetSpec } from "@openshrimp/schema";

/**
 * Compiled widget → the spec the lab's renderer draws.
 *
 * The hub sends `define`s: flat, bindings resolved, only the three time bindings left, elements
 * in keep-order. The renderer (`WidgetPane`, `layoutWidget`) takes json-render specs and
 * resolves time bindings at a clock it is given. A compiled widget is already a valid spec in
 * everything but its envelope, so this only wraps it: a `Widget` root whose children are the
 * elements' keys, in order. No re-validation, no `$state` (there is none). The time bindings
 * stay in the props, so they tick on whatever clock the view passes to `WidgetPane`.
 */
export function renderable(
  define: Pick<Define, "status" | "surface" | "kind" | "mark" | "since" | "elements">,
): WidgetSpec {
  // The root's key must not collide with an element's (a spec may call a child "widget").
  let root = "widget";
  while (define.elements.some((el) => el.key === root)) root += "-";
  const elements: Record<string, unknown> = {
    [root]: {
      type: "Widget",
      props: {
        status: define.status,
        ...(define.surface ? { surface: define.surface } : {}),
        ...(define.kind ? { kind: define.kind } : {}),
        ...(define.mark ? { mark: define.mark } : {}),
        ...(define.since !== undefined ? { since: define.since } : {}),
      },
      children: define.elements.map((el) => el.key),
    },
  };
  for (const el of define.elements) elements[el.key] = { type: el.type, props: el.props };
  return { schemaVersion: SCHEMA_VERSION, root, elements } as WidgetSpec;
}
