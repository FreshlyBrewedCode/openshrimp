import type { Brain } from "./brain.ts";

/**
 * The cheap role (ADR 0012, #115): one-off text jobs that must be quick and small (compress a
 * text to fit the bubble, rephrase, a headline), behind the same `Brain` interface as the
 * assistant, so a direct API can take its place later.
 *
 * Today it is Claude Code over ACP with a small model (`haiku` by default), **no tools at all**
 * (`tools: "none"`, no MCP server) and a **fresh session for every job**: a job never sees the
 * one before, and the context never grows. The process stays warm between jobs. Measured on
 * 2026-12-09 against one reused session: see docs/agents/hub.md ("The cheap role").
 *
 * No caller in the hub uses it yet; `openshrimp brain cheap "…"` runs one job from the terminal.
 */

/** The cheap role's instructions (they replace the harness's system prompt). */
export const CHEAP_INSTRUCTIONS =
  "You do one small text job for a program. Answer with the result only: no preface, no quotes, no markdown, no questions. Keep the language of the text.";

/** A job that takes longer than this is cancelled. */
export const CHEAP_TIMEOUT_MS = 60_000;

export type CheapResult =
  | { ok: true; text: string; ms: number }
  | { ok: false; error: string; ms: number };

/** One job: `instructions` say what to do with `text`; the result is the model's plain text. */
export async function complete(
  brain: Brain,
  instructions: string,
  text: string,
  timeoutMs = CHEAP_TIMEOUT_MS,
): Promise<CheapResult> {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  let out = "";
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void brain.cancel();
  }, timeoutMs);
  try {
    for await (const e of brain.send(`${instructions.trim()}\n\n<text>\n${text}\n</text>`)) {
      if (e.type === "text") out += e.text;
      else if (e.type === "approval") brain.answerApproval(e.id, false);
      else if (e.type === "end") {
        if (timedOut)
          return {
            ok: false,
            error: `no result within ${Math.round(timeoutMs / 1000)} s`,
            ms: ms(),
          };
        if (e.reason !== "end_turn")
          return { ok: false, error: `${e.reason}${e.message ? `: ${e.message}` : ""}`, ms: ms() };
      }
    }
  } finally {
    clearTimeout(timer);
  }
  const result = out.trim();
  return result
    ? { ok: true, text: result, ms: ms() }
    : { ok: false, error: "no text came back", ms: ms() };
}

/**
 * Shorten `text` to at most `limit` characters, keeping its meaning and language. A text that
 * fits already is returned as it is (no job); a result that is still too long is cut.
 */
export async function compress(brain: Brain, text: string, limit: number): Promise<CheapResult> {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return { ok: true, text: clean, ms: 0 };
  const r = await complete(
    brain,
    `Shorten this text to at most ${limit} characters. Keep what matters most and its language; plain words, no abbreviations a listener would trip over.`,
    clean,
  );
  if (!r.ok) return r;
  const one = r.text.replace(/\s+/g, " ").trim();
  return { ...r, text: one.length > limit ? `${one.slice(0, limit - 1)}…` : one };
}
