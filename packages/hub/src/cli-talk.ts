import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Talk } from "@openshrimp/protocol";
import {
  BRAIN_ROLES,
  complete,
  compress,
  formatEntry,
  makeAcpBrain,
  readBrainLog,
  readHandover,
} from "./brain/index.ts";
import { describeProvider, loadRoles } from "./brain/roles.ts";
import { SAY_KEY_FILE } from "./server.ts";

/**
 * `openshrimp say` and `openshrimp brain` (#108): talk to the hub's brain from the terminal,
 * and read what was sent to it.
 *
 *   say "…"             a sentence; follows the talk state and prints the answer
 *   say --yes | --no    answer the approval on show
 *   say --dismiss       cancel the running turn, close the bubble
 *   brain log [-n N]    the last N entries of the brain log (default 20)
 *   brain status        the roles, the kept session, the running hub's brain and talk state
 *   brain cheap "…"     one job for the cheap role, run here (not in the hub): shorten a text
 *
 * `say` reaches the running hub with its local key (`<data dir>/brain/say.key`, written at
 * every start), so it needs the same `--data-dir` and `--port` as `serve`.
 */

export const TALK_HELP = `  say "<sentence>"               Say a sentence to the hub's brain; prints its answer
  say --yes | --no               Answer the brain's question (an approval)
  say --dismiss                  Cancel what the brain is doing, close the bubble
  brain log [-n <N>]             What was sent to the brain and what came back (last N, default 20)
  brain status                   The brain's roles, its session and the running hub's state
  brain cheap "<text>" [--limit N] [--job "…"]
                                 One job for the cheap role (brain.json): shorten the text to
                                 N characters (default 60), or do --job with it; prints the time
`;

type Out = (line: string) => void;

interface TalkView {
  talk: Talk;
  busy: boolean;
  brain?: string;
}

export interface SayOptions {
  port: number;
  dataDir: string;
  text?: string;
  answer?: "yes" | "no";
  dismiss?: boolean;
  /** Post and return; do not follow the talk state. */
  noWait?: boolean;
  /** How long to follow a turn (ms). */
  followMs?: number;
  out?: Out;
  err?: Out;
}

export async function sayCommand(o: SayOptions): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const keyFile = join(o.dataDir, "brain", SAY_KEY_FILE);
  if (!existsSync(keyFile)) {
    err(
      `no running hub with this data dir (${keyFile} is missing): start it with openshrimp serve (the same --data-dir)`,
    );
    return 1;
  }
  const key = readFileSync(keyFile, "utf8").trim();
  const base = `http://127.0.0.1:${o.port}/api/say`;
  const call = async (path: string, body?: unknown) => {
    try {
      const res = await fetch(`${base}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: (await res.json()) as TalkView & { error?: string } };
    } catch (e) {
      return { status: 0, body: { error: (e as Error).message } as TalkView & { error?: string } };
    }
  };
  const started = Date.now();
  // An answer names the question on show (the hub refuses a yes that does not), and says which.
  const asked = o.answer ? await call("") : null;
  const question =
    asked?.status === 200 && asked.body.talk.state === "approval" ? asked.body.talk : null;
  if (question)
    out(`${o.answer === "yes" ? "Yes" : "No"} to: ${question.headline ?? question.text}`);
  const r = o.dismiss
    ? await call("/dismiss", {})
    : o.answer
      ? await call("/answer", {
          yes: o.answer === "yes",
          ...(question?.approval ? { approval: question.approval } : {}),
        })
      : await call("", { text: o.text ?? "" });
  if (r.status === 0) {
    err(`the hub on port ${o.port} did not answer (${r.body.error}); is it running there?`);
    return 1;
  }
  if (r.status === 401) {
    err(
      `the hub on port ${o.port} does not know this key: is it the one with data dir ${o.dataDir}?`,
    );
    return 1;
  }
  if (r.status !== 200) {
    err(r.body.error ?? `the hub answered ${r.status}`);
    return 1;
  }
  if (o.dismiss) {
    out("Dismissed.");
    return 0;
  }
  if (o.noWait) return 0;
  // Follow the talk state until the bubble settles: a reply (the turn over), a question, an error.
  let said = "";
  const deadline = started + (o.followMs ?? 180_000);
  let view: TalkView = r.body;
  for (;;) {
    const t = view.talk;
    const secs = `${((Date.now() - started) / 1000).toFixed(1)} s`;
    if (t.state === "thinking" && said !== "thinking") {
      out("thinking…");
      said = "thinking";
    }
    if (t.state === "approval" && said !== `approval ${t.approval}`) {
      // The hub's question: its headline, then the arguments as labelled lines (data).
      out(`? ${t.headline ?? t.text}  (${secs})`);
      for (const l of t.detail ?? []) out(`    ${l.label}: ${l.value}`);
      out("  answer: openshrimp say --yes | --no");
      return 0;
    }
    if (t.state === "error") {
      out(`! ${t.text}  (${secs})`);
      return 1;
    }
    if (t.state === "reply" && !view.busy) {
      out(`${t.text}  (${secs})`);
      if (t.awaits) out('  the shrimp waits for your answer: openshrimp say "…"');
      return 0;
    }
    if (t.state === "idle" && !view.busy && said) {
      out(`(the bubble closed without an answer)  (${secs})`);
      return 0;
    }
    if (Date.now() > deadline) {
      out("still thinking; stop it with openshrimp say --dismiss");
      return 1;
    }
    await Bun.sleep(250);
    const next = await call("");
    if (next.status !== 200) {
      err(next.body.error ?? `the hub answered ${next.status}`);
      return 1;
    }
    view = next.body;
  }
}

export async function brainCommand(
  action: string | undefined,
  o: { configDir: string; dataDir: string; port: number; lines?: number; out?: Out },
): Promise<number | null> {
  const out = o.out ?? console.log;
  const dir = join(o.dataDir, "brain");
  if (action === "log") {
    const entries = readBrainLog(dir, o.lines ?? 20);
    if (!entries.length) {
      out(`The brain log is empty (${join(dir, "log.jsonl")}).`);
      return 0;
    }
    for (const e of entries) out(formatEntry(e));
    return 0;
  }
  if (action === "status") {
    const roles = loadRoles(o.configDir);
    out(`config  ${roles.file}${roles.ok && !roles.exists ? "  (none: no brain)" : ""}`);
    if (!roles.ok) out(`  refused: ${roles.error}`);
    else
      for (const role of BRAIN_ROLES) {
        const c = roles.roles[role];
        out(`  ${role.padEnd(9)} ${c ? describeProvider(c, role) : "off"}`);
      }
    const session = readJson(join(dir, "assistant.json")) as {
      sessionId?: string;
      created?: string;
    } | null;
    out(
      `session ${session?.sessionId ? `${session.sessionId} (since ${session.created ?? "?"})` : "none kept"}`,
    );
    const handover = readHandover(dir);
    if (handover)
      out(
        `rotated ${handover.at}${handover.summary ? `, handed over: ${JSON.stringify(handover.summary)}` : `, no summary${handover.error ? ` (${handover.error})` : ""}`}`,
      );
    const log = join(dir, "log.jsonl");
    out(`log     ${log}${existsSync(log) ? "" : "  (empty)"}`);
    try {
      const res = await fetch(`http://127.0.0.1:${o.port}/health`, {
        signal: AbortSignal.timeout(1000),
      });
      const h = (await res.json()) as {
        brain?: Record<string, string>;
        talk?: string;
        selfStarted?: { lastHour: number; max: number };
      };
      const self = h.selfStarted
        ? `; turns it started itself in the last hour: ${h.selfStarted.lastHour} of ${h.selfStarted.max}`
        : "";
      out(
        `hub     on port ${o.port}: ${Object.entries(h.brain ?? {})
          .map(([r, s]) => `${r} ${s}`)
          .join(", ")}; talk ${h.talk ?? "?"}${self}`,
      );
    } catch {
      out(`hub     not running on port ${o.port}`);
    }
    return 0;
  }
  return null;
}

/** The default length `brain cheap` shortens to: about what the board's bubble holds. */
export const CHEAP_DEFAULT_LIMIT = 60;

/**
 * `openshrimp brain cheap "…"`: one job for the cheap role, run in this process (the CLI check
 * of #115; no caller in the hub yet). Starts the role's agent, runs the job, stops it.
 */
export async function cheapCommand(o: {
  configDir: string;
  dataDir: string;
  text: string;
  limit?: number;
  job?: string;
  out?: Out;
  err?: Out;
}): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const roles = loadRoles(o.configDir);
  if (!roles.ok) {
    err(roles.error);
    return 1;
  }
  const c = roles.roles.cheap;
  if (!c) {
    err(
      `no cheap role in ${roles.file}: add "cheap": {"acp": {"agent": "claude-code"}} (a small model, no tools)`,
    );
    return 1;
  }
  if ("api" in c) {
    err("the cheap role over a direct API is not built yet");
    return 1;
  }
  const brain = makeAcpBrain("cheap", c.acp, { dataDir: o.dataDir });
  try {
    const r = o.job
      ? await complete(brain, o.job, o.text)
      : await compress(brain, o.text, o.limit ?? CHEAP_DEFAULT_LIMIT);
    if (!r.ok) {
      err(`the cheap role failed: ${r.error} (${(r.ms / 1000).toFixed(1)} s)`);
      return 1;
    }
    out(r.text);
    out(
      r.skipped
        ? "  (it fits already: no job ran)"
        : `  (${describeProvider(c, "cheap")}, ${(r.ms / 1000).toFixed(1)} s, ${r.text.length} characters)`,
    );
    return 0;
  } finally {
    await brain.stop();
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
