import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { redactSecrets } from "../secrets/redact.ts";

/**
 * What was sent to the brain and what came back (#108): an append-only file of JSON lines,
 * `<data dir>/brain/log.jsonl` (mode 0600), read with `openshrimp brain log`. It holds the
 * user's sentences, every tool call the brain made with its result, approvals and their answers,
 * the replies (and bubbles the brain said by itself), turns the brain started by itself, the
 * daily rotation with its summary, how each turn ended, and the cheap role's jobs (where the
 * text came from and its size, never the text, which may be a whole prompt; and the result: the
 * agents' headlines, #185, #209). Never a token (the brain's token is
 * in no tool's arguments or results), never a value from the secret store (each line goes
 * through `redactSecrets`), and no usage counts.
 *
 * At `MAX_BYTES` the file is moved to `log.1.jsonl` (the one before is dropped) and a new one
 * starts, so it never grows without bound.
 */
export const BRAIN_LOG = "log.jsonl";
export const BRAIN_LOG_OLD = "log.1.jsonl";
const MAX_BYTES = 1024 * 1024;
/** Arguments and results are cut to this many characters each. */
export const LOG_CUT = 1000;

export type BrainLogEntry = { at: string } & (
  | { kind: "say"; text: string; from: string; source?: "voice"; context?: string }
  | { kind: "tool"; tool: string; args: string; result: string; error?: true }
  | { kind: "approval"; tool: string; question: string }
  | { kind: "answer"; tool: string; answer: "yes" | "no"; by: string }
  | { kind: "reply"; text: string; done: boolean; via?: "reply" | "say"; queued?: true }
  | { kind: "fallback"; text: string }
  | { kind: "end"; reason: string; message?: string }
  | { kind: "dismiss"; by: string }
  | { kind: "unprompted"; capped?: true; what?: string }
  | { kind: "rotate"; from?: string; summary?: string; error?: string }
  /**
   * A job for the cheap role (#185): where its text came from (`from`: a report's headline or the
   * user's prompt) and its size in characters; never the text (#209: a prompt is used, never
   * kept). Hubs before #209 logged the text (`text`); such lines still read.
   */
  | { kind: "cheap"; job: string; from?: "prompt" | "headline"; chars?: number; text?: string }
  /** How it ended: the cleaned result (`unused`: no shorter than the text), or the error. */
  | { kind: "cheap-end"; job: string; ms: number; result?: string; error?: string; unused?: true }
);

/** The last daily rotation's handover: `<data dir>/brain/handover.json` (mode 0600). */
export const HANDOVER_FILE = "handover.json";
export interface Handover {
  at: string;
  /** The session that was rotated away. */
  from?: string;
  /** What it handed over; null when there was none (or it failed). */
  summary: string | null;
  error?: string;
}

/** Keep the last rotation's handover in the data dir (best effort). */
export function writeHandover(dir: string, h: Handover) {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, HANDOVER_FILE);
    writeFileSync(file, `${JSON.stringify(h, null, 2)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch {
    // The brain log has it too.
  }
}

export function readHandover(dir: string): Handover | null {
  try {
    return JSON.parse(readFileSync(join(dir, HANDOVER_FILE), "utf8")) as Handover;
  } catch {
    return null;
  }
}

type Entry = BrainLogEntry extends infer E ? (E extends unknown ? Omit<E, "at"> : never) : never;

export const cut = (s: string, n = LOG_CUT) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export class BrainLog {
  readonly file: string;

  constructor(
    readonly dir: string,
    private readonly now: () => number = Date.now,
    private readonly log: (line: string) => void = () => {},
  ) {
    this.file = join(dir, BRAIN_LOG);
  }

  append(entry: Entry) {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      if (existsSync(this.file) && statSync(this.file).size > MAX_BYTES)
        renameSync(this.file, join(this.dir, BRAIN_LOG_OLD));
      const fresh = !existsSync(this.file);
      appendFileSync(
        this.file,
        `${redactSecrets(JSON.stringify({ at: new Date(this.now()).toISOString(), ...entry }))}\n`,
        { mode: 0o600 },
      );
      if (fresh) chmodSync(this.file, 0o600);
    } catch (e) {
      this.log(`brain log: not written (${(e as Error).message})`);
    }
  }
}

/** The last `n` entries, oldest first (the file before the newest one too, when needed). */
export function readBrainLog(dir: string, n = 20): BrainLogEntry[] {
  const lines: string[] = [];
  for (const name of [BRAIN_LOG_OLD, BRAIN_LOG]) {
    const file = join(dir, name);
    if (!existsSync(file)) continue;
    lines.push(...readFileSync(file, "utf8").split("\n").filter(Boolean));
  }
  const out: BrainLogEntry[] = [];
  for (const line of lines.slice(-n)) {
    try {
      out.push(JSON.parse(line) as BrainLogEntry);
    } catch {
      // A line cut short by a crash: skipped.
    }
  }
  return out;
}

/** One entry as a line for people: the local time, the kind, what it says. */
export function formatEntry(e: BrainLogEntry): string {
  const time = new Date(e.at).toLocaleTimeString("en-GB", { hour12: false });
  const q = (s: string) => JSON.stringify(s);
  switch (e.kind) {
    case "say":
      return `${time}  say       ${q(e.text)}  (${e.from})`;
    case "tool":
      return `${time}  tool      ${e.tool} ${e.args}\n${" ".repeat(20)}${e.error ? "error: " : "→ "}${e.result.replace(/\n/g, " ")}`;
    case "approval":
      return `${time}  approval  ${e.tool}: ${q(e.question)}`;
    case "answer":
      return `${time}  answer    ${e.answer} (${e.by})`;
    case "reply":
      return `${time}  ${(e.via === "say" ? "say tool" : "reply").padEnd(8)}  ${q(e.text)}${e.done ? "" : "  (awaits)"}${e.queued ? "  (waits for the overlay)" : ""}`;
    case "fallback":
      return `${time}  fallback  ${q(e.text)}`;
    case "end":
      return `${time}  end       ${e.reason}${e.message ? `: ${e.message}` : ""}`;
    case "dismiss":
      return `${time}  dismiss   (${e.by})`;
    case "unprompted":
      return e.capped
        ? `${time}  by itself REFUSED (${e.what ?? "a turn"}): the cap on turns it starts itself per hour`
        : `${time}  by itself (the brain started a turn)`;
    case "rotate":
      return `${time}  rotate    ${e.from ?? "?"}: ${e.summary ? q(e.summary) : `no summary${e.error ? ` (${e.error})` : ""}`}`;
    case "cheap":
      return e.text !== undefined
        ? `${time}  cheap     ${e.job}: ${q(e.text)}`
        : `${time}  cheap     ${e.job}: from the ${e.from === "prompt" ? "prompt" : "headline"}, ${e.chars ?? 0} characters (the text is not kept)`;
    case "cheap-end":
      return `${time}  cheap     → ${e.error !== undefined ? `failed: ${e.error}` : `${q(e.result ?? "")}${e.unused ? " (not shorter: unused)" : ""}`} (${(e.ms / 1000).toFixed(1)} s)`;
  }
}
