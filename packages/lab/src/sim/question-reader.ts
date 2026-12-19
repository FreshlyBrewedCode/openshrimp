import type { agentQuestions, WaitingAsk } from "../../../hub/src/agent-questions.ts";
import {
  questionPills,
  type GridAgent,
  type QuestionCard,
  type QuestionGrid,
  type QuestionGridLayout,
} from "../render/layout.ts";
import { metric } from "../render/tokens.ts";
import { MARK_MS, SIDE_MS } from "./hold.ts";
import { contains, LIVE_MS, Recogniser, TAP_TRAVEL } from "./touch.ts";

export interface ReaderAgent {
  task: string;
  /** A short display line, never the batch. */
  headline: string;
  questions: Pick<
    ReturnType<typeof agentQuestions>,
    "status" | "forDisplay" | "wantsAttention" | "later"
  >;
}

type Point = { x: number; y: number };
export type ReaderButton = "left" | "middle" | "right";
type Control =
  | ReaderButton
  | (Point & { roster?: number | null; header?: QuestionGridLayout["questionHead"] });
type Press = {
  id: string;
  control: Control;
  start: number;
  ask?: WaitingAsk;
  live: boolean;
  touch?: Recogniser;
  leftTarget?: boolean;
};

const minute = 60_000;
const age = (ms: number) => (ms < minute ? "now" : Math.floor(ms / minute) + "m");

/**
 * One project's fixed roster, with a stable lifecycle per agent. Poll view after reports and
 * as the clock advances (including while held). Retain only the opening handle and page.
 */
export function questionReader(project: string, agents: readonly ReaderAgent[], now: () => number) {
  if (!agents.length || agents.length > metric("Entities", "places", "half"))
    throw new RangeError("Invalid roster size");
  let order = [...agents];
  let pointer = 0;
  let idleAt = 0;
  let open: { ask: WaitingAsk; page: number; since: number } | undefined;
  let goneUntil = 0;
  const downIds = new Set<string>();
  let press: Press | undefined;
  const pointed = () => order[pointer]!;
  const rank = ({ questions }: ReaderAgent) =>
    questions.wantsAttention() ? questions.status()!.since : Infinity;

  function defer() {
    if (!open) return;
    pointed().questions.later(open.ask);
    open = undefined;
    press = undefined;
  }

  function sync() {
    const t = now();
    const ask = pointed().questions.status();
    // Check identity before the hold threshold, even if a report and a timer
    // arrived in the same frame. Uncertainty alone doesn't mean the agent left.
    if (open && open.ask !== ask) {
      if (open.ask.invocation !== ask?.invocation) goneUntil = t + 2000;
      open = undefined;
    }
    if (press && press.ask !== ask) press = undefined;
    if (t >= idleAt) {
      press = undefined;
      open = undefined;
      order = [...agents].sort((a, b) => rank(a) - rank(b));
      pointer = 0;
    }
    if (open && press?.control === "left" && press.live && t - press.start >= SIDE_MS) defer();
  }

  function step(button: ReaderButton) {
    const questions = pointed().questions;
    const direction = button === "right" ? 1 : -1;
    if (open) {
      const page = open.page + direction;
      open =
        button !== "middle" && questions.forDisplay(open.ask)?.[page]
          ? { ask: open.ask, page, since: now() }
          : undefined;
    } else if (button === "middle") {
      const ask = questions.status();
      if (ask && questions.wantsAttention()) open = { ask, page: 0, since: now() };
    } else if (order[pointer + direction]) pointer += direction;
  }

  function down(id: string, control: Control) {
    // Spend all overlapping presses until each has been released, even after a
    // flick or a hold that already fired. A repeated down cannot restart the hold.
    const overlap = downIds.size > 0;
    downIds.add(id);
    if (overlap) {
      press = undefined;
      return;
    }
    // The idle deadline can fall between paints. Never retarget an input
    // meant for the previous pointer, open card or roster position.
    const previous = pointed();
    const card = open;
    const slot = typeof control === "string" ? null : control.roster;
    const target = slot == null ? undefined : order[slot];
    sync();
    if (previous !== pointed() || card !== open || (slot != null && target !== order[slot])) return;
    const start = now();
    if (start < goneUntil) return;
    idleAt = start + minute;
    const touch = typeof control === "string" ? undefined : new Recogniser();
    if (typeof control !== "string") touch?.feed({ ...control, contacts: 1 }, start);
    press = {
      id,
      control,
      start,
      ask: pointed().questions.status(),
      touch,
      live: !!open && start - open.since >= LIVE_MS,
    };
  }

  function move(id: string, point: Point) {
    sync();
    if (press?.id !== id) return;
    const start = press.control;
    if (typeof start !== "string") {
      // Crossing the boundary cancels a tap even if the contact returns.
      // Keep tracking the recogniser so a deliberate flick still navigates.
      if (
        Math.hypot(start.x - point.x, start.y - point.y) >= TAP_TRAVEL ||
        (start.header &&
          contains(start.header, start.x, start.y) &&
          !contains(start.header, point.x, point.y)) ||
        (open &&
          Object.values(questionPills).some(
            (pill) => contains(pill, start.x, start.y) && !contains(pill, point.x, point.y),
          ))
      )
        press.leftTarget = true;
    }
    const gesture = press.touch?.feed({ ...point, contacts: 1 }, now());
    if (!gesture) return;
    press = undefined;
    if (gesture.kind !== "flick") return;
    if (gesture.dir === "up") step("right");
    if (gesture.dir === "down") step("left");
  }

  function up(id: string, point?: Point) {
    downIds.delete(id);
    if (point) move(id, point);
    else sync();
    if (press?.id !== id) return;
    const { control, start, touch, live, leftTarget } = press;
    press = undefined;
    idleAt = now() + minute;
    if (typeof control === "string") {
      if (now() - start < MARK_MS) step(control);
      return;
    }
    if (leftTarget || !point || touch?.feed({ ...point, contacts: 0 }, now())?.kind !== "tap")
      return;
    if (open) {
      const hit = (r: typeof questionPills.later) =>
        contains(r, control.x, control.y) && contains(r, point.x, point.y);
      if (live && hit(questionPills.later)) defer();
      else if (hit(questionPills.back)) step("middle");
    } else if (
      control.header &&
      contains(control.header, control.x, control.y) &&
      contains(control.header, point.x, point.y)
    ) {
      step("middle");
    } else if (control.roster != null && order[control.roster]) {
      if (control.roster === pointer) step("middle");
      else pointer = control.roster;
    }
  }

  function view(): QuestionCard | ({ kind: "grid" } & QuestionGrid) {
    sync();
    const t = now();
    if (t < goneUntil) return { kind: "gone", project };
    if (open) {
      const agent = pointed();
      const batch = agent.questions.forDisplay(open.ask)!;
      const item = batch[open.page]!;
      const held = press?.live && press.control === "left" ? t - press.start : 0;
      return {
        kind: "reading",
        project,
        task: agent.task,
        position:
          batch.length > 1 ? `${open.page + 1} of ${batch.length}` : age(t - open.ask.since),
        text: item.text,
        options: item.options.map((o) => o.label),
        multiple: item.multiple,
        hold: Math.max(0, (held - MARK_MS) / (SIDE_MS - MARK_MS)),
      };
    }
    return {
      kind: "grid",
      project,
      pointer,
      agents: order.map(({ questions, headline, task }): GridAgent => {
        const ask = questions.status();
        if (!ask) return { state: "working", headline: task, since: "now" };
        return {
          state: questions.wantsAttention() ? "asking" : "deferred",
          headline: ask.liveness === "unknown" ? "Checking wait…" : headline,
          since: age(t - ask.since),
        };
      }),
    };
  }

  // Establish the initial reading order before the first input.
  sync();
  return {
    view,
    down,
    move,
    up,
    // Dragging off a button spends its action, but it is still held until lift.
    leaveButton(id: string) {
      if (press?.id === id) press = undefined;
    },
    cancel(id: string) {
      downIds.delete(id);
      if (press?.id === id) press = undefined;
    },
    interrupt() {
      press = undefined;
      downIds.clear();
    },
  };
}
