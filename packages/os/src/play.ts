import {
  applyStep,
  type LiveWidgets,
  type Scenario,
  type ScenarioStep,
  type Status,
} from "@openshrimp/schema";
import { nextDeadline, reduce, type OsInput } from "./reduce.ts";
import type { Scene } from "@openshrimp/protocol";
import { sceneOf } from "./scene-of.ts";
import { createState, osSurface, type OsState } from "./state.ts";

export interface PlayedScene {
  /** Milliseconds after the scenario's start. */
  at: number;
  /** Index of the timeline step that led here; absent for a time rule (tick). */
  step?: number;
  scene: Scene;
}

/**
 * Play a (validated) scenario through the reducer: one scene per timeline step, plus one per
 * time rule that fires between steps (a peek settling, a notice going quiet). Time is the
 * scenario's `at`; the scene hint seeds the direction and a hinted focus.
 */
export function playScenario(scenario: Scenario): PlayedScene[] {
  const hint = scenario.sceneHint;
  let state: OsState = createState({
    profile: scenario.profile,
    direction: hint?.direction,
    focus: hint?.layout === "focus" ? hint.focus : undefined,
  });
  let live: LiveWidgets = {};
  const out: PlayedScene[] = [];
  for (const [i, step] of scenario.timeline.entries()) {
    for (let d = nextDeadline(state); d !== null && d < step.at; d = nextDeadline(state)) {
      state = reduce(state, { type: "tick" }, d);
      out.push({ at: d, scene: sceneOf(state) });
    }
    live = applyStep(live, step, scenario);
    state = reduce(state, toInput(step, live), step.at);
    out.push({ at: step.at, step: i, scene: sceneOf(state) });
  }
  return out;
}

/** A scenario step as the OS sees it: status and surface read from the widget after the step. */
export function toInput(step: ScenarioStep, live: LiveWidgets): OsInput {
  switch (step.type) {
    case "add":
    case "update": {
      const spec = live[step.widget]!;
      const props = spec.elements[spec.root]!.props as { status: Status };
      const surface = osSurface(spec);
      return {
        type: step.type,
        widget: step.widget,
        status: props.status,
        ...(surface ? { surface } : {}),
        // A new spec is news (new content); `set` only changes values.
        ...(step.type === "update" && step.spec ? { news: true } : {}),
      };
    }
    case "status":
      return { type: "status", widget: step.widget, status: step.status };
    case "dismiss":
      return { type: "dismiss", widget: step.widget };
    case "put-away":
      return { type: "put-away", widget: step.widget };
    case "bring-back":
      return { type: "bring-back", widget: step.widget };
    case "shelf":
      return { type: "shelf" };
    case "button":
      return { type: "button", button: step.button, press: step.press ?? "short" };
    case "input":
      return {
        type: "input",
        widget: step.widget,
        element: step.element,
        event: step.event,
        value: step.value,
      };
  }
}
