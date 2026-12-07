import type { WidgetSpec } from "@openshrimp/schema";

/** The option a person chose on a widget's Choice (or PhoneOption). */
export interface Answer {
  element: string;
  value: string;
}

/**
 * The widget as the device draws it once answered: the Choice carries `chosen` (a draw-only
 * prop, never part of the catalog: a model cannot set it), so the layout draws the chosen
 * button confirmed (filled, with a check) and the other one dimmed, without touch targets.
 * Where the answer comes from is the source's business: the device's own event in Hub mode, the
 * OS state (`WidgetEntry.answered`) when the lab plays locally.
 */
export function withAnswer(spec: WidgetSpec, answer: Answer | undefined): WidgetSpec {
  const el = answer && spec.elements[answer.element];
  if (!el || (el.type !== "Choice" && el.type !== "PhoneOption")) return spec;
  return {
    ...spec,
    elements: {
      ...spec.elements,
      [answer.element]: { ...el, props: { ...el.props, chosen: answer.value } },
    },
  } as WidgetSpec;
}

/** `withAnswer` over a record of widgets; the same record when nothing is answered. */
export function withAnswers(
  widgets: Record<string, WidgetSpec>,
  answers: Record<string, Answer | undefined>,
): Record<string, WidgetSpec> {
  let out: Record<string, WidgetSpec> | null = null;
  for (const [id, answer] of Object.entries(answers)) {
    const spec = widgets[id];
    if (!spec || !answer) continue;
    const next = withAnswer(spec, answer);
    if (next !== spec) (out ??= { ...widgets })[id] = next;
  }
  return out ?? widgets;
}
