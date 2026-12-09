/**
 * Which of the hub's tools the brain may call without asking the user (#108). One table, so
 * per-tool approvals can become a setting later (epic #104).
 *
 * - `runs`: called without asking. Reading the screen and the apps, the bubble (`reply`), the
 *   brain's own widgets, and the apps the user already keeps (`app_call` and each running app's
 *   own actions, e.g. `reminders_add`): the user runs those without approvals today.
 * - `asks`: the `approval` talk state (No / Yes on the device) first. Creating, testing,
 *   keeping, editing, pausing or removing an app, and every tool this table does not know.
 *
 * An approval nobody answers is a No (the brain's `APPROVAL_TIMEOUT_MS`).
 */
export type ToolPolicy = "runs" | "asks";

export const TOOL_POLICY: Readonly<Record<string, ToolPolicy>> = {
  reply: "runs",
  list: "runs",
  guide: "runs",
  app_list: "runs",
  show: "runs",
  update: "runs",
  dismiss: "runs",
  ask: "runs",
  app_call: "runs",
  app_define: "asks",
  app_test: "asks",
  app_keep: "asks",
  app_edit: "asks",
  app_pause: "asks",
  app_remove: "asks",
};

/** The tools that run without asking, by the table alone (the brain's allowed tools). */
export const RUNS_WITHOUT_ASKING = Object.entries(TOOL_POLICY)
  .filter(([, p]) => p === "runs")
  .map(([tool]) => tool);

/**
 * The policy for one call: the table, then a running app's own action runs, anything else asks.
 * `isAppAction` says whether a name is a running app's action tool right now.
 */
export function policyFor(tool: string, isAppAction: (tool: string) => boolean): ToolPolicy {
  return TOOL_POLICY[tool] ?? (isAppAction(tool) ? "runs" : "asks");
}

/** The question the approval bubble asks for a tool call (short: it is a bubble). */
export function approvalQuestion(tool: string, input: unknown): string {
  const a = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const manifest = (a.manifest && typeof a.manifest === "object" ? a.manifest : {}) as Record<
    string,
    unknown
  >;
  const name = str(manifest.title) ?? str(manifest.id) ?? str(a.id) ?? str(a.app);
  const app = name ? `the app "${name}"` : "an app";
  switch (tool) {
    case "app_define":
      return `May I draft ${name ? app : "a new app"}?`;
    case "app_test":
      return `May I try out ${app}?`;
    case "app_keep":
      return `May I keep ${app} running?`;
    case "app_edit":
      return `May I change ${app}?`;
    case "app_pause":
      return a.resume === true ? `May I resume ${app}?` : `May I pause ${app}?`;
    case "app_remove":
      return `May I remove ${app} and its data?`;
    default:
      return `May I use "${tool}"?`;
  }
}

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, 40) : undefined;
