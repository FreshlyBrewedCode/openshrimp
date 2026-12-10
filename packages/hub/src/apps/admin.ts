import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { APP_GRANTS, checkManifest, type AppGrant } from "@openshrimp/schema";
import type { Log } from "../hub.ts";
import { readSchedules } from "../schedule.ts";
import { AUTO_GRANTS, type AppRuntime } from "./runtime.ts";

/**
 * The CLI's side of the apps (`openshrimp app list / show / pause / resume / remove / approve`).
 *
 * - **Reading** goes straight to the data dir's files (the hub writes them atomically, so a
 *   reader sees the old document or the new one). No hub needed, nothing is written.
 * - **Changing** goes through the hub, so its memory and the files never disagree: the CLI drops
 *   a request file into `<data dir>/requests/`, a running hub picks it up within a second,
 *   applies it through the `AppRuntime` (the same code the MCP tools use) and writes the result
 *   next to it, which the CLI prints. With no hub running the request waits and is applied when
 *   the hub next starts with this data dir.
 */

export const REQUESTS_DIR = "requests";
export const REQUEST_OPS = ["pause", "resume", "remove", "approve", "revoke", "answer"] as const;
export type RequestOp = (typeof REQUEST_OPS)[number];
/** How often a running hub looks for requests (a readdir of a small directory). */
export const REQUEST_POLL_MS = 500;
/** Results nobody collected are removed after this long. */
const RESULT_TTL_MS = 60 * 60_000;

export interface AppRequest {
  op: RequestOp;
  id: string;
  /** `answer`: the person's answer to the app's open ask, and which tool (when it asks about several). */
  answer?: "yes" | "no";
  tool?: string;
}
export interface RequestResult {
  ok: boolean;
  message: string;
}

const REQUEST_FILE = /^(\d{13}-[0-9a-f]{8})\.json$/;
const RESULT_FILE = /^\d{13}-[0-9a-f]{8}\.result\.json$/;

/** CLI: queue a request; returns its name (to wait for the result). */
export function writeRequest(dataDir: string, req: AppRequest, now = Date.now()): string {
  const dir = join(dataDir, REQUESTS_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `${String(now).padStart(13, "0")}-${randomBytes(4).toString("hex")}`;
  writeAtomic(join(dir, `${name}.json`), req);
  return name;
}

/** CLI: wait for a running hub's answer; null when no hub took the request within `ms` (it stays queued). */
export async function waitForResult(
  dataDir: string,
  name: string,
  ms = 3000,
): Promise<RequestResult | null> {
  const file = join(dataDir, REQUESTS_DIR, `${name}.result.json`);
  const deadline = Date.now() + ms;
  for (;;) {
    if (existsSync(file)) {
      try {
        const r = JSON.parse(readFileSync(file, "utf8")) as RequestResult;
        rmSync(file, { force: true });
        return r;
      } catch {
        // Not there yet in full (it is renamed into place, so this is rare): try again.
      }
    }
    if (Date.now() > deadline) return null;
    await Bun.sleep(100);
  }
}

/** The requests waiting for a hub (the CLI shows them in `app list`). */
export function queuedRequests(dataDir: string): (AppRequest & { name: string })[] {
  const dir = join(dataDir, REQUESTS_DIR);
  if (!existsSync(dir)) return [];
  const out: (AppRequest & { name: string })[] = [];
  for (const f of readdirSync(dir).sort()) {
    const m = REQUEST_FILE.exec(f);
    if (!m) continue;
    const req = readJson(join(dir, f)) as AppRequest | undefined;
    if (req) out.push({ ...req, name: m[1]! });
  }
  return out;
}

/** Hub: apply every queued request, oldest first, and write each result. */
export async function applyRequests(dataDir: string, apps: AppRuntime, log: Log): Promise<void> {
  const dir = join(dataDir, REQUESTS_DIR);
  if (!existsSync(dir)) return;
  const now = Date.now();
  for (const f of readdirSync(dir).sort()) {
    const path = join(dir, f);
    // One file that cannot be handled (a directory, gone meanwhile) must not hold up the rest:
    // requests are taken oldest first, so it would block every later one, every half second.
    try {
      if (RESULT_FILE.test(f)) {
        if (now - statSync(path).mtimeMs > RESULT_TTL_MS) rmSync(path, { force: true });
        continue;
      }
      const m = REQUEST_FILE.exec(f);
      if (!m) continue;
      const req = readJson(path);
      rmSync(path, { force: true });
      const result = await apply(apps, req);
      log(`app request ${JSON.stringify(req)}: ${result.message}`);
      writeAtomic(join(dir, `${m[1]}.result.json`), result);
    } catch (e) {
      log(`app requests: ${f}: ${(e as Error).message}; set aside as ${f}.bad`);
      try {
        renameSync(path, `${path}.bad`);
      } catch {
        // Gone meanwhile (the CLI collected a result): nothing to set aside.
      }
    }
  }
}

async function apply(apps: AppRuntime, raw: unknown): Promise<RequestResult> {
  const req = raw as Partial<AppRequest> | undefined;
  if (!req || typeof req.id !== "string" || !REQUEST_OPS.includes(req.op as RequestOp))
    return { ok: false, message: `not a request the hub knows: ${JSON.stringify(raw)}` };
  const { op, id } = req as AppRequest;
  switch (op) {
    case "answer": {
      if (req.answer !== "yes" && req.answer !== "no")
        return { ok: false, message: "an answer is yes or no" };
      const r = apps.answer(
        id,
        req.answer === "yes",
        typeof req.tool === "string" ? req.tool : undefined,
      );
      return r.ok ? { ok: true, message: r.message } : { ok: false, message: r.error };
    }
    case "revoke": {
      const r = await apps.revoke(id);
      if (!r.ok) return { ok: false, message: r.error };
      return {
        ok: true,
        message: r.revoked.length
          ? `Took back from "${id}": ${r.revoked.join(", ")}. It waits until openshrimp app approve ${id}; its widgets show it.`
          : `"${id}" has nothing to take back (it only shows its own widgets, keeps its store and schedules itself).`,
      };
    }
    case "pause": {
      const r = await apps.pause(id);
      return r.ok ? { ok: true, message: `Paused "${id}".` } : { ok: false, message: r.error };
    }
    case "resume": {
      const r = await apps.resume(id);
      if (!r.ok) return { ok: false, message: r.error };
      const pending = apps.get(id)?.pending ?? [];
      return {
        ok: true,
        message: pending.length
          ? `Resumed "${id}"; it still waits for approval of ${pending.join(", ")} (openshrimp app approve ${id}).`
          : `Resumed "${id}".`,
      };
    }
    case "remove": {
      const r = await apps.remove(id);
      return r.ok ? { ok: true, message: `Removed "${id}".` } : { ok: false, message: r.error };
    }
    case "approve": {
      const r = await apps.approve(id);
      return r.ok
        ? {
            ok: true,
            message: `Approved "${id}": ${r.grants.join(", ") || "no grants"}.${apps.get(id)?.paused ? " It is paused; resume it to run it." : ""}`,
          }
        : { ok: false, message: r.error };
    }
  }
}

/** Hub: look for requests now and every `REQUEST_POLL_MS`; returns stop. */
export function watchRequests(dataDir: string, apps: AppRuntime, log: Log): () => void {
  let busy = false;
  let stopped = false;
  const tick = () => {
    if (busy || stopped) return;
    busy = true;
    applyRequests(dataDir, apps, log)
      .catch((e) => log(`app requests: ${(e as Error).message}`))
      .finally(() => {
        busy = false;
      });
  };
  tick();
  const timer = setInterval(tick, REQUEST_POLL_MS);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

// ---------- reading, for `app list` and `app show` ----------

/** A kept app as the files say. */
export interface KeptApp {
  id: string;
  version: number;
  versions: number[];
  manifest: {
    title?: string;
    description?: string;
    grants?: string[];
    actions?: Record<string, { description?: string; params?: Record<string, unknown> }>;
    triggers?: unknown[];
    loads?: unknown[];
  } & Record<string, unknown>;
  paused: boolean;
  builtIn: boolean;
  approved: string[];
  pending: string[];
  /** Widgets it shows: template and key. */
  showing: { template: string; key: string }[];
  schedules: {
    id: string;
    target: string;
    next: number;
    repeat?: string;
    every?: number;
    /** It gave up after its tries: when it was due, why; `parked`: it no longer fires. */
    missed?: { due: number; error: string; tries: number };
    parked?: boolean;
  }[];
  storeBytes: number;
  /** Its latest version no longer passes the static check: the hub keeps it but does not run it. */
  broken?: string[];
  /** Problems with its connections a person fixes (#139). */
  problems?: string[];
}

/** Every kept app in a data dir, by id. Unreadable apps are skipped. */
export function readApps(dataDir: string): KeptApp[] {
  const appsDir = join(dataDir, "apps");
  if (!existsSync(appsDir)) return [];
  const schedules = readSchedules(dataDir);
  const out: KeptApp[] = [];
  for (const id of readdirSync(appsDir).sort()) {
    const dir = join(appsDir, id);
    const versions = readdirSync(dir)
      .flatMap((f) => (/^\d+\.json$/.test(f) ? [Number(f.slice(0, -5))] : []))
      .sort((a, b) => a - b);
    let version = 0;
    let manifest: KeptApp["manifest"] | undefined;
    for (const v of [...versions].reverse()) {
      manifest = readJson(join(dir, `${v}.json`)) as KeptApp["manifest"] | undefined;
      if (manifest) {
        version = v;
        break;
      }
    }
    if (!manifest) {
      out.push({
        id,
        version: versions.at(-1) ?? 0,
        versions,
        manifest: {},
        paused: false,
        builtIn: false,
        approved: [],
        pending: [],
        showing: [],
        schedules: [],
        storeBytes: 0,
        broken: ["/: no version of the manifest can be read"],
      });
      continue;
    }
    const checked = checkManifest(manifest);
    const broken = checked.ok
      ? checked.manifest?.id === id
        ? undefined
        : [`/id: is "${String(checked.manifest?.id)}", but the app is "${id}"`]
      : checked.issues
          .filter((i) => i.severity === "error")
          .map((i) => `${i.path || "/"}: ${i.message}`);
    const record = (readJson(join(dataDir, "runtime", `${id}.json`)) ?? {}) as {
      paused?: boolean;
      approved?: string[];
      builtin?: number;
      showing?: Record<string, { template: string; key: string }>;
      problems?: Record<string, { text: string; fix: string }>;
    };
    const approved = new Set([
      ...(record.approved ?? []),
      ...(manifest.grants ?? []).filter((g) => AUTO_GRANTS.includes(g as AppGrant)),
    ]);
    const store = join(dataDir, "stores", `${id}.json`);
    out.push({
      id,
      version,
      versions,
      manifest,
      paused: record.paused ?? false,
      builtIn: record.builtin !== undefined,
      approved: [...approved].sort(),
      pending: (manifest.grants ?? []).filter((g) => !approved.has(g)),
      showing: Object.values(record.showing ?? {}).map(({ template, key }) => ({ template, key })),
      schedules: schedules
        .filter((e) => e.owner === `app:${id}`)
        .map(({ id: sid, target, next, repeat, every, missed, parked }) => ({
          id: sid,
          target,
          next,
          ...(repeat ? { repeat } : {}),
          ...(every !== undefined ? { every } : {}),
          ...(missed
            ? { missed: { due: missed.due, error: missed.error, tries: missed.tries } }
            : {}),
          ...(parked ? { parked } : {}),
        })),
      storeBytes: existsSync(store) ? statSync(store).size : 0,
      ...(broken ? { broken } : {}),
      ...(record.problems && Object.keys(record.problems).length
        ? {
            problems: Object.entries(record.problems).map(([c, p]) => `${c}: ${p.text} (${p.fix})`),
          }
        : {}),
    });
  }
  return out;
}

/** Known grants, for the CLI's words. */
export const isGrant = (g: string): g is AppGrant => (APP_GRANTS as readonly string[]).includes(g);

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function writeAtomic(path: string, value: unknown) {
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}
