import { createDirectiveRegistry, resolveElementProps } from "@json-render/core";
import { timeDirectives } from "./time.ts";
import type { WidgetSpec } from "./widget.ts";

/**
 * Resolve a widget's bindings at one moment, the way the lab draws it: `$state` from the
 * widget's own state (or `state` if given), time values at `now`. Detail parts that are lists
 * are joined with " · ". Uses json-render's resolver with the time directives plugged in.
 */
export function resolveWidget(
  widget: WidgetSpec,
  now: number,
  state: Record<string, unknown> = widget.state ?? {},
): WidgetSpec {
  const directives = createDirectiveRegistry(timeDirectives(() => now));
  const elements: Record<string, unknown> = {};
  for (const [key, el] of Object.entries(widget.elements)) {
    const props = resolveElementProps(el.props as Record<string, unknown>, {
      stateModel: state,
      directives,
    });
    if (el.type === "Detail" && Array.isArray(props.text)) props.text = props.text.join(" · ");
    elements[key] = { ...el, props };
  }
  return { ...widget, elements } as WidgetSpec;
}
