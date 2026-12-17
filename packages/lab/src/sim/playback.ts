import {
  createState,
  nextDeadline,
  reduce,
  sceneOf,
  shelfSpec,
  toInput,
  type OsInput,
  type OsState,
  type Scene,
} from "@openshrimp/os";
import { withAnswers, type Answer } from "../render/answered.ts";
import {
  drawnSpecs,
  gridFollow,
  gridPoint,
  gridPress,
  gridTouch,
  NO_GRID,
  shelfChoice,
  type GridLocal,
  type GridTouch,
} from "./grid.ts";
import {
  applyStep,
  type LiveWidgets,
  type Scenario,
  type Status,
  type WidgetSpec,
} from "@openshrimp/schema";
import { SHELF_WIDGET } from "@openshrimp/protocol";
import { IN_USE_EVERY_MS } from "./hold.ts";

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
  /** The grids' device state: their pointers and an opened item (`grid.ts`, #222). */
  grid: GridLocal;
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
    grid: NO_GRID,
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
      widgets = held(widgets, widgets, state);
      continue;
    }
    if (step && step.at <= t) {
      const before = widgets;
      widgets = applyStep(widgets, step, pb.scenario);
      state = reduce(state, toInput(step, widgets), step.at);
      widgets = held(widgets, before, state);
      next++;
      continue;
    }
    break;
  }
  return followed({ ...pb, state, widgets, next, t });
}

/**
 * The widgets the device has: the playback's, and the shelf's while it is open (`shelfSpec`,
 * as the hub composes `os:shelf`, #252).
 */
function withShelf(pb: Playback): LiveWidgets {
  if (!pb.state.shelf) return pb.widgets;
  // A countdown's end as a clock time in the browser's time zone (the hub uses its own).
  const shelf = shelfSpec(
    pb.state,
    (id) => pb.widgets[id],
    clockOf(pb),
    (ms) => -new Date(ms).getTimezoneOffset(),
  );
  return shelf ? { ...pb.widgets, [SHELF_WIDGET]: shelf } : pb.widgets;
}

/** The grids' device state after the scene or the specs changed (`gridFollow`). */
function followed(pb: Playback): Playback {
  const grid = gridFollow(pb.grid, sceneOf(pb.state), withShelf(pb));
  return grid === pb.grid ? pb : { ...pb, grid };
}

/**
 * The specs of exactly the widgets the OS holds: one it still shows after a dismissal (an
 * answered ask, for its "got it") keeps its spec from `before`; one it let go of loses it.
 */
function held(widgets: LiveWidgets, before: LiveWidgets, state: OsState): LiveWidgets {
  const ids = new Set(state.widgets.map((w) => w.id));
  let out: LiveWidgets | null = null;
  for (const id of ids) if (!widgets[id] && before[id]) (out ??= { ...widgets })[id] = before[id]!;
  for (const id of Object.keys(widgets))
    if (!ids.has(id)) {
      out ??= { ...widgets };
      delete out[id];
    }
  return out ?? widgets;
}

/**
 * The specs as the screen draws them: an answered widget's Choice shows its answer confirmed
 * (`render/answered.ts`), from the OS state; a grid with its pointer, or its opened item in its
 * place (`grid.ts`).
 */
export function specsNow(pb: Playback): LiveWidgets {
  return drawnSpecs(sentSpecs(pb), pb.grid);
}

/**
 * The specs with their answers but without the grids' device state: what touch hits and holds
 * see (a grid as sent, never its opened item).
 */
export function sentSpecs(pb: Playback): LiveWidgets {
  const answers: Record<string, Answer | undefined> = {};
  for (const w of pb.state.widgets) if (w.answered) answers[w.id] = w.answered;
  return withAnswers(withShelf(pb), answers);
}

/** Start again and run to `t` (hand-made changes are dropped). */
export function seek(pb: Playback, t: number): Playback {
  return advance(startPlayback(pb.scenario), t);
}

/**
 * An input from the person at the simulator (a button, a touch), at the playback's time. A
 * widget the OS dismissed (a notice seen with a long top press, the left button held) leaves the specs too, as
 * the hub drops it when the device reports the dismissal.
 */
export function send(pb: Playback, input: OsInput): Playback {
  // A grid alone full screen takes left, right and middle itself, as the board does (#222).
  if (input.type === "button" && (input.press ?? "short") === "short") {
    const grid = gridPress(pb.grid, sceneOf(pb.state), withShelf(pb), input.button);
    // A step on the open shelf: in use (at most every `IN_USE_EVERY_MS`), its calm time again.
    const shelf = pb.state.shelf;
    if (grid && shelf && pb.t - shelf.at >= IN_USE_EVERY_MS)
      return send({ ...pb, grid }, { type: "shelf" });
    if (grid) return { ...pb, grid };
    // The shelf (#252): middle brings the pointed widget back (the device's `choose`).
    const c =
      input.button === "middle" ? shelfChoice(pb.grid, sceneOf(pb.state), withShelf(pb)) : null;
    if (c) return send(pb, { type: "input", widget: SHELF_WIDGET, event: "choose", ...c });
  }
  const state = reduce(pb.state, input, pb.t);
  if (state === pb.state) return pb;
  return followed({ ...pb, state, widgets: held(pb.widgets, pb.widgets, state) });
}

/** A tap on the roster of the grid alone full screen points at item `index` (#223). */
export function point(pb: Playback, index: number): Playback {
  const grid = gridPoint(pb.grid, sceneOf(pb.state), withShelf(pb), index);
  return grid ? { ...pb, grid } : pb;
}

/** The grid whose roster takes taps now (`gridTouch`). */
export function touchGrid(pb: Playback): GridTouch | null {
  return gridTouch(pb.grid, sceneOf(pb.state), withShelf(pb));
}

/**
 * Add or replace a widget by hand (what the hub does when an agent calls `show`). `quiet`: a
 * notice settled from the start (the hub's answered ask, `OsInput`'s `quiet`).
 */
export function put(pb: Playback, id: string, spec: WidgetSpec, quiet = false): Playback {
  const type = pb.widgets[id] ? "update" : "add";
  const widgets = { ...pb.widgets, [id]: spec };
  const input = toInput({ at: pb.t, type, widget: id }, widgets);
  const settled = quiet && (input.type === "add" || input.type === "update");
  const state = reduce(pb.state, settled ? { ...input, quiet: true } : input, pb.t);
  return followed({ ...pb, widgets, state });
}

/**
 * Send a widget away by hand, as the device's `dismiss` does through the hub (ADR 0017): put
 * away, so a finished one is dismissed and one that is alive goes to the shelf.
 */
export function remove(pb: Playback, id: string): Playback {
  if (!pb.widgets[id]) return pb;
  const state = reduce(pb.state, { type: "put-away", widget: id }, pb.t);
  return followed({ ...pb, widgets: held(pb.widgets, pb.widgets, state), state });
}

/**
 * The control centre's tile "Clear" (#255), as the hub's `clear` does it: put away every live
 * widget (on screen or waiting for room) that is not an open question.
 */
export function clearAll(pb: Playback): Playback {
  let next = pb;
  for (const w of pb.state.widgets)
    if (w.hidden === undefined && w.status !== "needs-you") next = remove(next, w.id);
  return next;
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
  return followed({ ...pb, widgets, state: reduce(pb.state, toInput(step, widgets), pb.t) });
}
