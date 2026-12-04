import {
  createState,
  nextDeadline,
  reduce,
  sceneOf,
  toInput,
  type OsInput,
  type OsState,
  type Scene,
} from "@openshrimp/os";
import {
  applyStep,
  type LiveWidgets,
  type Scenario,
  type Status,
  type WidgetSpec,
} from "@openshrimp/schema";

/**
 * The simulator's local scene source: a scenario played through the OS reducer, step by step,
 * as the clock runs, plus whatever the person at the simulator does on top (buttons, touches,
 * widgets added by hand). Pure: every function returns a new playback. The hub will replace
 * this source; the simulator's view only sees `scene` and `widgets`.
 */
export interface Playback {
  scenario: Scenario;
  state: OsState;
  /** Widget specs on screen, by instance id (the scenario's and hand-made ones). */
  widgets: LiveWidgets;
  /** Scenario time (ms after its start) the playback has reached. */
  t: number;
  /** Index of the next timeline step. */
  next: number;
}

export function startPlayback(scenario: Scenario): Playback {
  const hint = scenario.sceneHint;
  return {
    scenario,
    state: createState({
      profile: scenario.profile,
      direction: hint?.direction,
      focus: hint?.layout === "focus" ? hint.focus : undefined,
    }),
    widgets: {},
    t: 0,
    next: 0,
  };
}

/**
 * Run the clock forward to `t`: every timeline step due by then and every time rule (a peek
 * settling, a notice going quiet) in order, each at its own time, as `playScenario` does.
 * Going backwards is not possible: start again and advance (`seek`).
 */
export function advance(pb: Playback, t: number): Playback {
  if (t < pb.t) return pb;
  let { state, widgets, next } = pb;
  const steps = pb.scenario.timeline;
  for (;;) {
    const step = steps[next];
    const deadline = nextDeadline(state);
    if (deadline !== null && deadline <= t && (!step || deadline < step.at)) {
      state = reduce(state, { type: "tick" }, deadline);
      continue;
    }
    if (step && step.at <= t) {
      widgets = applyStep(widgets, step, pb.scenario);
      state = reduce(state, toInput(step, widgets), step.at);
      next++;
      continue;
    }
    break;
  }
  return { ...pb, state, widgets, next, t };
}

/** Start again and run to `t` (hand-made changes are dropped). */
export function seek(pb: Playback, t: number): Playback {
  return advance(startPlayback(pb.scenario), t);
}

/**
 * An input from the person at the simulator (a button, a touch), at the playback's time. A
 * widget the OS dismissed (a notice seen with a long middle press) leaves the specs too, as
 * the hub drops it when the device reports the dismissal.
 */
export function send(pb: Playback, input: OsInput): Playback {
  const state = reduce(pb.state, input, pb.t);
  if (state === pb.state) return pb;
  const live = new Set(state.widgets.map((w) => w.id));
  const gone = Object.keys(pb.widgets).filter((id) => !live.has(id));
  if (gone.length === 0) return { ...pb, state };
  const widgets = { ...pb.widgets };
  for (const id of gone) delete widgets[id];
  return { ...pb, state, widgets };
}

/** Add or replace a widget by hand (what the hub does when an agent calls `show`). */
export function put(pb: Playback, id: string, spec: WidgetSpec): Playback {
  const type = pb.widgets[id] ? "update" : "add";
  const widgets = { ...pb.widgets, [id]: spec };
  const state = reduce(pb.state, toInput({ at: pb.t, type, widget: id }, widgets), pb.t);
  return { ...pb, widgets, state };
}

/** Remove a widget by hand. */
export function remove(pb: Playback, id: string): Playback {
  if (!pb.widgets[id]) return pb;
  const { [id]: _, ...widgets } = pb.widgets;
  return { ...pb, widgets, state: reduce(pb.state, { type: "dismiss", widget: id }, pb.t) };
}

export function sceneNow(pb: Playback): Scene {
  return sceneOf(pb.state);
}

/** The scenario clock (ms since the epoch) at the playback's time: what time values show. */
export function clockOf(pb: Playback): number {
  return Date.parse(pb.scenario.start) + pb.t;
}

/** When the scenario's last step plays (ms after its start). */
export function endOf(scenario: Scenario): number {
  return scenario.timeline.at(-1)?.at ?? 0;
}

/** Change a widget's status by hand, as a scenario's `status` step does. */
export function setStatus(pb: Playback, id: string, status: Status): Playback {
  if (!pb.widgets[id]) return pb;
  const step = { at: pb.t, type: "status" as const, widget: id, status };
  const widgets = applyStep(pb.widgets, step, pb.scenario);
  return { ...pb, widgets, state: reduce(pb.state, toInput(step, widgets), pb.t) };
}
