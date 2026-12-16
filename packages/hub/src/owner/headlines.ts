import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HeadlineSource, HeadlinesState } from "@openshrimp/protocol";
import type { Brains } from "../brain/index.ts";
import { parseRoles, ROLES_FILE, STYLE_MAX, type LoadedRoles } from "../brain/roles.ts";
import { headlineSource } from "../headlines.ts";
import { cleanText } from "../agents.ts";
import { RolesReadOnly, writeRolesFile } from "../brain/roles-file.ts";
import { withLock } from "../secrets/document.ts";
import { siteOf } from "./state.ts";

/**
 * Agent headlines from the phone (#213): where they come from (`agentHeadlineSource`) and the
 * owner's style words (`agentHeadlineStyle`), as `brain.json` keeps them. The words for each
 * source say what it sends and where, as docs/agents/claude-code.md ("Privacy") does.
 */

/** Where the cheap model's text goes, in the phone's words; null: no model writes headlines. */
function whereTo(roles: Extract<LoadedRoles, { ok: true }>): string | null {
  const cheap = roles.roles.cheap;
  if (!cheap || roles.agentHeadlines === false) return null;
  return "acp" in cheap
    ? "to Claude Code on your hub's computer, over its own login (so to that login's provider)"
    : `to your cheap model's API at ${siteOf(cheap.api.baseUrl) || "its address"}`;
}

/** The `headlines` part of the settings topic. */
export function headlinesState(roles: LoadedRoles): HeadlinesState {
  const ok = roles.ok ? roles : null;
  const where = ok ? whereTo(ok) : null;
  const source: HeadlineSource = ok ? headlineSource(ok) : "prompt";
  const sources: HeadlinesState["sources"] = [
    {
      id: "off",
      label: "Off",
      words:
        "Nothing of your prompt leaves the session, not even its first line. A session's own title, a headline command's line and Claude's questions still show; a long title still goes to the cheap model to be shortened.",
    },
    {
      id: "first-line",
      label: "First line",
      words: where
        ? `Only the headline leaves the session: its title or your prompt's first line, at most 40 characters. A longer one than 28 goes ${where} to be shortened.`
        : "Only the headline leaves the session: its title or your prompt's first line, at most 40 characters.",
    },
    {
      id: "prompt",
      label: "Whole prompt",
      words: where
        ? `Your whole prompt, up to 8,000 characters, goes ${where}, which writes the headline from it. Your hub uses it for that and keeps it nowhere.`
        : "With a cheap model, your whole prompt would go to it for the headline. With none, only the first line leaves the session.",
    },
  ];
  return {
    source,
    isDefault: !ok?.agentHeadlineSource,
    style: ok?.agentHeadlineStyle ?? "",
    styleMax: STYLE_MAX,
    sources,
    ...(ok && !where
      ? {
          note:
            ok.agentHeadlines === false
              ? "Headlines from the cheap model are off in brain.json, so nothing goes to a model."
              : "No cheap model is set up, so no model writes headlines: they show as they come.",
        }
      : {}),
    ...(!roles.ok
      ? {
          problem:
            "Your hub started with a brain.json it couldn't read. Once it is fixed there, what you change here applies when your hub starts again.",
        }
      : {}),
  };
}

export type SetHeadlinesResult =
  | { ok: true; source: HeadlineSource; style: string; applies: "now" | "restart" }
  | { ok: false; code: "invalid" | "unavailable" | "refused"; message: string; fix: string };

/** How much of the prompt each source sends: off < the first line < the whole prompt. */
export const SENDS: Record<HeadlineSource, number> = { off: 0, "first-line": 1, prompt: 2 };

/**
 * The style as it is kept: cleaned as a report's text is (`cleanText`: no control, invisible or
 * direction characters), on one line.
 */
export const cleanStyle = (s: string) => cleanText(s).replace(/\s+/g, " ").trim();

/**
 * Change `agentHeadlineSource` and/or `agentHeadlineStyle` in `brain.json`: under its lock, the
 * file as it is on disk (edited by hand, perhaps) with every other field kept as it stands,
 * checked with the same rules as at start, written atomically. A broken file is refused, never
 * replaced. The running hub takes the change at once (its headlines read it at each job and
 * each `GET /api/agents`); a hub that started with a broken file takes it at its next start.
 */
export async function setHeadlines(
  configDir: string,
  brains: Brains,
  patch: { source?: HeadlineSource; style?: string },
  /** The phone's trust (`device trust <name>`): a phone set to off may send less, not more. */
  who: { name: string; trusted: boolean } = { name: "", trusted: true },
): Promise<SetHeadlinesResult> {
  const file = join(configDir, ROLES_FILE);
  const broken = (message: string): SetHeadlinesResult => ({
    ok: false,
    code: "unavailable",
    message,
    fix: "brain.json on your hub can't be read. Fix it there, then try again.",
  });
  return withLock(file, async (): Promise<SetHeadlinesResult> => {
    let raw: Record<string, unknown> = {};
    if (existsSync(file)) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(file, "utf8"));
      } catch (e) {
        return broken(`${ROLES_FILE} is not JSON: ${(e as Error).message}`);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return broken(`${ROLES_FILE} is not an object`);
      raw = parsed as Record<string, unknown>;
    }
    const before = parseRoles(raw, file);
    if (!before.ok) return broken(before.error);
    // ADR 0014: a phone set to not trusted may tighten, not loosen. More of the prompt to a model
    // is loosening; the style is neither.
    if (
      patch.source !== undefined &&
      !who.trusted &&
      SENDS[patch.source] > SENDS[headlineSource(before)]
    )
      return {
        ok: false,
        code: "refused",
        message: `${who.name} is not trusted for loosening`,
        fix: `This phone is set to not trusted for loosening, so it can send less of your prompt, not more (openshrimp device trust ${who.name} on).`,
      };
    const next: Record<string, unknown> = { ...raw };
    if (patch.source !== undefined) next.agentHeadlineSource = patch.source;
    if (patch.style !== undefined) {
      const style = cleanStyle(patch.style);
      if (style) next.agentHeadlineStyle = style;
      else delete next.agentHeadlineStyle;
    }
    const checked = parseRoles(next, file);
    if (!checked.ok)
      return {
        ok: false,
        code: "invalid",
        message: checked.error,
        fix: `Keep the style to ${STYLE_MAX} characters.`,
      };
    try {
      writeRolesFile(file, `${JSON.stringify(next, null, 2)}\n`);
    } catch (e) {
      if (!(e instanceof RolesReadOnly)) throw e;
      return { ok: false, code: "unavailable", message: "brain.json is read-only", fix: e.message };
    }
    const applies = brains.headlinesChanged(checked);
    return {
      ok: true,
      source: headlineSource(checked),
      style: checked.agentHeadlineStyle ?? "",
      applies,
    };
  });
}
