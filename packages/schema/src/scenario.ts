import { z } from "zod";
import { ELEMENTS, SCHEMA_VERSION, type ElementType } from "./catalog.ts";
import { Timestamp } from "./time.ts";
import { PROFILE_IDS, Status } from "./tokens.ts";
import { validateWidget, type Issue, type WidgetSpec } from "./widget.ts";

/**
 * Scenarios: plain JSON files both renderers play. A scenario holds widget specs, a hint for
 * the scene it starts in, and a timeline of timed steps. The steps are the inputs the OS
 * reducer takes (widget added, updated, status changed, dismissed, put away, brought back; the
 * shelf opened; button pressed; touch input), so the OS simulator can play them without knowing about scenarios.
 */

const Key = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

const at = z.number().int().min(0).describe("milliseconds after the scenario's start");
const note = z.string().optional().describe("what happens, for people watching");

export const ScenarioStep = z.discriminatedUnion("type", [
  z.strictObject({
    at,
    note,
    type: z.literal("add"),
    widget: Key.describe("the widget instance to show"),
    spec: Key.optional().describe("key in `widgets`; defaults to the instance id"),
  }),
  z.strictObject({
    at,
    note,
    type: z.literal("update"),
    widget: Key,
    spec: Key.optional().describe("replace the whole spec with this entry of `widgets`"),
    set: z
      .record(Key, z.record(z.string(), z.unknown()))
      .optional()
      .describe("element key -> props to merge (shallow)"),
  }),
  z.strictObject({ at, note, type: z.literal("status"), widget: Key, status: Status }),
  z.strictObject({ at, note, type: z.literal("dismiss"), widget: Key }),
  z
    .strictObject({ at, note, type: z.literal("put-away"), widget: Key })
    .describe("put away (ADR 0017): dismissed if finished, hidden (the shelf) if alive"),
  z
    .strictObject({ at, note, type: z.literal("bring-back"), widget: Key })
    .describe("back from the shelf, full screen"),
  z
    .strictObject({ at, note, type: z.literal("shelf") })
    .describe(
      "open the shelf (#252: the edge swipe, the ladder's second step); a press or a choice closes it",
    ),
  z.strictObject({
    at,
    note,
    type: z.literal("button"),
    button: z.enum(["top", "middle", "bottom"]),
    press: z.enum(["short", "long"]).optional(),
  }),
  z.strictObject({
    at,
    note,
    type: z.literal("input"),
    widget: Key,
    element: z.string(),
    event: z.enum(["choose", "toggle"]),
    value: z.union([z.string(), z.boolean()]),
  }),
]);
export type ScenarioStep = z.infer<typeof ScenarioStep>;

export const SceneHint = z.strictObject({
  layout: z.enum(["focus", "stack"]),
  direction: z.enum(["vertical", "horizontal"]).optional(),
  focus: Key.optional().describe("the widget in focus or open"),
});

export const ScenarioSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: Key,
  title: z.string().min(1),
  description: z.string().optional(),
  profile: z.enum(PROFILE_IDS),
  start: Timestamp.describe("the clock at at = 0; time values in widgets are absolute"),
  sceneHint: SceneHint.optional().describe("how the scene starts; the scene policy may ignore it"),
  widgets: z.record(Key, z.unknown()).describe("widget specs by key (see widget.schema.json)"),
  timeline: z.array(ScenarioStep).min(1),
});
export type Scenario = Omit<z.infer<typeof ScenarioSchema>, "widgets"> & {
  widgets: Record<string, WidgetSpec>;
};

/** Widget instances on screen, by instance id. */
export type LiveWidgets = Record<string, WidgetSpec>;

/**
 * Apply one step to the widgets on screen. Content steps (add, update, status, dismiss) change
 * them; button and input steps are for the OS and leave them as they are. Pure; throws on a step
 * that references something missing (validateScenario reports those first).
 */
export function applyStep(live: LiveWidgets, step: ScenarioStep, scenario: Scenario): LiveWidgets {
  const spec = (key: string): WidgetSpec => {
    const s = scenario.widgets[key];
    if (!s) throw new Error(`scenario has no widget spec "${key}"`);
    return structuredClone(s);
  };
  const current = (id: string): WidgetSpec => {
    const w = live[id];
    if (!w) throw new Error(`widget "${id}" is not on screen`);
    return w;
  };
  switch (step.type) {
    case "add":
      return { ...live, [step.widget]: spec(step.spec ?? step.widget) };
    case "update": {
      let next = step.spec ? spec(step.spec) : structuredClone(current(step.widget));
      if (step.set) {
        next = structuredClone(next);
        for (const [key, props] of Object.entries(step.set)) {
          const el = next.elements[key];
          if (!el) throw new Error(`widget "${step.widget}" has no element "${key}"`);
          el.props = { ...el.props, ...props } as typeof el.props;
        }
      }
      return { ...live, [step.widget]: next };
    }
    case "status": {
      const next = structuredClone(current(step.widget));
      const root = next.elements[next.root];
      if (root?.type === "Widget") root.props = { ...root.props, status: step.status };
      return { ...live, [step.widget]: next };
    }
    case "dismiss": {
      current(step.widget);
      const { [step.widget]: _, ...rest } = live;
      return rest;
    }
    case "put-away": {
      // A finished widget (a notice) is dismissed; one that is alive stays live, on the shelf.
      const w = current(step.widget);
      const root = w.elements[w.root]?.props as { status?: string } | undefined;
      if (root?.status !== "notice") return live;
      const { [step.widget]: _, ...rest } = live;
      return rest;
    }
    case "bring-back":
      current(step.widget);
      return live;
    default:
      return live;
  }
}

export interface ScenarioResult {
  ok: boolean;
  issues: Issue[];
  scenario?: Scenario;
}

/**
 * Validate a scenario: its shape, every widget spec, and the timeline played from start to end
 * (references exist, steps are in time order, and every widget stays valid after each step).
 */
export function validateScenario(input: unknown): ScenarioResult {
  const issues: Issue[] = [];
  const error = (path: string, message: string) =>
    issues.push({ severity: "error", path, message });
  const parsed = ScenarioSchema.safeParse(input);
  if (!parsed.success) {
    for (const iss of parsed.error.issues)
      error("/" + iss.path.join("/"), `${iss.path.join(".") || "scenario"}: ${iss.message}`);
    return { ok: false, issues };
  }
  const raw = parsed.data;
  for (const [key, w] of Object.entries(raw.widgets)) {
    for (const iss of validateWidget(w).issues)
      issues.push({ ...iss, path: `/widgets/${key}${iss.path}` });
  }
  if (issues.some((i) => i.severity === "error")) return { ok: false, issues };
  const scenario = raw as Scenario;

  let live: LiveWidgets = {};
  let last = 0;
  for (const [i, step] of scenario.timeline.entries()) {
    const path = `/timeline/${i}`;
    if (step.at < last)
      error(path, `step ${i} is at ${step.at} ms, before the step before it (${last} ms).`);
    last = step.at;
    if (step.type === "add" && live[step.widget])
      error(
        path,
        `step ${i} adds "${step.widget}", which is already on screen; update it instead.`,
      );
    if (step.type === "update" && !step.spec && !step.set)
      error(path, `step ${i} updates "${step.widget}" with neither "spec" nor "set".`);
    if (step.type === "input") {
      const w = live[step.widget];
      const el = w?.elements[step.element];
      const events = el && el.type !== "Widget" ? ELEMENTS[el.type as ElementType].events : [];
      if (!w) error(path, `step ${i} sends input to "${step.widget}", which is not on screen.`);
      else if (!events.includes(step.event))
        error(
          path,
          `step ${i}: element "${step.element}" of "${step.widget}" does not report "${step.event}".`,
        );
      continue;
    }
    try {
      live = applyStep(live, step, scenario);
    } catch (e) {
      error(path, `step ${i}: ${(e as Error).message}.`);
      continue;
    }
    if ("widget" in step && live[step.widget] && step.type !== "dismiss") {
      for (const iss of validateWidget(live[step.widget]).issues)
        if (iss.severity === "error")
          error(`${path}${iss.path}`, `after step ${i}, widget "${step.widget}": ${iss.message}`);
    }
  }
  const ok = !issues.some((i) => i.severity === "error");
  return ok ? { ok, issues, scenario } : { ok, issues };
}
