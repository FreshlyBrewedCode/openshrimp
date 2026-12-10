import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";

/**
 * Which tools the brain may call without asking the user (#108, #115). One table, so per-tool
 * approvals can become a setting later (epic #104).
 *
 * **The hub's tools** (plain names, `list`):
 * - `runs`: called without asking. Reading the screen and the apps, the bubble (`reply`, `say`),
 *   the brain's own widgets, and the apps the user already keeps (`app_call` and each running
 *   app's own actions, e.g. `reminders_add`): the user runs those without approvals today.
 * - `asks`: the `approval` talk state (No / Yes on the device) first. Creating, testing,
 *   keeping, editing, pausing or removing an app, and every tool this table does not know.
 *
 * **The harness's own tools** (its names, `WebSearch`; on when `brain.json` says so, ADR 0012).
 * The hub does not second-guess the harness: Claude Code runs in mode `default` and decides
 * itself what it asks for; only what it asks for reaches this table.
 * - `runs`: looking things up (web search).
 * - `outbound`: fetching a page runs, until the session has read content from a connection (a
 *   mail can say anything, #129): from then on it asks, so what the brain read cannot be sent
 *   out in a URL without the user seeing it (ADR 0012: a brain that reads untrusted content must
 *   not hold an outbound tool that runs without approval). Not on the harness's allowed list, so
 *   each fetch reaches this table.
 * - `inside`: reading, searching and writing files run inside the brain's own folder, and ask
 *   outside it (#115: "reading files in its own folder" runs). Reading the user's files without
 *   asking, next to a web fetch that runs without asking, would let any page the brain reads
 *   talk it into sending them out.
 * - everything else asks (a shell command, any tool not in the table).
 *
 * An approval nobody answers is a No (the brain's `APPROVAL_TIMEOUT_MS`).
 *
 * **The connections' tools** (#129, connections/proxy.ts) run at this level: the hub enforces
 * each upstream tool's own setting inside `connection_call` and `connection_set`, and asks the
 * person itself (a Yes there counts only from a source that may approve an outside action).
 */
export type ToolPolicy = "runs" | "asks";

export const TOOL_POLICY: Readonly<Record<string, ToolPolicy>> = {
  reply: "runs",
  say: "runs",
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
  // The hub asks inside these itself, per connection and tool (connections/proxy.ts).
  connection_tools: "runs",
  connection_call: "runs",
  connection_set: "runs",
};

/** The harness's own tools (Claude Code's names) the table knows; the rest asks. */
export const HARNESS_POLICY: Readonly<Record<string, ToolPolicy | "inside" | "outbound">> = {
  WebSearch: "runs",
  WebFetch: "outbound",
  Read: "inside",
  Glob: "inside",
  Grep: "inside",
  LS: "inside",
  NotebookRead: "inside",
  Write: "inside",
  Edit: "inside",
  MultiEdit: "inside",
  NotebookEdit: "inside",
};

/** The hub's tools that run without asking, by the table alone (the brain's allowed tools). */
export const RUNS_WITHOUT_ASKING = Object.entries(TOOL_POLICY)
  .filter(([, p]) => p === "runs")
  .map(([tool]) => tool);

const SEARCHES = new Set(["Glob", "Grep", "LS"]);

/** The harness's tools that always run (Claude Code's allowed tools, when the session has them). */
export const HARNESS_RUNS = Object.entries(HARNESS_POLICY)
  .filter(([, p]) => p === "runs")
  .map(([tool]) => tool);

export interface PolicyContext {
  /** Whether a name is a running app's action tool right now. */
  isAppAction?: (tool: string) => boolean;
  /** The brain's own folder (its working directory): file writes inside it run. */
  folder?: string;
  /** The session has read content from a connection: outbound tools ask. */
  untrusted?: boolean;
}

/**
 * The policy for one call: the hub's table, then a running app's own action runs; for the
 * harness's tools its table (a file write runs inside the brain's folder); anything else asks.
 */
export function policyFor(tool: string, input: unknown = {}, ctx: PolicyContext = {}): ToolPolicy {
  const hub = TOOL_POLICY[tool];
  if (hub) return hub;
  if (ctx.isAppAction?.(tool)) return "runs";
  const harness = HARNESS_POLICY[tool];
  if (harness === "outbound") return ctx.untrusted ? "asks" : "runs";
  if (harness === "inside") {
    // A search with no path searches the working directory: the brain's folder.
    const path = filePath(input) ?? (SEARCHES.has(tool) ? ctx.folder : undefined);
    return path && ctx.folder && isInside(path, ctx.folder) ? "runs" : "asks";
  }
  return harness ?? "asks";
}

/** Whether `path` (absolute, or relative to the folder) lies inside `folder`. */
export function isInside(path: string, folder: string): boolean {
  const rel = relative(resolve(folder), resolve(folder, path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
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
    case "Bash": {
      const cmd = str(a.command, 90);
      return cmd ? `May I run "${cmd}"?` : "May I run a command?";
    }
    case "Write":
    case "NotebookEdit": {
      const path = filePath(a);
      return path ? `May I write ${shortPath(path)}?` : "May I write a file?";
    }
    case "Edit":
    case "MultiEdit": {
      const path = filePath(a);
      return path ? `May I change ${shortPath(path)}?` : "May I change a file?";
    }
    case "Read":
    case "NotebookRead":
    case "Glob":
    case "Grep":
    case "LS": {
      const path = filePath(a);
      return path ? `May I read ${shortPath(path)}?` : "May I read your files?";
    }
    case "WebFetch": {
      const url = str(a.url, 90);
      return url ? `May I open ${url}?` : "May I open a web page?";
    }
    default:
      return `May I use "${tool}"?`;
  }
}

const str = (v: unknown, n = 40): string | undefined =>
  typeof v === "string" && v.trim()
    ? v.trim().length > n
      ? `${v.trim().slice(0, n - 1)}…`
      : v.trim()
    : undefined;

/** The file a harness tool call names (`file_path`, `notebook_path`, `path`). */
function filePath(input: unknown): string | undefined {
  const a = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  for (const k of ["file_path", "notebook_path", "path"])
    if (typeof a[k] === "string" && a[k]) return a[k];
  return undefined;
}

/** A path for the bubble: the home folder as `~`, long ones cut from the left. */
export function shortPath(path: string, n = 60): string {
  const home = homedir();
  const p = home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  return p.length > n ? `…${p.slice(p.length - n + 1)}` : p;
}
