import { TALK_TEXT_MAX as BUBBLE_LIMIT } from "@openshrimp/protocol";

/**
 * A connection's server asks the person something mid-call (MCP elicitation, #137). Google's
 * servers do this to confirm a sensitive call (sending mail, inviting someone outside), as a
 * form with one choice, `approval_choice`: `ALLOW_ONCE`, maybe `ALLOW_…_ALWAYS`, `DENY_ONCE`. The
 * SDK client delivers both shapes the same way: the 2026-07-28 stateless one (an
 * `input_required` result, answered by calling again with the answer) and the older request
 * from the server.
 *
 * **A yes/no confirmation becomes an approval on the overlay**, by the same rule as a tool set
 * to ask (approver.ts): only an explicit Yes from a source that may approve an outside action
 * accepts; No, no answer in time, another open question, nobody to ask: declined.
 *
 * - **The question is the server's text, quoted as data in a frame the hub writes**
 *   (`mail asks: “…”`), its title first (the words that may say "always": the person sees them),
 *   cut to the bubble's limit, Markdown, control characters, pictographs and quote marks taken
 *   out. A server can't make its question look like the hub's own.
 * - **A Yes picks the "once" choice** (`ALLOW_ONCE`): never a standing permission at the
 *   server. Whether a tool runs without asking is the hub's setting (`connection allow`), not
 *   the server's memory. **A question whose only yes would be standing** (a "don't ask again"
 *   box, "Always allow this tool?", a yes labelled "Allow forever": `STANDING`) is declined
 *   without asking, and the brain is told why.
 * - **Which questions the Yes to the hub's own question may answer** ("one Yes", proxy.ts):
 *   `Confirmation.auto`, only an empty form or a choice with an explicit once, nothing about it
 *   reading as standing. A lone checkbox is always asked.
 * - **Anything richer** (text to type, several fields, an address to open) is declined, and the
 *   brain is told why, so it can say so instead of taking it for the person's No.
 */

/** What the server asked (an `elicitation/create` request's params). */
export interface ElicitParams {
  mode?: string;
  message?: string;
  requestedSchema?: {
    type?: string;
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  url?: string;
}

export interface ElicitAnswer {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, string | number | boolean | string[]>;
}

/** The yes/no shape of a confirmation: what Yes sends. Null: it is not a yes/no question. */
export interface Confirmation {
  /** The question in the schema (Google's `approval_choice.title`), if any. */
  title: string | null;
  yes: ElicitAnswer;
  /**
   * The Yes to the hub's own question for the same call may answer it (proxy.ts, "one Yes"):
   * only an empty form, or a choice with an explicit once-choice (Google's `ALLOW_ONCE`), and
   * nothing about it reads as a standing permission (`STANDING`). A lone boolean never.
   */
  auto: boolean;
}

const YES_WORDS = [
  "allow_once",
  "allow once",
  "yes",
  "allow",
  "confirm",
  "approve",
  "accept",
  "ok",
];
const NO_WORDS = ["deny_once", "deny", "no", "cancel", "reject", "decline", "don't allow"];

/**
 * Words of a standing permission: a Yes to the hub's question is one action's, never "always".
 * Matched on a field's key, title and description and on a choice's value and label (`_` and
 * `-` read as spaces: `dont_ask_again`).
 */
const STANDING =
  /\b(always|remember\w*|again|from now on|future|permanent\w*|forever|trust\w*|every ?time|don'?t ask|never ask)\b/i;
export const standing = (...texts: (string | null | undefined)[]): boolean =>
  texts.some((t) => typeof t === "string" && STANDING.test(t.replace(/[_-]+/g, " ")));

/** The choices of a field: values from `enum` (labels from `enumNames`), or `oneOf` / `anyOf`. */
function choices(p: Record<string, unknown>): { value: string; label: string | null }[] | null {
  if (Array.isArray(p.enum) && p.enum.every((v) => typeof v === "string")) {
    const names = Array.isArray(p.enumNames) ? (p.enumNames as unknown[]) : [];
    return (p.enum as string[]).map((value, i) => ({
      value,
      label: typeof names[i] === "string" ? (names[i] as string) : null,
    }));
  }
  const list = (p.oneOf ?? p.anyOf) as { const?: unknown; title?: unknown }[] | undefined;
  if (Array.isArray(list) && list.every((e) => e && typeof e.const === "string"))
    return list.map((e) => ({
      value: e.const as string,
      label: typeof e.title === "string" ? e.title : null,
    }));
  return null;
}

/** What the server asks: a yes/no (`confirm`), a standing permission only, or something else. */
export type Asked =
  | { kind: "confirm"; confirm: Confirmation }
  /** Its only yes would be a standing permission ("always allow"): declined, never asked. */
  | { kind: "standing" }
  | { kind: "other" };

/** Whether the request is a yes/no confirmation, what Yes answers, and whether it may be automatic. */
export function analyse(params: ElicitParams): Asked {
  if (params.mode && params.mode !== "form") return { kind: "other" };
  const props = params.requestedSchema?.properties ?? {};
  const keys = Object.keys(props);
  if (keys.length === 0)
    return {
      kind: "confirm",
      confirm: {
        title: null,
        yes: { action: "accept", content: {} },
        auto: !standing(params.message),
      },
    };
  if (keys.length !== 1) return { kind: "other" };
  const key = keys[0]!;
  const p = props[key]!;
  const title = typeof p.title === "string" ? p.title : null;
  // The field itself is about a standing permission ("Always allow this tool?", a "don't ask
  // again" box): its yes would be one, whatever the choice is called.
  const aboutStanding = standing(
    key,
    title,
    typeof p.description === "string" ? p.description : null,
  );
  if (p.type === "boolean") {
    if (aboutStanding) return { kind: "standing" };
    return {
      kind: "confirm",
      confirm: { title, yes: { action: "accept", content: { [key]: true } }, auto: false },
    };
  }
  const list = p.type === "string" || p.type === undefined ? choices(p) : null;
  if (!list) return { kind: "other" };
  const lower = list.map((c) => c.value.toLowerCase());
  const isStanding = (i: number) => standing(list[i]!.value, list[i]!.label);
  // The yes: the "once" choice, else a plain yes word, never one that reads as standing.
  const yesish = YES_WORDS.flatMap((w) => lower.flatMap((v, i) => (v === w ? [i] : [])));
  const yes = yesish.find((i) => !isStanding(i));
  if (yes === undefined || aboutStanding)
    return yesish.length || aboutStanding || list.some((_, i) => isStanding(i))
      ? { kind: "standing" }
      : { kind: "other" };
  // The others are ways to say no, or standing choices (never picked).
  const others = lower.map((_, i) => i).filter((i) => i !== yes);
  if (others.some((i) => !NO_WORDS.includes(lower[i]!) && !isStanding(i))) return { kind: "other" };
  const once = /(^|[_ ])once$/.test(lower[yes]!) || /\bonce\b/i.test(list[yes]!.label ?? "");
  return {
    kind: "confirm",
    confirm: {
      title,
      yes: { action: "accept", content: { [key]: list[yes]!.value } },
      auto: once,
    },
  };
}

/** The yes/no confirmation the request is, or null (anything richer, or a standing permission). */
export function confirmationOf(params: ElicitParams): Confirmation | null {
  const a = analyse(params);
  return a.kind === "confirm" ? a.confirm : null;
}

/** Markdown and control characters out, whitespace collapsed: the server's text as plain data. */
export function plain(text: string): string {
  return (
    text
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      // oxlint-disable-next-line no-control-regex -- taking them out is the point
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ")
      .replace(/[*_`#>|~]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * Text from outside (a tool's title, an argument's value) for a one-line question: control,
 * zero-width and direction characters out (they could reorder or hide what the person reads),
 * whitespace collapsed. Unlike `plain`, nothing else is touched (an address keeps its `_`).
 */
export function oneLine(text: string): string {
  return (
    text
      // oxlint-disable-next-line no-control-regex -- taking them out is the point
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Pictographs (emoji) out: the device's font has none. */
const PICTOGRAPHS = /[\p{Extended_Pictographic}\u{fe0f}\u{1f1e6}-\u{1f1ff}]/gu;

/** The server's words for a quote in the bubble: plain, one line, no pictographs, no quote marks. */
export function quotable(text: string): string {
  return oneLine(
    plain(text)
      .replace(PICTOGRAPHS, " ")
      .replace(/[“”"«»„]/g, "'"),
  );
}

/**
 * The bubble's question when the hub can't tell which call it belongs to: the hub's frame
 * (`mail asks: `) around the server's words, quoted, the confirmation's title first, then its
 * message, cut to the bubble's limit.
 */
export function elicitQuestion(connection: string, params: ElicitParams, c: Confirmation): string {
  const frame = `${connection} asks: `;
  const words = quotable(elicitWords(params, c));
  if (!words) return `${frame}may I go on?`;
  return `${frame}“${cut(words, BUBBLE_LIMIT - frame.length - 2)}”`;
}

/** The server's words of a confirmation, as plain data: its title, then its message. */
export function elicitWords(params: ElicitParams, c: Confirmation): string {
  return [c.title, params.message]
    .map((s) => (s ? plain(s) : ""))
    .filter(Boolean)
    .join(" — ");
}

/** Why a request that is not a yes/no was declined, for the brain. */
export function refusedWhy(connection: string, params: ElicitParams): string {
  if (analyse(params).kind === "standing")
    return `${connection} asked the user for a standing permission (to allow it always or from now on); the hub only gives a yes for one action, so it declined. The user can let a tool run without asking at the hub (openshrimp connection allow).`;
  if (params.mode === "url")
    return `${connection} asked the user to open an address to go on; the hub can't do that yet, so it declined.`;
  const fields = Object.keys(params.requestedSchema?.properties ?? {});
  return `${connection} asked the user for more than a yes or no (${cut(fields.join(", ") || "a form", 80)}); the hub can't ask that yet, so it declined.`;
}
