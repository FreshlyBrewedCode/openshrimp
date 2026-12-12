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
 * - **The question is the server's text, shown as data in a frame the hub writes**
 *   ("mail asks: …"), cut to the bubble's limit, Markdown and control characters taken out. A
 *   server can't make its question look like the hub's own.
 * - **A Yes picks the "once" choice** (`ALLOW_ONCE`): never a standing permission at the
 *   server. Whether a tool runs without asking is the hub's setting (`connection allow`), not
 *   the server's memory.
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

/** One choice's value: from `enum`, or `oneOf` / `anyOf` entries with `const`. */
function choices(p: Record<string, unknown>): string[] | null {
  if (Array.isArray(p.enum) && p.enum.every((v) => typeof v === "string"))
    return p.enum as string[];
  const list = (p.oneOf ?? p.anyOf) as { const?: unknown }[] | undefined;
  if (Array.isArray(list) && list.every((e) => e && typeof e.const === "string"))
    return list.map((e) => e.const as string);
  return null;
}

/** Whether the request is a yes/no confirmation, and what Yes answers. */
export function confirmationOf(params: ElicitParams): Confirmation | null {
  if (params.mode && params.mode !== "form") return null;
  const props = params.requestedSchema?.properties ?? {};
  const keys = Object.keys(props);
  if (keys.length === 0) return { title: null, yes: { action: "accept", content: {} } };
  if (keys.length !== 1) return null;
  const key = keys[0]!;
  const p = props[key]!;
  const title = typeof p.title === "string" ? p.title : null;
  if (p.type === "boolean") return { title, yes: { action: "accept", content: { [key]: true } } };
  const values = p.type === "string" || p.type === undefined ? choices(p) : null;
  if (!values) return null;
  const lower = values.map((v) => v.toLowerCase());
  // A yes/no question has a way to say no among its choices (or it can be declined as a whole);
  // the yes is the "once" choice, else a plain yes word. A standing "always" is never picked.
  const yes = YES_WORDS.map((w) => lower.indexOf(w)).find((i) => i >= 0);
  if (yes === undefined) return null;
  const others = lower.filter((_, i) => i !== yes);
  if (others.some((v) => !NO_WORDS.includes(v) && !/always/.test(v))) return null;
  return { title, yes: { action: "accept", content: { [key]: values[yes]! } } };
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

/**
 * The bubble's question: the hub's frame (`mail asks: `) around the server's words, the
 * confirmation's title first, then its message, cut to the bubble's limit.
 */
export function elicitQuestion(connection: string, params: ElicitParams, c: Confirmation): string {
  const frame = `${connection} asks: `;
  return cut(`${frame}${elicitWords(params, c) || "may I go on?"}`, BUBBLE_LIMIT);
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
  if (params.mode === "url")
    return `${connection} asked the user to open an address to go on; the hub can't do that yet, so it declined.`;
  const fields = Object.keys(params.requestedSchema?.properties ?? {});
  return `${connection} asked the user for more than a yes or no (${cut(fields.join(", ") || "a form", 80)}); the hub can't ask that yet, so it declined.`;
}
