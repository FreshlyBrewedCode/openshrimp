import { validateWidget, type Scenario, type Status, type WidgetSpec } from "@openshrimp/schema";

/**
 * Hand-made widgets for poking at the OS in the simulator: an agent session in each status,
 * shaped like the agent widgets of the scenarios (R3Ladder's agent column). The hub will send
 * the real ones; these only stand in for it.
 */

const QUESTIONS = ["Run the migration?", "Push to main?", "Delete 3 files?", "Install deps?"];

export function agentWidget(name: string, status: Status, since: number): WidgetSpec {
  const started = new Date(since).toISOString().replace(/\.\d+Z$/, "Z");
  const el = (type: string, props: Record<string, unknown>) => ({ type, props });
  const root = (children: string[]) => ({ type: "Widget", props: { status }, children });
  const elements: Record<string, unknown> = { name: el("Label", { text: name }) };
  let children: string[];
  switch (status) {
    case "working":
      children = ["state", "name", "shrimp", "detail"];
      elements.state = el("Value", { text: "Working" });
      elements.shrimp = el("Shrimp", { state: "working" });
      elements.detail = el("Detail", { text: ["Bash", { $elapsed: started }] });
      break;
    case "notice":
      children = ["state", "result", "name", "detail"];
      elements.state = el("Value", { text: "Done" });
      elements.result = el("Result", { mark: "check" });
      elements.detail = el("Detail", { text: ["12 files", "tests pass"] });
      break;
    case "needs-you": {
      const q = QUESTIONS[name.length % QUESTIONS.length]!;
      children = ["question", "name", "choice"];
      elements.question = el("Value", { text: q, short: "asks" });
      elements.choice = el("Choice", {
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
      });
      break;
    }
    case "calm":
      children = ["state", "name", "shrimp"];
      elements.state = el("Value", { text: "Idle" });
      elements.shrimp = el("Shrimp", { state: "asleep" });
      break;
  }
  elements.widget = root(children);
  const spec = { schemaVersion: 1, root: "widget", elements };
  const r = validateWidget(spec);
  if (!r.widget) throw new Error(`sandbox widget does not validate: ${JSON.stringify(r.issues)}`);
  return r.widget;
}

/** The status a widget declares (its root's `status`). */
export function statusOf(spec: WidgetSpec): Status {
  const root = spec.elements[spec.root];
  return ((root?.props as { status?: Status } | undefined)?.status ?? "calm") as Status;
}

/** An empty scenario for poking by hand: nothing on screen, the clock just runs. */
export const SANDBOX: Scenario = {
  schemaVersion: 1,
  id: "sandbox",
  title: "Sandbox",
  description: "Nothing scripted: add agents, change their status, press the buttons.",
  profile: "square-240",
  start: "2026-12-04T18:00:00Z",
  widgets: {},
  timeline: [],
};
