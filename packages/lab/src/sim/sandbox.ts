import {
  SCHEMA_VERSION,
  validateWidget,
  type Scenario,
  type Status,
  type WidgetSpec,
} from "@openshrimp/schema";

/**
 * Hand-made widgets for poking at the OS in the simulator: an agent session in each status,
 * shaped like the agent widgets of the scenarios (a byline over a headline). The hub sends the
 * real ones; these only stand in for it.
 */

const QUESTIONS = ["Run the migration?", "Push to main?", "Delete 3 files?", "Install deps?"];
const WORK = ["Running tests", "Fixing the login redirect", "Porting the display driver"];
const DONE = ["Login redirect fixed", "Tests pass", "Display driver ported"];

export function agentWidget(name: string, status: Status, since: number): WidgetSpec {
  const started = new Date(since).toISOString().replace(/\.\d+Z$/, "Z");
  const el = (type: string, props: Record<string, unknown>) => ({ type, props });
  const props: Record<string, unknown> = { status, kind: "agent" };
  const elements: Record<string, unknown> = { name: el("Label", { text: name }) };
  const pick = (list: string[]) => list[name.length % list.length]!;
  let children: string[];
  switch (status) {
    case "working":
      children = ["headline", "name", "detail"];
      props.since = { $elapsed: started };
      elements.headline = el("Headline", { text: pick(WORK) });
      elements.detail = el("Detail", { text: "Bash" });
      break;
    case "notice":
      children = ["headline", "name", "detail"];
      props.mark = "check";
      props.since = "now";
      elements.headline = el("Headline", { text: pick(DONE) });
      elements.detail = el("Detail", { text: ["12 files", "tests pass"] });
      break;
    case "needs-you": {
      const q = QUESTIONS[name.length % QUESTIONS.length]!;
      children = ["headline", "name", "choice"];
      props.since = { $elapsed: started };
      elements.headline = el("Headline", { text: q });
      elements.choice = el("Choice", {
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
      });
      break;
    }
    case "calm":
      children = ["headline", "name"];
      elements.headline = el("Headline", { text: "Waiting for a prompt" });
      break;
  }
  elements.widget = { type: "Widget", props, children };
  const spec = { schemaVersion: SCHEMA_VERSION, root: "widget", elements };
  const r = validateWidget(spec);
  if (!r.widget) throw new Error(`sandbox widget does not validate: ${JSON.stringify(r.issues)}`);
  return r.widget;
}

/**
 * A hand-made ask once answered, as the hub settles an agent's ask (#94, `agentWidget` in
 * packages/hub): a notice with the check, the chosen option as the headline, the question as
 * the detail, no buttons. The simulator shows it with `quiet` (calm at once).
 */
export function settledAsk(spec: WidgetSpec, value: string): WidgetSpec {
  const el = spec.elements as Record<string, { type: string; props: Record<string, unknown> }>;
  const root = el[spec.root]!;
  const options = (el.choice?.props.options ?? []) as { label: string; value: string }[];
  const label = options.find((o) => o.value === value)?.label ?? value;
  const question = el.headline?.props.text as string;
  const out = {
    schemaVersion: SCHEMA_VERSION,
    root: "widget",
    elements: {
      widget: {
        type: "Widget",
        props: { ...root.props, status: "notice", mark: "check" },
        children: ["headline", "name", "detail"],
      },
      headline: { type: "Headline", props: { text: label } },
      name: el.name,
      detail: { type: "Detail", props: { text: question } },
    },
  };
  const r = validateWidget(out);
  if (!r.widget) throw new Error(`settled ask does not validate: ${JSON.stringify(r.issues)}`);
  return r.widget;
}

/** The status a widget declares (its root's `status`). */
export function statusOf(spec: WidgetSpec): Status {
  const root = spec.elements[spec.root];
  return ((root?.props as { status?: Status } | undefined)?.status ?? "calm") as Status;
}

/** An empty scenario for poking by hand: nothing on screen, the clock just runs. */
export const SANDBOX: Scenario = {
  schemaVersion: SCHEMA_VERSION,
  id: "sandbox",
  title: "Sandbox",
  description: "Nothing scripted: add agents, change their status, press the buttons.",
  profile: "square-240",
  start: "2026-12-04T18:00:00Z",
  widgets: {},
  timeline: [],
};
