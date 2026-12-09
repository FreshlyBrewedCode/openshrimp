import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

/**
 * What was sent to the brain and what came back (#108): an append-only file of JSON lines,
 * `<data dir>/brain/log.jsonl` (mode 0600), read with `openshrimp brain log`. It holds the
 * user's sentences, every tool call the brain made with its result, approvals and their answers,
 * the replies and how each turn ended. Never a token (the brain's token is in no tool's
 * arguments or results) and no usage counts.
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
  | { kind: "say"; text: string; from: string }
  | { kind: "tool"; tool: string; args: string; result: string; error?: true }
  | { kind: "approval"; tool: string; question: string }
  | { kind: "answer"; tool: string; answer: "yes" | "no"; by: string }
  | { kind: "reply"; text: string; done: boolean }
  | { kind: "fallback"; text: string }
  | { kind: "end"; reason: string; message?: string }
  | { kind: "dismiss"; by: string }
);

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
        `${JSON.stringify({ at: new Date(this.now()).toISOString(), ...entry })}\n`,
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
      return `${time}  reply     ${q(e.text)}${e.done ? "" : "  (awaits)"}`;
    case "fallback":
      return `${time}  fallback  ${q(e.text)}`;
    case "end":
      return `${time}  end       ${e.reason}${e.message ? `: ${e.message}` : ""}`;
    case "dismiss":
      return `${time}  dismiss   (${e.by})`;
  }
}
