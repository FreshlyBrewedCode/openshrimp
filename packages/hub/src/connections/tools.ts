import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../secrets/document.ts";
import type { HomeCapabilities, HomeKind } from "../home/plugin.ts";
import type { Connection, ToolSetting } from "./store.ts";

/**
 * A connection's tool list, as its server last gave it, kept in the data dir
 * (`<data>/connections/<name>.json`): what the brain's `connection_call` names and
 * `connection_tools` describes without reaching the server for every session. Refreshed when
 * older than `TOOLS_TTL_MS` on use, when a tool name is unknown, and by `connection tools`.
 *
 * Each tool is **read** or **changes things** by the server's own annotation (`readOnlyHint`);
 * a tool without it counts as changing things.
 */
export const TOOLS_TTL_MS = 60 * 60_000;

export interface ToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  /** The server's `readOnlyHint`: true only when it says so. */
  readOnly: boolean;
  /** The server's `destructiveHint` (for the question's wording), when it says so. */
  destructive?: boolean;
  /** A Home entity's tool: its kind and name. Set by the Home plugin only, never from a server. */
  entity?: { kind: HomeKind; name: string; id?: string; capabilities?: HomeCapabilities };
}

export interface ToolsCache {
  /** When the list was fetched (ms). */
  fetched: number;
  tools: ToolInfo[];
  /** The last problem reaching the server, for `connection list` (cleared by a success). */
  problem?: { at: number; text: string };
}

export const toolsDir = (dataDir: string) => join(dataDir, "connections");
const cacheFile = (dataDir: string, name: string) => join(toolsDir(dataDir), `${name}.json`);

export function readTools(dataDir: string, name: string): ToolsCache | null {
  try {
    const c = JSON.parse(readFileSync(cacheFile(dataDir, name), "utf8")) as ToolsCache;
    if (!Array.isArray(c.tools) || typeof c.fetched !== "number") return null;
    // Kept by a hub that knew lights only (#395): `light` was the name.
    for (const t of c.tools as (ToolInfo & { light?: unknown })[])
      if (typeof t.light === "string" && !t.entity) t.entity = { kind: "light", name: t.light };
    return c;
  } catch {
    return null;
  }
}

export function writeTools(dataDir: string, name: string, cache: ToolsCache) {
  mkdirSync(toolsDir(dataDir), { recursive: true, mode: 0o700 });
  writeAtomic(cacheFile(dataDir, name), `${JSON.stringify(cache)}\n`);
}

export function removeTools(dataDir: string, name: string) {
  rmSync(cacheFile(dataDir, name), { force: true });
}

/** A tool from a server's `tools/list` as the hub keeps it. */
export function toolInfo(t: {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
}): ToolInfo {
  return {
    name: t.name,
    ...(t.title || t.annotations?.title ? { title: t.title ?? t.annotations?.title } : {}),
    ...(t.description ? { description: t.description } : {}),
    inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object" },
    readOnly: t.annotations?.readOnlyHint === true,
    ...(t.annotations?.destructiveHint !== undefined
      ? { destructive: t.annotations.destructiveHint }
      : {}),
  };
}

/** `read` or `changes` (the words people see: "read", "changes things"). */
export const kindOf = (t: Pick<ToolInfo, "readOnly">) => (t.readOnly ? "read" : "changes");
export const KIND_WORDS = { read: "read", changes: "changes things" } as const;

/** The default for a tool the hub sees for the first time: reading runs, changing asks. */
export const defaultSetting = (t: Pick<ToolInfo, "readOnly">): ToolSetting =>
  t.readOnly ? "runs" : "asks";

/**
 * Give every tool seen for the first time its default setting, in the connection (to be
 * written to the file). A setting, once there, stays: a server that later calls a tool
 * read-only does not loosen it (annotations are hints from the server, not promises). Returns
 * the names that were new.
 */
export function settleTools(c: Connection, tools: readonly ToolInfo[]): string[] {
  const added: string[] = [];
  for (const t of tools)
    if (!(t.name in c.tools)) {
      c.tools[t.name] = defaultSetting(t);
      added.push(t.name);
    }
  return added;
}

/** A tool's setting: the file's, else the default by its kind (a tool not settled yet). */
export const settingOf = (c: Connection, t: Pick<ToolInfo, "name" | "readOnly">): ToolSetting =>
  c.tools[t.name] ?? defaultSetting(t);
