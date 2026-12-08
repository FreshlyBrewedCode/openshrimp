import { createDirectiveRegistry, resolveElementProps } from "@json-render/core";
import { isTimeDirective, timeDirectives } from "./time.ts";
import type { WidgetSpec } from "./widget.ts";

/**
 * A widget with its bindings resolved. `times` lists the texts that came from a `$countdown` or
 * `$elapsed` (as shown at that moment; the root's `since` too), so the layout can measure them in their widest form
 * (`timeShape`) instead of this second's digits.
 */
export type ResolvedWidget = WidgetSpec & { times?: string[] };

/**
 * Resolve a widget's bindings at one moment, the way the lab draws it: `$state` from the
 * widget's own state (or `state` if given), time values at `now`. Detail parts that are lists
 * are joined with " · ". Uses json-render's resolver with the time directives plugged in.
 */
export function resolveWidget(
  widget: WidgetSpec,
  now: number,
  state: Record<string, unknown> = widget.state ?? {},
): ResolvedWidget {
  const directives = createDirectiveRegistry(timeDirectives(() => now));
  const elements: Record<string, unknown> = {};
  const times: string[] = [];
  for (const [key, el] of Object.entries(widget.elements)) {
    const raw = el.props as Record<string, unknown>;
    const props = resolveElementProps(raw, { stateModel: state, directives });
    const parts = Array.isArray(raw.text) ? raw.text : [raw.text];
    const shown = Array.isArray(props.text) ? props.text : [props.text];
    parts.forEach((p, i) => {
      if (isTimeDirective(p) && typeof shown[i] === "string") times.push(shown[i] as string);
    });
    // The root's `since` (the byline's time) ticks like a Value.
    if (isTimeDirective(raw.since) && typeof props.since === "string") times.push(props.since);
    if (el.type === "Detail" && Array.isArray(props.text)) props.text = props.text.join(" · ");
    elements[key] = { ...el, props };
  }
  return { ...widget, elements, ...(times.length ? { times } : {}) } as ResolvedWidget;
}
