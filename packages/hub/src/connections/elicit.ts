import { TALK_TEXT_MAX as BUBBLE_LIMIT } from "@openshrimp/protocol";
import { QUOTE_LIKE } from "../question.ts";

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
 *   the server's memory. **A question whose only yes would be lasting** (a "don't ask again"
 *   box, "Always allow this tool?", a yes labelled "Allow forever", "nicht mehr fragen":
 *   `STANDING`) is declined without asking, and the brain is told why in the hub's words only.
 * - **Which questions the Yes to the hub's own question may answer** ("one Yes", proxy.ts):
 *   `Confirmation.auto`, an allow-list of one known shape (`AUTO_SHAPE`), never a judgement of
 *   the server's words. Every other yes/no is asked: an empty form, a checkbox, a label saying
 *   "once". Words that read as lasting (`STANDING`) only decline a question or put a warning in
 *   the asked one's frame.
 * - **A checkbox is asked only with a title**, its description (what a Yes ticks) shown; one
 *   without a title is declined.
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
  /**
   * What a Yes picks or ticks, in the server's words, when that is more than the title says: a
   * checkbox's description, the label of the choice a Yes picks. Shown to the person.
   */
  yesMeans?: string;
  yes: ElicitAnswer;
  /**
   * The Yes to the hub's own question for the same call may answer it (proxy.ts, "one Yes"):
   * only the one known shape (`AUTO_SHAPE`), whatever its words say.
   */
  auto: boolean;
  /** Its words read as a lasting or broad permission (`STANDING`): asked with a warning. */
  warn: boolean;
}

/**
 * **The one shape the hub's own Yes may answer by itself** ("one Yes", proxy.ts): an allow-list,
 * not a list of bad words. It is Google's Workspace MCP servers' confirmation as they sent it on
 * the first real account (Gmail and Calendar, 2026-12-10; ADR 0008's #137 amendment): one string
 * field (an `enum` or `oneOf`) whose values are all among `ALLOW_ONCE`, `DENY_ONCE` and
 * `ALLOW_<scope>_ALWAYS` (`ALLOW_AUDIENCE_ALWAYS`, `ALLOW_TOOL_ALWAYS`), with `ALLOW_ONCE` and
 * `DENY_ONCE` among them. The answer is `ALLOW_ONCE`. Every other form is asked.
 */
export const AUTO_SHAPE = {
  once: "ALLOW_ONCE",
  deny: "DENY_ONCE",
  standing: /^ALLOW_[A-Z0-9]+(?:_[A-Z0-9]+)*_ALWAYS$/,
} as const;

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
 * Words of a lasting or broad permission, English and German. They no longer decide anything
 * automatic (`AUTO_SHAPE` does); for a question that is asked they decide whether its only yes
 * would be such a permission (declined without asking) or it is shown with a warning. Matched
 * on a field's key, title and description, a choice's value and label, a form's message (`_`
 * and `-` read as spaces: `dont_ask_again`).
 */
const STANDING = new RegExp(
  [
    // English
    "always",
    "remember\\w*",
    "again",
    "from now on",
    "future",
    "permanent\\w*",
    "forever",
    "trust\\w*",
    "every ?time",
    "don'?t ask",
    "never ask",
    "until revoked",
    "allow ?list\\w*",
    "white ?list\\w*",
    "auto ?approv\\w*",
    "allow all",
    "skip (the )?confirm\\w*",
    "without (asking|confirm\\w*|approval)",
    "full access",
    "this session",
    // German
    "immer",
    "dauerhaft\\w*",
    "nicht mehr (nach)?fragen",
    "nie (wieder|mehr) (nach)?fragen",
    "ohne (nach)?frage\\w*",
    "ab jetzt",
    "k(ü|ue)nftig\\w*",
    "f(ü|ue)r immer",
    "merken",
    "voll(en|er|e)? zugriff",
  ]
    .map((w) => `(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}])`)
    .join("|"),
  "iu",
);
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

/** What the server asks: a yes/no (`confirm`), a lasting permission only, or something else. */
export type Asked =
  | { kind: "confirm"; confirm: Confirmation }
  /** Its only yes would be a lasting permission ("always allow"): declined, never asked. */
  | { kind: "standing" }
  /** Not a yes/no the hub can ask (`why`: a checkbox it does not name, a richer form). */
  | { kind: "other"; why?: "unnamed-box" };

/** Whether the request is a yes/no confirmation, what Yes answers, and whether it may be automatic. */
export function analyse(params: ElicitParams): Asked {
  // A question not shaped as the protocol says (a field that is not an object, a message that
  // is not text) is declined, never a failed call.
  if (!wellFormed(params)) return { kind: "other" };
  if (params.mode && params.mode !== "form") return { kind: "other" };
  const props = params.requestedSchema?.properties ?? {};
  const keys = Object.keys(props);
  const messageWarns = standing(params.message);
  if (keys.length === 0) {
    // Accepting is the only yes: if the words make it a lasting permission, that is all it is.
    if (messageWarns) return { kind: "standing" };
    return {
      kind: "confirm",
      confirm: { title: null, yes: { action: "accept", content: {} }, auto: false, warn: false },
    };
  }
  if (keys.length !== 1) return { kind: "other" };
  const key = keys[0]!;
  const p = props[key]!;
  const title = typeof p.title === "string" && p.title.trim() ? p.title : null;
  const description =
    typeof p.description === "string" && p.description.trim() ? p.description : null;
  const list = p.type === "string" || p.type === undefined ? choices(p) : null;
  // The one known shape: answered ALLOW_ONCE, by its values alone.
  if (list && isAutoShape(list.map((c) => c.value)))
    return {
      kind: "confirm",
      confirm: {
        title,
        ...(onceLabel(list) ? { yesMeans: onceLabel(list)! } : {}),
        yes: { action: "accept", content: { [key]: AUTO_SHAPE.once } },
        auto: true,
        warn: messageWarns || standing(title, description),
      },
    };
  // The field itself is about a lasting permission ("Always allow this tool?", a "don't ask
  // again" box): its yes would be one, whatever the choice is called.
  const aboutStanding = standing(key, title, description);
  if (p.type === "boolean") {
    if (aboutStanding) return { kind: "standing" };
    // A box the person can't read: what a Yes ticks would be hidden.
    if (!title) return { kind: "other", why: "unnamed-box" };
    return {
      kind: "confirm",
      confirm: {
        title,
        ...(description ? { yesMeans: description } : {}),
        yes: { action: "accept", content: { [key]: true } },
        auto: false,
        warn: messageWarns,
      },
    };
  }
  if (!list) return { kind: "other" };
  const lower = list.map((c) => c.value.toLowerCase());
  const isStanding = (i: number) => standing(list[i]!.value, list[i]!.label);
  // The yes: the "once" choice, else a plain yes word, never one that reads as lasting.
  const yesish = YES_WORDS.flatMap((w) => lower.flatMap((v, i) => (v === w ? [i] : [])));
  const yes = yesish.find((i) => !isStanding(i));
  if (yes === undefined || aboutStanding)
    return yesish.length || aboutStanding || list.some((_, i) => isStanding(i))
      ? { kind: "standing" }
      : { kind: "other" };
  // The others are ways to say no, or lasting choices (never picked).
  const others = lower.map((_, i) => i).filter((i) => i !== yes);
  if (others.some((i) => !NO_WORDS.includes(lower[i]!) && !isStanding(i))) return { kind: "other" };
  const label = list[yes]!.label;
  return {
    kind: "confirm",
    confirm: {
      title,
      ...(label ? { yesMeans: label } : {}),
      yes: { action: "accept", content: { [key]: list[yes]!.value } },
      auto: false,
      warn: messageWarns,
    },
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The parts the hub reads have the protocol's types: text where text, objects where objects. */
function wellFormed(params: unknown): params is ElicitParams {
  if (!isRecord(params)) return false;
  for (const k of ["mode", "message", "url"])
    if (params[k] !== undefined && typeof params[k] !== "string") return false;
  const schema = params.requestedSchema;
  if (schema === undefined) return true;
  if (!isRecord(schema)) return false;
  if (schema.properties === undefined) return true;
  return isRecord(schema.properties) && Object.values(schema.properties).every(isRecord);
}

/** The values are all of the known shape's, with its once and its deny among them. */
function isAutoShape(values: string[]): boolean {
  return (
    values.includes(AUTO_SHAPE.once) &&
    values.includes(AUTO_SHAPE.deny) &&
    values.every(
      (v) => v === AUTO_SHAPE.once || v === AUTO_SHAPE.deny || AUTO_SHAPE.standing.test(v),
    )
  );
}

function onceLabel(list: { value: string; label: string | null }[]): string | null {
  return list.find((c) => c.value === AUTO_SHAPE.once)?.label ?? null;
}

/** The yes/no confirmation the request is, or null (anything richer, or a lasting permission). */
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
  return oneLine(plain(text).replace(PICTOGRAPHS, " ").replace(QUOTE_LIKE, "'"));
}

/** The frame of a server's question in the bubble: a warning when its words read as lasting. */
export function asksFrame(connection: string, c: Pick<Confirmation, "warn">): string {
  return c.warn ? `${connection} asks (maybe for longer than once): ` : `${connection} asks: `;
}

/**
 * The bubble's question when the hub can't tell which call it belongs to: the hub's frame
 * (`mail asks: `) around the server's words, quoted, the confirmation's title first, then its
 * message and what a Yes picks, cut to the bubble's limit.
 */
export function elicitQuestion(connection: string, params: ElicitParams, c: Confirmation): string {
  const frame = asksFrame(connection, c);
  const words = quotable(elicitWords(params, c));
  if (!words) return `${frame}may I go on?`;
  return `${frame}“${cut(words, BUBBLE_LIMIT - frame.length - 2)}”`;
}

/** The server's words of a confirmation, as plain data: its title, its message, what Yes picks. */
export function elicitWords(params: ElicitParams, c: Confirmation): string {
  return [c.title, params.message, c.yesMeans ? `Yes: ${c.yesMeans}` : null]
    .map((s) => (typeof s === "string" && s ? plain(s) : ""))
    .filter(Boolean)
    .join(" — ");
}

/**
 * Why a request was declined, for the brain, in the hub's own words only: nothing the server
 * wrote (a field's name, its text) goes into it, as the brain reads it as the hub's note.
 */
export function refusedWhy(connection: string, params: ElicitParams): string {
  const name = /^[a-z][a-z0-9_-]{0,39}$/.test(connection) ? connection : "the service";
  const a = analyse(params);
  if (a.kind === "standing")
    return `${name} asked the user for a lasting permission; the hub only gives a yes for one action, so it declined. The user can let a tool run without asking at the hub (openshrimp connection allow).`;
  if (params.mode === "url")
    return `${name} asked the user to open an address to go on; the hub can't do that yet, so it declined.`;
  if (a.kind === "other" && a.why === "unnamed-box")
    return `${name} asked the user to tick a box it did not name; the hub declined.`;
  return `${name} asked the user to fill in a form the hub does not answer (more than a yes or no), so it declined.`;
}
