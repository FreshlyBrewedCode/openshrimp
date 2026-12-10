import { join } from "node:path";
import { mcpGrant } from "@openshrimp/schema";
import {
  isGrant,
  queuedRequests,
  readApps,
  REQUESTS_DIR,
  waitForResult,
  writeRequest,
  type KeptApp,
  type RequestOp,
} from "./apps/admin.ts";
import { mcpGrantWords } from "./apps/mcp.ts";
import { grantWords as grantSentence } from "./apps/runtime.ts";
import { kindOf, readTools } from "./connections/tools.ts";

/**
 * `openshrimp app list | show <id> | pause <id> | resume <id> | remove <id> | approve <id>`.
 * Reading looks at the data dir's files; changes go to the hub as requests (apps/admin.ts), so a
 * running hub applies them within a second and one that is not running applies them at start.
 */

export const APP_USAGE =
  "usage: openshrimp app list | show <id> | pause <id> | resume <id> | remove <id> | approve <id> | revoke <id> | answer <id> yes|no [connection/tool]  [--data-dir <dir>]";

type Say = (line: string) => void;

export async function appCommand(
  action: string | undefined,
  id: string | undefined,
  dataDir: string,
  io: { say: Say; err: Say; waitMs?: number } = { say: console.log, err: console.error },
  rest: string[] = [],
): Promise<number> {
  const { say, err } = io;
  const apps = readApps(dataDir);
  // A connection's tool in words, from the tool list the hub keeps in the data dir.
  const grantWords = (gs: string[]) =>
    grantSentence(gs, (g) => {
      const p = mcpGrant(g)!;
      const t = readTools(dataDir, p.connection)?.tools.find((x) => x.name === p.tool);
      return mcpGrantWords(
        g,
        t ? { kind: kindOf(t), ...(t.title ? { title: t.title } : {}) } : undefined,
      );
    });
  if (action === "list" && !id) {
    if (apps.length === 0)
      say(
        `No apps kept in ${dataDir}. The hub installs Reminders the first time it starts with this data dir.`,
      );
    for (const a of apps) {
      const missed = a.schedules.filter((s) => s.missed).length;
      say(
        `${a.id}  ${a.manifest.title ?? ""}${a.builtIn ? " (built in)" : ""}  v${a.version}  ${stateOf(a)}  ${a.schedules.length} schedule${a.schedules.length === 1 ? "" : "s"}, ${a.showing.length} on screen${missed ? `, ${missed} missed firing${missed === 1 ? "" : "s"} (app show ${a.id})` : ""}`,
      );
      if (a.broken)
        say(
          `  broken: ${a.broken.slice(0, 3).join("; ")}${a.builtIn ? " (a bug in the hub)" : " (repair it with app_edit)"}`,
        );
      say(`  may ${grantWords(grantsOf(a.approved))}`);
      for (const p of a.problems ?? []) say(`  problem: ${p}`);
      const actions = Object.keys(a.manifest.actions ?? {});
      if (actions.length) say(`  actions: ${actions.join(", ")}`);
    }
    for (const q of queuedRequests(dataDir))
      say(`queued for the hub (applied when it starts): ${q.op} ${q.id}`);
    return 0;
  }
  if (action === "show" && id) {
    const a = apps.find((x) => x.id === id);
    if (!a) return unknown(id, apps, err);
    const m = a.manifest;
    say(
      `${a.id}: ${m.title ?? ""}${a.builtIn ? " (built in)" : ""}, version ${a.version} (kept: ${a.versions.join(", ")})`,
    );
    if (m.description) say(`  ${m.description}`);
    say(`  state      ${stateOf(a)}`);
    for (const e of a.broken ?? []) say(`  broken     ${e}`);
    for (const p of a.problems ?? []) say(`  problem    ${p}`);
    say(
      `  may        ${grantWords(grantsOf(a.approved))} (grants: ${a.approved.join(", ") || "none"})`,
    );
    if (a.pending.length)
      say(`  waiting    to ${grantWords(grantsOf(a.pending))}: openshrimp app approve ${a.id}`);
    for (const [name, act] of Object.entries(m.actions ?? {}))
      say(
        `  action     ${name}(${Object.entries(act.params ?? {})
          .map(([k, p]) => `${k}${(p as { optional?: boolean }).optional ? "?" : ""}`)
          .join(", ")}): ${act.description ?? ""}`,
      );
    for (const t of (m.triggers ?? []) as Record<string, unknown>[])
      say(
        `  trigger    ${String(t.run)} ${t.every !== undefined ? `every ${String(t.every)}` : `at ${String(t.at)}${t.repeat ? ` ${String(t.repeat)}` : ""}`}`,
      );
    for (const s of a.schedules)
      say(
        s.parked
          ? `  schedule   ${s.id} → ${s.target} parked: it no longer fires until the app is changed`
          : `  schedule   ${s.id} → ${s.target} next ${localTime(s.next)}${s.repeat ? ` (${s.repeat})` : ""}${s.every !== undefined ? ` (every ${s.every} s)` : ""}`,
      );
    for (const s of a.schedules)
      if (s.missed)
        say(
          `  missed     ${s.id} → ${s.target} due ${localTime(s.missed.due)}: failed ${s.missed.tries} times: ${s.missed.error}`,
        );
    for (const w of a.showing) say(`  on screen  ${w.template} ${w.key}`);
    say(`  store      ${a.storeBytes} bytes (${join(dataDir, "stores", `${a.id}.json`)})`);
    say(`  versions   ${join(dataDir, "apps", a.id)}`);
    return 0;
  }
  const ops: RequestOp[] = ["pause", "resume", "remove", "approve", "revoke", "answer"];
  if (ops.includes(action as RequestOp) && id) {
    const op = action as RequestOp;
    const a = apps.find((x) => x.id === id);
    if (!a) return unknown(id, apps, err);
    const [answer, tool] = rest;
    if (op === "answer" && answer !== "yes" && answer !== "no") {
      err(APP_USAGE);
      return 1;
    }
    if (op === "remove" && a.builtIn) {
      err(
        `"${id}" is built into the hub: it can be paused (openshrimp app pause ${id}), not removed.`,
      );
      return 1;
    }
    if (op === "approve")
      say(`Approving "${id}": it may ${grantWords(grantsOf(a.manifest.grants ?? []))}.`);
    const name = writeRequest(dataDir, {
      op,
      id,
      ...(op === "answer" ? { answer: answer as "yes" | "no", ...(tool ? { tool } : {}) } : {}),
    });
    const r = await waitForResult(dataDir, name, io.waitMs ?? 3000);
    if (!r) {
      say(
        `No hub on ${dataDir} answered within ${Math.round((io.waitMs ?? 3000) / 1000)} s: the request is queued and the hub applies it when it starts (${join(dataDir, REQUESTS_DIR, `${name}.json`)}).`,
      );
      return 0;
    }
    (r.ok ? say : err)(r.message);
    return r.ok ? 0 : 1;
  }
  err(APP_USAGE);
  return 1;
}

function stateOf(a: KeptApp): string {
  if (a.broken) return "broken";
  if (a.paused) return "paused";
  if (a.pending.length) return `waiting for approval (${a.pending.join(", ")})`;
  return "running";
}

const grantsOf = (gs: string[]): string[] => gs.filter((g) => isGrant(g) || mcpGrant(g));

function unknown(id: string, apps: KeptApp[], err: Say): number {
  err(`There is no app "${id}" (kept: ${apps.map((a) => a.id).join(", ") || "none"}).`);
  return 1;
}

/** Epoch ms as local "2026-12-07 19:00". */
function localTime(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
