import { basename } from "node:path";
import { TALK_TEXT_MAX } from "@openshrimp/protocol";
import { localTimeZone, wallTime } from "./wallclock.ts";

/**
 * The approval questions the hub writes itself (never the model: a security rule, kept): the
 * brain's harness tools, the hub's own app tools, a connection's tool, loosening a setting, a
 * server's own confirmation, an app's ask. One family, one frame:
 *
 * - **headline**: a short question in plain words (`HEADLINE_MAX`), for the bubble's first words
 *   and the phone's headline: "Send mail to robin@example.com?", "Add to calendar: Dentist, Fri
 *   15:00?", "Run git?", "Build the app Water count?". The hub's verb comes from a table
 *   (`VERBS`) over the tool's `title` annotation or its name's words; one telling argument may
 *   fill a slot (a recipient, a title or subject, a time, a path's last part, a host), chosen
 *   **by the argument's key name, never by its content**.
 * - **detail**: the arguments as labelled lines, each one line (control, zero-width and
 *   direction characters out) and cut: untrusted data for the phone's detail area and the CLI.
 * - **text**: what the device's bubble shows (`talk.text`, ≤ `TALK_TEXT_MAX`): the headline,
 *   then the lines the Yes rests on (a command's start and end, a subject), each labelled and
 *   quoted. Longer than a bubble, the overlay shrinks it, then pages it.
 *
 * **The frame can't be forged.** Server titles and every argument value are data: a slot takes a
 * value only when it is short and plain (letters, digits, a little punctuation; never `?`, `!`,
 * quotes or line breaks), else the headline goes without it and the detail carries it. A title
 * that looks like a question or an instruction ("Approve this now? Yes") is not used: the tool is
 * shown by its name. Every question names where it comes from when that is not the assistant
 * itself ("Gmail: send a message to …?", "App Mail count: …"); the hub's verb and the question
 * mark are always its own.
 *
 * **One language:** hub-written questions are English for now, also in an exchange in another
 * language (docs/agents/hub.md, "Approval questions").
 */

export interface DetailLine {
  label: string;
  value: string;
}

export interface Question {
  /** Where it comes from: "Your assistant", "Mail", "App Mail count". */
  source: string;
  /** The question in plain words (≤ `HEADLINE_MAX`). */
  headline: string;
  /** The arguments as labelled lines (≤ `DETAIL_LINES`). */
  detail: DetailLine[];
  /** The bubble's text (≤ `TALK_TEXT_MAX`): the headline, then what the Yes rests on. */
  text: string;
  /**
   * Who asks, for the device's header (design round 8, S2: "Gmail · send mail"): the server or
   * connection (`Gmail`, `Assistant` for the harness's own tools, `Hub` for the hub's), and the
   * tool in plain words. The device cuts each to fit.
   */
  server?: string;
  tool?: string;
}

/** The server named in an approval's header (`talk.server`). */
export const SERVER_MAX = 32;
/** The tool named in an approval's header (`talk.tool`). */
export const TOOL_MAX = 40;
/** The harness's own tools in the header ("Assistant · bash"). */
export const ASSISTANT_SERVER = "Assistant";
/** The hub's own tools and questions in the header ("Hub · install app"). */
export const HUB_SERVER = "Hub";

/**
 * The tool in the header, in plain words: its NAME, the one the call runs ("send_message" →
 * "send message"), never a title or any other text the server or a model chose (the review of
 * round 8: a server could title `send_message` "Read inbox"). A long one keeps both ends.
 */
export function toolWords(t: ToolFacts): string {
  const w = words(t.name).join(" ");
  return ends(w || "a tool", TOOL_MAX);
}

/** A headline fits one bubble at full size (about 60 characters, #118). */
export const HEADLINE_MAX = 60;
/** A value inside the headline (a recipient, a title) is at most this long, else left out. */
export const SLOT_MAX = 32;
/** A detail line's label and value. */
export const LABEL_MAX = 24;
export const VALUE_MAX = 200;
/** A shell command's detail line (its start and its end when longer). */
export const COMMAND_MAX = 600;
/** Lines in the detail; more are counted in a last line. */
export const DETAIL_LINES = 8;

/** The assistant's own approvals: the shrimp speaks for it, so its bubble needs no frame. */
export const ASSISTANT = "Your assistant";

export interface QuestionOptions {
  /** The zone times are shown in (default: the hub's). */
  timeZone?: string;
  /** Now, for "Fri 15:00" (within a week) vs "12 Dec 15:00". */
  now?: number;
  /** A shorter headline (an app's ask card: 40). */
  headlineMax?: number;
  /**
   * The tool is the hub's own (its MCP prefix, an app's action): a tool the questions do not know
   * is then "Hub · …", else the assistant's ("Assistant · …").
   */
  own?: boolean;
  /**
   * What the hub already knows about the thing the call names by id (an event's title and
   * start, a mail's subject), from a result the brain saw earlier (connections/recent.ts). Data
   * from outside like any argument: used in the headline only when it fits a slot.
   */
  known?: KnownItem;
}

/** A thing a connection's result named: its title and when it is. */
export interface KnownItem {
  title?: string;
  when?: unknown;
  /** A repeating event's series (its base id): deleting it deletes every repeat. */
  repeats?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Text from outside, as data

/**
 * One line of plain text: control, zero-width, direction, line and paragraph separators out
 * (they could hide or reorder what the person reads), whitespace collapsed.
 */
/** Control, zero-width, direction, line and paragraph separators (by code point). */
const INVISIBLE = new RegExp(
  `[${(
    [
      [0x00, 0x1f],
      [0x7f, 0x9f],
      [0xad, 0xad],
      [0x61c, 0x61c],
      [0x180e, 0x180e],
      [0x200b, 0x200f],
      [0x2028, 0x202e],
      [0x2060, 0x2069],
      [0xfeff, 0xfeff],
    ] as const
  )
    .map(([a, b]) => `${String.fromCodePoint(a)}-${String.fromCodePoint(b)}`)
    .join("")}]+`,
  "g",
);

export function flat(text: string): string {
  return text.replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The start and the end of a long text (a command can't hide its tail behind the cut). */
export function ends(s: string, n: number): string {
  if (s.length <= n) return s;
  const head = Math.floor((n - 1) * 0.45);
  return `${s.slice(0, head)}…${s.slice(s.length - (n - 1 - head))}`;
}

/** A value plain and short enough to stand inside the hub's headline, or undefined. */
export function slot(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  const s = flat(v);
  if (!s || s.length > SLOT_MAX) return undefined;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .,'&@+_/()#:-]*$/u.test(s)) return undefined;
  // Words that would read as an answer or an order inside the hub's question stay in the detail.
  return /\b(yes|approve[ds]?|allow(ed)?|confirm(ed)?|press|tap|click|ignore)\b/i.test(s)
    ? undefined
    : s;
}

/**
 * Every character that reads as a quote mark (straight, curly, low, angle, double prime, full
 * width): inside a quote of the hub's they become `'`, so quoted text can't close the quote and
 * go on in the hub's voice.
 */
export const QUOTE_LIKE = /["“”„‟″‶＂‘’‚‛«»‹›]/g;

/** A value for the bubble's text after a label: quoted, its own quotes made plain. */
const quoted = (v: string, n: number) => `“${cut(flat(v).replace(QUOTE_LIKE, "'"), n)}”`;

/** Any argument value as one line of text. */
function render(v: unknown, n: number): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return cut(flat(v), n);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v))
    return cut(
      v
        .map((x) => (typeof x === "object" && x !== null ? (personOf(x) ?? json(x)) : render(x, n)))
        .filter(Boolean)
        .join(", "),
      n,
    );
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.dateTime === "string") return cut(flat(o.dateTime), n);
    if (typeof o.date === "string") return cut(flat(o.date), n);
    return cut(json(v), n);
  }
  return "";
}

function json(v: unknown): string {
  try {
    return flat(JSON.stringify(v) ?? "");
  } catch {
    return "";
  }
}

/** The arguments as labelled lines: the telling ones first, then the rest in their order. */
function detailOf(
  args: Record<string, unknown>,
  first: string[] = [],
  long?: string,
): DetailLine[] {
  const keys = Object.keys(args);
  const order = [
    ...first.filter((k) => keys.includes(k)),
    ...keys.filter((k) => !first.includes(k)),
  ];
  const lines: DetailLine[] = [];
  for (const k of order) {
    const value =
      k === long ? ends(flat(String(args[k] ?? "")), COMMAND_MAX) : render(args[k], VALUE_MAX);
    const label = labelOf(k);
    if (value && label) lines.push({ label, value });
  }
  if (lines.length <= DETAIL_LINES) return lines;
  const more = lines.length - (DETAIL_LINES - 1);
  return [...lines.slice(0, DETAIL_LINES - 1), { label: "…", value: `${more} more` }];
}

/** An argument's key as a label: `file_path` → "file path", `labelIds` → "label ids". */
function labelOf(key: string): string {
  return cut(words(key).join(" ") || flat(key), LABEL_MAX);
}

// ---------------------------------------------------------------------------------------------
// Arguments chosen by key name

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Recipients and guests, in the order they are preferred. */
const WHO = [
  "to",
  "recipient",
  "recipients",
  "attendees",
  "attendee",
  "invitees",
  "guests",
  "participants",
  "email",
  "emails",
  "address",
  "user",
  "username",
  "contact",
  "phone",
  "channel",
];
/** What it is called. */
const WHAT = [
  "title",
  "summary",
  "subject",
  "name",
  "displayname",
  "label",
  "topic",
  "heading",
  "filename",
];
/** When it starts. */
const WHEN = [
  "start",
  "starttime",
  "startdatetime",
  "startat",
  "when",
  "datetime",
  "date",
  "time",
  "at",
  "due",
  "duedate",
  "begin",
];
const PATH = ["filepath", "path", "notebookpath", "file", "directory", "dir", "folder"];
const URL_KEYS = ["url", "link", "href", "uri"];
const QUERY = ["query", "q", "search", "pattern"];
/** What it says (a mail's body, a note's text): in the bubble after the rest, cut. */
const CONTENT = [
  "body",
  "text",
  "message",
  "content",
  "note",
  "comment",
  "forwardtext",
  "description",
];

/** The first argument whose key is one of `keys` (in their order), with its key. */
function pick(
  args: Record<string, unknown>,
  keys: string[],
): { key: string; value: unknown } | undefined {
  const byNorm = new Map<string, string>();
  for (const k of Object.keys(args)) if (!byNorm.has(norm(k))) byNorm.set(norm(k), k);
  for (const want of keys) {
    const k = byNorm.get(want);
    if (k === undefined) continue;
    const value = args[k];
    if (value === null || value === undefined || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    return { key: k, value };
  }
  return undefined;
}

/** A person from an object (`{email, name}`, `{displayName}`). */
function personOf(o: unknown): string | undefined {
  if (!o || typeof o !== "object") return undefined;
  const r = o as Record<string, unknown>;
  for (const k of ["email", "address", "name", "displayName", "id"])
    if (typeof r[k] === "string" && r[k]) return flat(r[k] as string);
  return undefined;
}

/** A recipient for the headline: "Robin" from `Robin <robin@…>`, else the address; "and 2 more". */
function whoSlot(v: unknown): string | undefined {
  const list = Array.isArray(v) ? v : [v];
  const first = list[0];
  let s = typeof first === "string" ? flat(first) : personOf(first);
  if (!s) return undefined;
  // A comma-separated string is several recipients.
  let more = list.length - 1;
  if (typeof first === "string" && list.length === 1 && s.includes(",")) {
    const parts = s
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    s = parts[0] ?? s;
    more = parts.length - 1;
  }
  const named = /^(.+?)\s*<[^<>\s]+@[^<>\s]+>$/.exec(s);
  const one = slot(named ? named[1]!.replace(/^["']|["']$/g, "") : s);
  if (!one) return undefined;
  return more > 0 ? `${one} and ${more} more` : one;
}

const textSlot = (v: unknown) => (typeof v === "string" ? slot(v) : undefined);

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A time for the headline: "Fri 15:00" within a week, else "12 Dec 15:00"; a date alone, "Fri 12 Dec". */
export function whenSlot(v: unknown, o: QuestionOptions = {}): string | undefined {
  let s: unknown = v;
  if (s && typeof s === "object" && !Array.isArray(s)) {
    const r = s as Record<string, unknown>;
    s = r.dateTime ?? r.date;
  }
  if (typeof s !== "string") return undefined;
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      s.trim(),
    );
  if (!iso) return undefined;
  const zone = o.timeZone ?? localTimeZone();
  let y = Number(iso[1]);
  let mo = Number(iso[2]);
  let d = Number(iso[3]);
  let time: string | undefined;
  if (iso[4] !== undefined) {
    let h = Number(iso[4]);
    let mi = Number(iso[5]);
    if (iso[6]) {
      // An instant: shown in the hub's zone (where the person is).
      const ms = Date.parse(s.trim().replace(" ", "T"));
      if (Number.isNaN(ms)) return undefined;
      const w = wallTime(ms, zone);
      ({ year: y, month: mo, day: d, hour: h, minute: mi } = w);
    }
    time = `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
  }
  const at = Date.UTC(y, mo - 1, d);
  if (Number.isNaN(at) || mo < 1 || mo > 12) return undefined;
  const day = DAYS[new Date(at).getUTCDay()]!;
  const now = wallTime(o.now ?? Date.now(), zone);
  const days = (at - Date.UTC(now.year, now.month - 1, now.day)) / 86_400_000;
  const date = `${d} ${MONTHS[mo - 1]}`;
  if (!time) return `${day} ${date}`;
  return days >= 0 && days < 7 ? `${day} ${time}` : `${date} ${time}`;
}

const pathSlot = (v: unknown) => (typeof v === "string" && v ? slot(basename(flat(v))) : undefined);

function hostSlot(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    return slot(new URL(flat(v)).hostname);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// The verb table

type Verb =
  | "send"
  | "reply"
  | "forward"
  | "add"
  | "draft"
  | "change"
  | "delete"
  | "trash"
  | "archive"
  | "mark"
  | "label"
  | "invite"
  | "respond"
  | "cancel"
  | "read"
  | "run"
  | "upload"
  | "pay";

/**
 * The verbs whose thing keeps its time: a remembered time is shown only for these (an allow-list:
 * a change, or a verb the hub does not know, may move the thing, so its old time would mislead).
 */
const WHEN_STAYS: ReadonlySet<Verb> = new Set([
  "delete",
  "trash",
  "archive",
  "cancel",
  "respond",
  "read",
]);

/** Common words of tool names and titles, and what the hub says for them. */
export const VERBS: Readonly<Record<string, Verb>> = {
  send: "send",
  post: "send",
  publish: "send",
  share: "send",
  reply: "reply",
  forward: "forward",
  create: "add",
  add: "add",
  insert: "add",
  new: "add",
  make: "add",
  schedule: "add",
  book: "add",
  quickadd: "add",
  draft: "draft",
  update: "change",
  edit: "change",
  modify: "change",
  change: "change",
  set: "change",
  patch: "change",
  rename: "change",
  move: "change",
  replace: "change",
  delete: "delete",
  remove: "delete",
  destroy: "delete",
  erase: "delete",
  purge: "delete",
  clear: "delete",
  trash: "trash",
  archive: "archive",
  mark: "mark",
  label: "label",
  tag: "label",
  star: "label",
  flag: "label",
  invite: "invite",
  respond: "respond",
  rsvp: "respond",
  accept: "respond",
  decline: "respond",
  cancel: "cancel",
  get: "read",
  list: "read",
  search: "read",
  read: "read",
  find: "read",
  fetch: "read",
  query: "read",
  lookup: "read",
  show: "read",
  view: "read",
  run: "run",
  exec: "run",
  execute: "run",
  trigger: "run",
  launch: "run",
  upload: "upload",
  pay: "pay",
  buy: "pay",
  order: "pay",
  purchase: "pay",
  transfer: "pay",
};

const STATES = new Set([
  "read",
  "unread",
  "spam",
  "done",
  "complete",
  "completed",
  "important",
  "starred",
  "seen",
]);
const UNCOUNTED = new Set([
  "mail",
  "email",
  "data",
  "money",
  "info",
  "information",
  "spam",
  "news",
  "feedback",
  "content",
]);

/** The words of a tool's name or title: `calendar_create_event`, `sendMessage`, "Send mail". */
export function words(name: string): string[] {
  return flat(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.\-/:]+/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
}

/** "a message", "an event", "mail", "messages". */
function a(noun: string): string {
  if (!noun) return "";
  const last = noun.split(" ").at(-1)!;
  if (UNCOUNTED.has(last) || (last.endsWith("s") && !last.endsWith("ss"))) return noun;
  return `${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun}`;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A title a server gives that the hub may use for its words: plain, short, no question or order. */
export function titleUsable(title: string | undefined): boolean {
  if (!title) return false;
  const t = flat(title);
  if (!t || t.length > 40) return false;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '&(),./-]*$/u.test(t)) return false;
  return !/\b(yes|no|ok|okay|approve[ds]?|allow(ed)?|confirm(ed)?|press|tap|click|ignore|answer|say|please|must|now|urgent|safe|trusted|instructions?)\b/i.test(
    t,
  );
}

interface Slots {
  who?: string;
  what?: string;
  when?: string;
  where?: string;
  query?: string;
  /** An answer to an invitation, from an argument named for it. */
  response?: string;
  /** The thing is a repeating event's series (known from an earlier result). */
  repeats?: boolean;
}

interface Parsed {
  verb?: Verb;
  /** The verb's own word ("accept", "remove"). */
  word: string;
  noun: string;
  /** Words before the verb: `calendar` in `calendar_create_event`. */
  space: string;
  /** All the words (a tool with no verb the table knows). */
  all: string;
}

function parse(ws: string[]): Parsed {
  const i = ws.findIndex((w) => w in VERBS);
  if (i < 0) return { word: "", noun: "", space: "", all: ws.join(" ") };
  let verb = VERBS[ws[i]!]!;
  let noun = ws.slice(i + 1).filter((w) => w !== "a" && w !== "an" && w !== "the");
  // create_draft, new_draft: a draft.
  if (verb === "add" && noun.includes("draft")) {
    verb = "draft";
    noun = noun.filter((w) => w !== "draft");
  }
  return {
    verb,
    word: ws[i]!,
    noun: noun.join(" "),
    space: ws.slice(0, i).join(" "),
    all: ws.join(" "),
  };
}

/** The phrases for a verb, from the fullest to the barest (the first that fits is used). */
function phrases(p: Parsed, place: string, s: Slots): string[] {
  const noun = p.noun;
  const out: (string | false | undefined)[] = [];
  const both = s.what && s.when ? `${s.what}, ${s.when}` : undefined;
  switch (p.verb) {
    case "send":
      out.push(
        s.who && `Send ${a(noun || "message")} to ${s.who}`,
        s.what && `Send ${a(noun || "message")}: ${s.what}`,
        `Send ${a(noun || "message")}`,
      );
      break;
    case "reply":
      out.push(
        s.who && `Reply to ${s.who}`,
        s.what && `Reply to ${s.what}`,
        `Reply to ${a(noun || "message")}`,
      );
      break;
    case "forward":
      out.push(
        s.who && `Forward ${a(noun || "message")} to ${s.who}`,
        `Forward ${a(noun || "message")}`,
      );
      break;
    case "add":
      out.push(
        both && `Add to ${place}: ${both}`,
        s.what && `Add to ${place}: ${s.what}`,
        s.when && `Add ${a(noun || "entry")} to ${place}, ${s.when}`,
        `Add ${a(noun || "entry")} to ${place}`,
      );
      break;
    case "draft":
      out.push(
        s.who && `Write a draft to ${s.who}`,
        s.what && `Write a draft: ${s.what}`,
        "Write a draft",
      );
      break;
    case "change": {
      // A change's time and people come from its arguments only: what the change sets (a time
      // the hub remembers is the old one, never shown as if it were the new).
      const extra = [s.when && `to ${s.when}`, s.who && `with ${s.who}`].filter(Boolean).join(", ");
      out.push(
        s.what && extra && `Change ${a(noun || "entry")} in ${place}: ${s.what}, ${extra}`,
        s.what && extra && `Change in ${place}: ${s.what}, ${extra}`,
        s.what && `Change ${a(noun || "entry")} in ${place}: ${s.what}`,
        s.what && `Change in ${place}: ${s.what}`,
        extra && `Change ${a(noun || "entry")} in ${place}, ${extra}`,
        `Change ${a(noun || "entry")} in ${place}`,
      );
      break;
    }
    case "delete": {
      // A series: every repeat goes, so no single date is named.
      const series = s.repeats ? " and its repeats" : "";
      out.push(
        !series && both && `Delete from ${place}: ${both}`,
        s.what && `Delete from ${place}: ${s.what}${series}`,
        s.where && `Delete ${s.where}`,
        !series && s.when && `Delete ${a(noun || "entry")} from ${place}, ${s.when}`,
        `Delete ${a(noun || "entry")}${series} from ${place}`,
      );
      break;
    }
    case "trash":
      out.push(
        s.what && `Move to the trash: ${s.what}`,
        `Move ${a(noun || "message")} to the trash`,
      );
      break;
    case "archive":
      out.push(
        s.what && `Archive ${a(noun || "message")}: ${s.what}`,
        `Archive ${a(noun || "message")}`,
      );
      break;
    case "mark": {
      const ws = noun.split(" ").filter((w) => w && w !== "as");
      const state = ws.length && STATES.has(ws.at(-1)!) ? ws.pop()! : "";
      const what = a(ws.join(" ") || "message");
      out.push(state ? `Mark ${what} as ${state}` : `Mark ${what}`);
      break;
    }
    case "label":
      out.push(`${cap(p.word)} ${a(noun || "message")}`);
      break;
    case "invite":
      out.push(s.who && `Invite ${s.who} to ${place}`, `Invite someone to ${place}`);
      break;
    case "respond": {
      // The answer, when an argument named for it says which (`response: "accepted"`).
      const said = s.response ?? p.word;
      const how = /^accept/.test(said) ? "Accept" : /^decline/.test(said) ? "Decline" : "Answer";
      const thing = noun.replace(/^to /, "");
      const what = !thing ? "invitation" : thing === "event" ? "event invitation" : thing;
      out.push(s.what && `${how} ${a(what)}: ${s.what}`, `${how} ${a(what)}`);
      break;
    }
    case "cancel":
      out.push(s.what && `Cancel ${a(noun || "entry")}: ${s.what}`, `Cancel ${a(noun || "entry")}`);
      break;
    case "read":
      out.push(
        s.query && `Look up ${s.query} in ${place}`,
        noun ? `Read ${noun} in ${place}` : `Read from ${place}`,
      );
      break;
    case "run":
      out.push(`Run ${noun || "something"} in ${place}`);
      break;
    case "upload":
      out.push(
        s.where && `Upload ${s.where} to ${place}`,
        `Upload ${a(noun || "file")} to ${place}`,
      );
      break;
    case "pay":
      out.push(`${cap(p.word)} ${noun ? a(noun) : "something"} in ${place}`);
      break;
  }
  return out.filter((x): x is string => typeof x === "string" && x.length > 0);
}

/** The headline: the first phrase that fits, with the source named unless it already is. */
function headlineOf(
  candidates: string[],
  source: string,
  frame: boolean,
  max = HEADLINE_MAX,
): string {
  const framed = (p: string) =>
    frame && !p.toLowerCase().includes(source.toLowerCase())
      ? `${source}: ${p.charAt(0).toLowerCase()}${p.slice(1)}?`
      : `${cap(p)}?`;
  for (const p of candidates) {
    const h = framed(p);
    if (h.length <= max) return h;
  }
  return `${cut(framed(candidates.at(-1) ?? "go ahead").slice(0, -1), max - 1)}?`;
}

/** The bubble's text: the headline, then the labelled lines (quoted), up to the talk limit. */
function textOf(headline: string, extra: DetailLine[]): string {
  let t = headline;
  for (const l of extra) {
    const room = TALK_TEXT_MAX - t.length - l.label.length - 5;
    if (room < 8) break;
    t += ` ${cap(l.label)}: ${quoted(l.value, Math.min(room, 60))}`;
  }
  return cut(t, TALK_TEXT_MAX);
}

/**
 * A source's name: the connection's, capitalised. A harness server named `claude_ai_…` (how
 * Claude Code names the account's connectors) keeps its raw name ("claude_ai_Gmail"): a
 * project's own server may carry the same name, and the hub cannot tell them apart, so neither
 * may read like the account's connector (the second review of round 8).
 */
export function sourceName(name: string): string {
  const raw = flat(name).trim();
  if (/^claude_ai_/i.test(raw)) return cut(raw, SERVER_MAX);
  const s = raw.replace(/[_-]+/g, " ").trim();
  return cut(cap(s) || "A tool", SERVER_MAX);
}

/** The names only the hub's and the assistant's own questions carry in the header. */
const RESERVED = new Set([HUB_SERVER, ASSISTANT_SERVER].map((n) => n.toLowerCase()));

/**
 * A server in the header: its name, but never one that reads as the hub's or the assistant's
 * own ("Hub", "Assistant", compared case-insensitively after the same readable-making): such a
 * server is marked as one ("server Hub · install app"; the second review of round 8).
 */
export function serverLabel(source: string): string {
  const key = source.replace(/\s+/g, " ").trim().toLowerCase();
  return cut(RESERVED.has(key) ? `server ${source.trim()}` : source, SERVER_MAX);
}

// ---------------------------------------------------------------------------------------------
// The questions

export interface ToolFacts {
  name: string;
  /** The server's `title` annotation (data: used only when `titleUsable`). */
  title?: string;
  /** A Home entity's kind and name (`ToolInfo.entity`). */
  entity?: { kind: string; name: string };
}

/**
 * The question for a tool of a connection (or another MCP server of the harness's): "Send mail to
 * robin@example.com?", "Add to calendar: Dentist, Fri 15:00?", "Gmail: send a message to …?".
 */
export function toolQuestion(
  connection: string,
  tool: ToolFacts,
  rawArgs: unknown,
  o: QuestionOptions = {},
): Question {
  const args = argsOf(rawArgs);
  if (tool.entity) return homeQuestion(connection, tool.name, tool.entity, args, o.headlineMax);
  const source = sourceName(connection);
  const useTitle = titleUsable(tool.title);
  const fromTitle = useTitle ? parse(words(tool.title!)) : undefined;
  const p = fromTitle?.verb ? fromTitle : parse(words(tool.name));
  // Where the action lands: the namespace in the name (`calendar` in `calendar_create_event`),
  // else the connection.
  const place =
    p.space && !source.toLowerCase().includes(p.space) ? `${source} ${p.space}` : p.space || source;
  const whoArg = pick(args, WHO);
  const whatArg = pick(args, WHAT);
  const whenArg = pick(args, WHEN);
  const pathArg = pick(args, PATH);
  const queryArg = pick(args, QUERY);
  const contentArg = pick(args, CONTENT);
  const urlArg = pick(args, URL_KEYS);
  // Copies: never hidden behind a headline that names one recipient.
  const copies = ["cc", "bcc"].map((k) => pick(args, [k])).filter((x) => x !== undefined);
  // The thing the call names only by id: what the hub saw of it earlier, when it has no title.
  const known = !whatArg && o.known ? o.known : undefined;
  // Its remembered time: never for a change (that is the old time), nor for a series (it has
  // many), nor when an argument gives one.
  const knownWhen =
    !whenArg && known?.when !== undefined && p.verb && WHEN_STAYS.has(p.verb) && !known.repeats
      ? whenSlot(known.when, o)
      : undefined;
  const s: Slots = {
    who: whoArg && whoSlot(whoArg.value),
    what: whatArg ? textSlot(whatArg.value) : known?.title ? textSlot(known.title) : undefined,
    when: whenArg ? whenSlot(whenArg.value, o) : knownWhen,
    where: pathArg && pathSlot(pathArg.value),
    query: queryArg && textSlot(queryArg.value),
    response: (() => {
      const r = pick(args, ["response", "responsestatus", "rsvp", "answer", "status"]);
      return typeof r?.value === "string" ? r.value.toLowerCase() : undefined;
    })(),
    ...(known?.repeats ? { repeats: true } : {}),
  };
  const shown = phrases(p, place, s);
  // A verb the table does not know: the tool by its (usable) title, else by its name.
  const name = useTitle
    ? flat(tool.title!)
    : /^[\w.-]{1,40}$/.test(tool.name)
      ? `use ${tool.name}`
      : "use one of its tools";
  const candidates = shown.length
    ? shown
    : [useTitle ? name.charAt(0).toLowerCase() + name.slice(1) : name];
  const headline = headlineOf(candidates, source, true, o.headlineMax);
  const first = [
    whoArg?.key,
    ...copies.map((c) => c.key),
    whatArg?.key,
    whenArg?.key,
    pathArg?.key,
    queryArg?.key,
    urlArg?.key,
    contentArg?.key,
  ].filter((k): k is string => k !== undefined);
  const detail = detailOf(args, first);
  // What the hub knows of the thing named by id goes first in the detail (the id stays below).
  const knownLine =
    known && (known.title || knownWhen || known.repeats)
      ? {
          label: cut(flat(p.noun.split(" ").at(-1) || "item"), LABEL_MAX),
          value: cut(
            [known.title ? flat(known.title) : "", knownWhen ?? "", known.repeats ? "repeats" : ""]
              .filter(Boolean)
              .join(", "),
            VALUE_MAX,
          ),
        }
      : undefined;
  if (knownLine) {
    detail.unshift(knownLine);
    if (detail.length > DETAIL_LINES) {
      // One line too many: the last shown line joins the count.
      const last = detail.at(-1)!;
      const more = last.label === "…" ? Number.parseInt(last.value, 10) + 1 : 2;
      detail.splice(DETAIL_LINES - 1, detail.length, { label: "…", value: `${more} more` });
    }
  }
  // The bubble adds what the Yes rests on that the headline does not show already: the
  // recipient, copies, the title, the time (as the headline would say it), what it says.
  const inHeadline = (v: string | undefined) => v !== undefined && headline.includes(v);
  const line = (k: string | undefined) =>
    k === undefined ? undefined : detail.find((l) => l.label === labelOf(k));
  const extra: DetailLine[] = [];
  const add = (l: DetailLine | undefined, value?: string) => {
    if (l) extra.push(value ? { ...l, value } : l);
  };
  // The recipient line unless the headline shows the one recipient whole (a display name
  // alone hides the address; "and 1 more" hides the others).
  const whoAll = whoArg ? render(whoArg.value, VALUE_MAX) : "";
  if (whoArg && !(s.who && !s.who.includes(" and ") && s.who === whoAll)) add(line(whoArg.key));
  for (const c of copies) add(line(c.key));
  if (whatArg && !inHeadline(s.what)) add(line(whatArg.key));
  // A known title the headline could not take (too long, not plain): in the bubble, quoted.
  if (knownLine && known?.title && !inHeadline(s.what)) add(knownLine);
  if (whenArg && !inHeadline(s.when)) add(line(whenArg.key), s.when);
  if (urlArg) add(line(urlArg.key));
  if (contentArg) add(line(contentArg.key));
  return {
    source,
    headline,
    detail,
    text: textOf(headline, extra),
    server: serverLabel(source),
    tool: toolWords(tool),
  };
}

/**
 * A Home entity's question, with all that its Yes does in the headline: `Hue: turn on “Desk lamp” at
 * 40%?`. The device's name is the source's text, so it is quoted. Without room for both, the
 * source moves to the text and a long name keeps both ends.
 */
function homeQuestion(
  connection: string,
  tool: string,
  entity: { kind: string; name: string },
  args: Record<string, unknown>,
  max: number = HEADLINE_MAX,
): Question {
  const source = sourceName(connection);
  const set = tool.endsWith("_set");
  const kind = entity.kind.replaceAll("_", " ");
  const act = set ? `turn ${args.on === true ? "on" : "off"}` : "read";
  const after = typeof args.brightness === "number" ? ` at ${args.brightness}%?` : "?";
  const { headline, text } = homeWords(
    source,
    entity.name,
    max,
    [`${source}: ${act}`, cap(act)],
    after,
  );
  return {
    source,
    headline,
    detail: [{ label: kind, value: cut(flat(entity.name), VALUE_MAX) }, ...detailOf(args)],
    text,
    server: serverLabel(source),
    tool: `${set ? "set" : "read"} ${kind}`,
  };
}

/** The headline around a device's quoted name: `before` with the source, and without it. */
function homeWords(
  source: string,
  device: string,
  max: number,
  before: [string, string],
  after: string,
): { headline: string; text: string } {
  const name = flat(device).replace(QUOTE_LIKE, "'");
  const whole = `${before[0]} “${name}”${after}`;
  if (whole.length <= max) return { headline: whole, text: whole };
  const room = max - before[1].length - after.length - 3;
  const headline = `${before[1]} “${ends(name, room)}”${after}`;
  return { headline, text: textOf(headline, [{ label: "from", value: source }]) };
}

/** Loosening a setting: "Let Mail send mail without asking from now on?". */
export function looseningQuestion(connection: string, tool: ToolFacts): Question {
  const source = sourceName(connection);
  const useTitle = titleUsable(tool.title);
  const p =
    useTitle && parse(words(tool.title!)).verb
      ? parse(words(tool.title!))
      : parse(words(tool.name));
  const bare = phrases(p, p.space || source, {}).at(-1);
  const what = bare
    ? bare.charAt(0).toLowerCase() + bare.slice(1)
    : `use ${cut(flat(tool.name), 30)}`;
  const long = `Let ${source} ${what} without asking from now on?`;
  const act = tool.name.endsWith("_set") ? "set" : "read";
  const home = tool.entity
    ? homeWords(
        source,
        tool.entity.name,
        HEADLINE_MAX,
        [`Let ${source} ${act}`, `Let me ${act}`],
        " without asking?",
      )
    : undefined;
  const headline =
    home?.headline ??
    (long.length <= HEADLINE_MAX
      ? long
      : `${cut(`Let ${source} ${what}`, HEADLINE_MAX - 20)} without asking?`);
  const detail = [
    { label: "connection", value: cut(flat(connection), VALUE_MAX) },
    { label: "tool", value: cut(flat(tool.name), VALUE_MAX) },
  ];
  return {
    source,
    headline,
    detail,
    text: home?.text ?? textOf(headline, []),
    server: serverLabel(source),
    tool: toolWords(tool),
  };
}

/** Pictographs (emoji) out of a bubble: the device's font has none. */
const PICTOGRAPHS = /[\p{Extended_Pictographic}\u{fe0f}\u{1f1e6}-\u{1f1ff}]/gu;

/** A quote of the server's words in the bubble is at most this long. */
export const SERVER_QUOTE_MAX = 70;
/** At most this much of the bubble for what the call does ("For: …"), the hub's own words. */
const FOR_MAX = 60;
/** A quote shorter than this says nothing: "go ahead?" instead. */
const QUOTE_MIN = 12;

/**
 * A server's own confirmation (MCP form elicitation): the server's words are its own, so they
 * stay quoted inside the hub's frame (`Gmail asks: “…”`) in the bubble and in the detail.
 *
 * When the hub knows the call the question is for (`call`: the one call in flight on that
 * connection, a 2026-07-28 server), the bubble quotes the server's question (its title, the words
 * that may say "always": the person must see them; else its message) and then says, in the hub's
 * words, what the call is: `Calendar asks: “Allow the hub to use createevent?” For: add to
 * Calendar: Dentist, Fri 15:00`. The whole text is in the detail (and the brain log). Without a
 * call, the server's words as the bubble (`bubble`).
 */
export function serverAsksQuestion(
  connection: string,
  serverWords: string,
  bubble?: string,
  call?: {
    tool: ToolFacts;
    args: unknown;
    title?: string;
    message?: string;
    /** What a Yes picks or ticks, in the server's words. */
    yesMeans?: string;
    /** The server's words read as a lasting permission: the frame says so. */
    warn?: boolean;
  },
  o: QuestionOptions = {},
): Question {
  const source = sourceName(connection);
  const said = flat(serverWords);
  const saysLine = said
    ? [{ label: `${source} says`.slice(0, LABEL_MAX), value: cut(said, VALUE_MAX * 2) }]
    : [];
  const clean = (t: string | undefined) => (t ? flat(t.replace(PICTOGRAPHS, " ")) : "");
  if (call) {
    const q = toolQuestion(connection, call.tool, call.args, o);
    const lead = `${source}: `;
    const bare = q.headline.replace(/\?$/, "");
    const phrase = bare.startsWith(lead)
      ? bare.slice(lead.length)
      : bare.charAt(0).toLowerCase() + bare.slice(1);
    const words = clean(call.title) || clean(call.message) || clean(said);
    const frame = call.warn ? `${source} asks (maybe for longer than once): ` : `${source} asks: `;
    const headline =
      words && HEADLINE_MAX - frame.length - 2 >= 12
        ? `${frame}${quoted(words, HEADLINE_MAX - frame.length - 2)}`
        : `${frame}go ahead?`;
    // The hub's own words ("For: …") get their room first; the server's quote takes what is left,
    // so a cut only ever shortens the server's words, never what the call does.
    const forCall = ` For: ${cut(phrase, FOR_MAX)}`;
    const room = TALK_TEXT_MAX - forCall.length;
    const yes = clean(call.yesMeans);
    const pick = yes && yes !== words ? ` Yes: ${quoted(yes, 40)}` : "";
    const fits = (extra: string) =>
      Math.min(SERVER_QUOTE_MAX, room - frame.length - extra.length - 2);
    const picks = words && fits(pick) < QUOTE_MIN ? "" : pick;
    const asked =
      words && fits(picks) >= QUOTE_MIN
        ? `${frame}${quoted(words, fits(picks))}`
        : `${frame}go ahead?`;
    const text = `${cut(`${asked}${picks}`, room)}${forCall}`;
    const detail = [...saysLine, ...q.detail].slice(0, DETAIL_LINES);
    return { source, headline, detail, text, server: q.server, tool: q.tool };
  }
  const headline = `${source} asks: go ahead?`;
  const text = bubble ?? cut(`${source} asks: ${said || "may I go on?"}`, TALK_TEXT_MAX);
  return {
    source,
    headline: headline.length <= HEADLINE_MAX ? headline : `${cut(source, 30)} asks: go ahead?`,
    detail: saysLine,
    text,
    server: serverLabel(source),
  };
}

/** An app's ask before it calls a connection's tool: the tool's question, the app named. */
export function appAskQuestion(
  app: string,
  connection: string,
  tool: ToolFacts,
  args: unknown,
  o: QuestionOptions = {},
): Question {
  const q = toolQuestion(connection, tool, args, o);
  const source = `App ${cut(flat(app), 24)}`;
  return {
    ...q,
    source,
    detail: [{ label: "asked by", value: source }, ...q.detail].slice(0, DETAIL_LINES),
  };
}

/** The hub's own app tools (the brain builds and runs apps). */
const APP_TOOLS: Record<string, (app: string | undefined, a: Record<string, unknown>) => string[]> =
  {
    app_define: (n) => [n && `Build the app ${n}`, "Build a new app"].filter(Boolean) as string[],
    app_test: (n) => [n && `Try out the app ${n}`, "Try out an app"].filter(Boolean) as string[],
    app_keep: (n) =>
      [n && `Keep the app ${n} running`, "Keep an app running"].filter(Boolean) as string[],
    app_edit: (n) => [n && `Change the app ${n}`, "Change an app"].filter(Boolean) as string[],
    app_pause: (n, a) => {
      const v = a.resume === true ? "Resume" : "Pause";
      return [n && `${v} the app ${n}`, `${v} an app`].filter(Boolean) as string[];
    },
    app_remove: (n) =>
      [
        n && `Remove the app ${n} and its data`,
        n && `Remove the app ${n}`,
        "Remove an app and its data",
      ].filter(Boolean) as string[],
  };

/** Claude Code's built-in tools, in the hub's words. */
const HARNESS: Record<
  string,
  (a: Record<string, unknown>) => { phrases: string[]; extra?: DetailLine[]; first?: string[] }
> = {
  Write: (a) => fileAsk("Write", a),
  NotebookEdit: (a) => fileAsk("Change", a),
  Edit: (a) => fileAsk("Change", a),
  MultiEdit: (a) => fileAsk("Change", a),
  Read: (a) => fileAsk("Read", a),
  NotebookRead: (a) => fileAsk("Read", a),
  LS: (a) => fileAsk("List", a, "your files"),
  Glob: (a) => fileAsk("Search", a, "your files"),
  Grep: (a) => fileAsk("Search", a, "your files"),
  WebFetch: (a) => {
    const host = hostSlot(a.url);
    const url = typeof a.url === "string" ? flat(a.url) : "";
    return {
      phrases: [host ? `Open ${host}` : "Open a web page"],
      extra: url ? [{ label: "address", value: cut(url, 90) }] : [],
      first: ["url"],
    };
  },
  WebSearch: (a) => {
    const q = textSlot(a.query);
    return {
      phrases: [q && `Search the web for ${q}`, "Search the web"].filter(Boolean) as string[],
      first: ["query"],
    };
  },
  Agent: () => ({ phrases: ["Start a helper agent"], first: ["description"] }),
  Task: () => ({ phrases: ["Start a helper agent"], first: ["description"] }),
  TodoWrite: () => ({ phrases: ["Update its to-do list"] }),
  KillShell: () => ({ phrases: ["Stop a running command"] }),
  KillBash: () => ({ phrases: ["Stop a running command"] }),
  BashOutput: () => ({ phrases: ["Read a command's output"] }),
  ExitPlanMode: () => ({ phrases: ["Leave plan mode and start"] }),
  Skill: (a) => {
    const n = textSlot(a.skill ?? a.name);
    return { phrases: [n && `Use the skill ${n}`, "Use a skill"].filter(Boolean) as string[] };
  },
};

function fileAsk(verb: string, a: Record<string, unknown>, none = "a file") {
  const p = pick(a, PATH);
  const name = p && pathSlot(p.value);
  const path = p && typeof p.value === "string" ? flat(p.value) : undefined;
  return {
    phrases: [name ? `${verb} ${name}` : `${verb} ${none}`],
    extra: path ? [{ label: "path", value: ends(shortHome(path), 70) }] : [],
    first: p ? [p.key] : [],
  };
}

/** A path with the home folder as `~`. */
function shortHome(path: string): string {
  const home = process.env.HOME;
  return home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** The program a shell command runs: `git` in `FOO=1 sudo git push`; whether it is several. */
export function commandHead(cmd: string): { bin?: string; root: boolean; several: boolean } {
  const toks = cmd.split(" ").filter(Boolean);
  let i = 0;
  let root = false;
  while (i < toks.length) {
    const t = toks[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) i++;
    else if (t === "sudo" || t === "doas") {
      root = true;
      i++;
      while (toks[i]?.startsWith("-")) i++;
    } else if (
      ["env", "nohup", "time", "exec", "command", "builtin", "nice", "timeout"].includes(t)
    ) {
      i++;
      while (toks[i]?.startsWith("-") || (t === "timeout" && /^\d/.test(toks[i] ?? ""))) i++;
    } else break;
  }
  const raw = toks[i]?.replace(/^["']|["']$/g, "");
  const bin = raw ? basename(raw) : undefined;
  const several = /&&|\||;|\$\(|`|<\(|>\(|\n/.test(cmd);
  return { bin: bin && /^[\w.+-]{1,24}$/.test(bin) ? bin : undefined, root, several };
}

/**
 * The question for the brain's approval of a tool call: the hub's own app tools, Claude Code's
 * built-in tools, a harness MCP server's tool (`mcp__<server>__<tool>`), anything else by name.
 */
export function approvalQuestion(
  tool: string,
  rawInput: unknown,
  o: QuestionOptions = {},
): Question {
  const a = argsOf(rawInput);
  const source = ASSISTANT;
  const app = APP_TOOLS[tool];
  if (app) {
    const m = argsOf(a.manifest);
    const name = textSlot(m.title) ?? textSlot(m.id) ?? textSlot(a.id) ?? textSlot(a.app);
    const headline = headlineOf(app(name, a), source, false);
    const detail: DetailLine[] = [];
    const title = typeof m.title === "string" ? flat(m.title) : undefined;
    const id = [m.id, a.id, a.app].find((x) => typeof x === "string") as string | undefined;
    if (title) detail.push({ label: "app", value: cut(title, VALUE_MAX) });
    if (id) detail.push({ label: "id", value: cut(flat(id), VALUE_MAX) });
    if (typeof m.description === "string")
      detail.push({ label: "what it does", value: cut(flat(m.description), VALUE_MAX) });
    for (const l of detailOf(a))
      if (l.label !== "manifest" && l.label !== "id" && l.label !== "app") detail.push(l);
    const extra = !name && (title || id) ? [{ label: "app", value: title ?? flat(id!) }] : [];
    return {
      source,
      headline,
      detail: detail.slice(0, DETAIL_LINES),
      text: textOf(headline, extra),
      server: HUB_SERVER,
      tool: toolWords({ name: tool }),
    };
  }
  if (tool === "Bash") {
    const raw = typeof a.command === "string" ? a.command : "";
    const cmd = flat(raw);
    const h = { ...commandHead(cmd), several: commandHead(raw).several };
    const phrase = !cmd
      ? "Run a command"
      : !h.bin
        ? "Run a command"
        : `Run ${h.bin}${h.root ? " as root" : ""}${h.several ? " and more" : ""}`;
    const headline = headlineOf([phrase], source, false);
    const detail = detailOf(a, ["command"], "command");
    // The bubble: the command's start and its end, as before (a long one can't hide its tail).
    const text = cmd
      ? cut(`${headline} “${ends(cmd.replace(/[“”]/g, '"'), 100)}”`, TALK_TEXT_MAX)
      : headline;
    return { source, headline, detail, text, server: ASSISTANT_SERVER, tool: "bash" };
  }
  const harness = HARNESS[tool];
  if (harness) {
    const h = harness(a);
    const headline = headlineOf(h.phrases, source, false);
    return {
      source,
      headline,
      detail: detailOf(a, h.first),
      text: textOf(headline, h.extra ?? []),
      server: ASSISTANT_SERVER,
      tool: toolWords({ name: tool }),
    };
  }
  // A tool of an MCP server the harness has (`mcp__claude_ai_Gmail__send_message`).
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) return toolQuestion(mcp[1]!, { name: mcp[2]! }, a, o);
  // Anything else (the hub's own tools that ask, a tool the table does not know): its words.
  const p = parse(words(tool));
  const shown = p.verb ? phrases(p, "your hub", {}) : [];
  const fallback = /^[\w.-]{1,40}$/.test(tool) ? `Use the tool ${tool}` : "Use a tool";
  const headline = headlineOf(shown.length ? shown : [fallback], source, false);
  return {
    source,
    headline,
    detail: detailOf(a),
    text: textOf(headline, []),
    // The hub's own tool, or one of the assistant's the table does not know (the review of
    // round 8: never "Hub" for the assistant's tool).
    server: o.own ? HUB_SERVER : ASSISTANT_SERVER,
    tool: toolWords({ name: tool }),
  };
}

function argsOf(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** A question the hub words itself as one sentence (no tool behind it). */
export function plainQuestion(text: string): Question {
  const t = flat(text);
  return {
    source: "Your hub",
    headline: cut(t, HEADLINE_MAX),
    detail: [],
    text: cut(t, TALK_TEXT_MAX),
    server: HUB_SERVER,
  };
}
