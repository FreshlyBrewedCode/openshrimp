import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ReleaseChannel, ReleaseKey, UpdatesState } from "@openshrimp/protocol";
import { SAY_KEY_FILE } from "../server.ts";
import type { HubVersion } from "../version.ts";
import {
  available,
  CHANNEL_WORDS,
  hubPidState,
  ReleaseChecks,
  SettingsError,
  type CheckResult,
} from "./checks.ts";
import { FETCH_TIMEOUT_MS, type FetchPolicy } from "./fetch-verify.ts";
import { BUILT_IN_RELEASE_KEYS, trustedKeys, type ReleaseKeyLists } from "./release-keys.ts";
import { dirSource, findRelease, urlSource, verifyReleaseDir } from "./releases.ts";
import type { SettingsPatch } from "./settings.ts";
import { readPatch, UPDATES_PATH } from "./updates-api.ts";

/**
 * `openshrimp update …` (epic #227, task H; docs/agents/hub.md, "Updates"):
 *
 *   update status                      what this hub runs, the channel, the daily check, what was found
 *   update check                       look for a release now
 *   update channel [stable|prerelease] the channel (without one: which, and what each means)
 *   update settings [--check on|off] [--at hh:mm|default] [--automatic on|off]
 *   update install [version]           the system update: the hub first, then every shrimp
 *   update later [version]             the question waits until tomorrow
 *   update cancel                      stop the system update (the shrimps not started yet)
 *   update verify-dir <dir> [--key <public key>]…
 *                                      check a folder holding a release's files, as a hub would
 *   update check --dev --from <dir|url> --key <public key> [--channel stable|prerelease]
 *                                      development: try a release from a folder or an address
 *
 * With a hub running on this data dir the commands go to it over loopback with its local key
 * (as `device update` does): the hub that keeps the state is the one that checks and changes
 * it. Without one, they read and write the same files themselves: `status`, and `channel` or
 * `settings` without a change, only read (a broken file is left as it is); a change writes the
 * settings file only; `check` writes the state. **One writer:** a hub that runs on this state dir
 * (`updates/hub.pid`: a live process that is that hub; checks.ts `hubPidState`) but does not
 * answer on the port asked, or not in time, is never written
 * beside: `check` and the changes refuse, and say how to reach it. Times are local.
 *
 * **`--dev --from … --key …` never touches the hub's settings or state:** it runs `findRelease`
 * alone, in memory, with the one key given and nothing seen before; it reads no settings, writes
 * no state, reaches no running hub, and refuses `--config-dir` and `--data-dir`. Every other
 * `update` command refuses `--from` and `--key` (but `verify-dir`, which only reads the folder it
 * is given), and so does every command that is not `update`, `serve` first (cli.ts). So a key given on the command line never reaches the
 * checks a hub runs.
 */

export const UPDATE_HELP = `  update status                  This hub's version, its channel, the daily check and what it
                                 found last
  update check                   Look for a release now (once a minute at most). A checkout or a
                                 Nix build is told "update it your way"; nothing is installed
  update channel [stable|prerelease]
                                 Which releases this hub follows (stable, the default; prerelease:
                                 what the main branch ships, checked only to come from this
                                 repository's CI). Without one: the channel and what each means
  update settings [--check on|off] [--at <hh:mm>|default] [--automatic on|off]
                                 The daily check (on by default: one call to GitHub's public API a
                                 day, no account) and its time; automatic updates (off: on, the
                                 daily check installs a newer release without asking)
  update install [version]       The system update, with one Yes: the hub first (it restarts into
                                 the new release and must prove itself), then every shrimp, one
                                 after another. A release install of the hub only; the running hub
                                 does it
  update later [version]         Not now: asked again tomorrow
  update cancel                  Stop the system update: the shrimps not started yet stay as they
                                 are
  update verify-dir <dir> [--key <public key hex>]
                                 Check a folder holding a release's files as a hub would: the
                                 index's signature, every file's size and SHA-256, the firmware
                                 manifests (the release workflow's dry run)
  update check --dev --from <dir|url> --key <public key hex> [--channel stable|prerelease]
                                 Development: check a release in a folder or at an address with
                                 a key of your own, in memory: no setting or state is read or kept
`;

export const UPDATE_USAGE =
  "usage: openshrimp update status | check | channel [stable|prerelease] | settings [--check on|off] [--at <hh:mm>|default] [--automatic on|off] | install [version] | later [version] | cancel | verify-dir <dir> [--key <hex>] | check --dev --from <dir|url> --key <hex>";

type Out = (line: string) => void;

/** One call to the running hub's update API (status 0: no hub answered). */
export type UpdatesCaller = (
  path: string,
  init: RequestInit,
) => Promise<{ status: number; body: Record<string, unknown> }>;

/**
 * How long the CLI waits for the running hub. A check may make three requests to GitHub in a
 * row, each up to the hub's own time-out (`FETCH_TIMEOUT_MS`), so `check` waits longer than all
 * of them; the rest answer from memory. Past it, a hub that accepted the connection and never
 * answered counts as not answering (and the CLI then refuses to write beside it).
 */
export const HUB_CHECK_TIMEOUT_MS = 4 * FETCH_TIMEOUT_MS;
export const HUB_CALL_TIMEOUT_MS = FETCH_TIMEOUT_MS / 2;

/** The running hub on this data dir, or null when none runs there (its local key is missing). */
export function runningHub(
  port: number,
  dataDir: string,
  o: { timeoutMs?: (path: string) => number } = {},
): UpdatesCaller | null {
  const keyFile = join(dataDir, "brain", SAY_KEY_FILE);
  if (!existsSync(keyFile)) return null;
  const key = readFileSync(keyFile, "utf8").trim();
  const timeout =
    o.timeoutMs ??
    ((path: string) => (path === "/check" ? HUB_CHECK_TIMEOUT_MS : HUB_CALL_TIMEOUT_MS));
  return async (path, init) => {
    const ms = timeout(path);
    try {
      const res = await fetch(`http://127.0.0.1:${port}${UPDATES_PATH}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
        },
        signal: AbortSignal.timeout(ms),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    } catch (e) {
      const name = (e as Error).name;
      return {
        status: 0,
        body: {
          error:
            name === "TimeoutError" || name === "AbortError"
              ? `no answer in ${ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`}`
              : (e as Error).message,
        },
      };
    }
  };
}

export interface UpdateCommandOptions {
  configDir: string;
  stateDir: string;
  hubId: () => Uint8Array;
  version: HubVersion;
  /** The running hub, if one runs on this data dir. */
  hub: UpdatesCaller | null;
  flags: {
    dev?: boolean;
    from?: string;
    key?: string[];
    check?: string;
    at?: string;
    automatic?: string;
    channel?: string;
    /** `--config-dir` or `--data-dir` was given (refused with `--dev --from`). */
    dirsGiven?: boolean;
  };
  /** Tests: the fetch for the dev check from an address. */
  fetch?: FetchPolicy["fetch"];
  /** The release keys trusted (default: the ones built in; tests give their own). */
  keys?: ReleaseKeyLists;
  out?: Out;
  err?: Out;
}

/**
 * A time as the hub's local time, said so: the daily check's time is the hub's, so `next` and the
 * other times are shown in the hub's zone (`zone`), not this command line's (which may run with
 * another `TZ`). Without a zone (an older hub, or read from the files here): this machine's.
 */
export function whenIn(ms: number, zone?: string): string {
  const d = new Date(ms);
  let parts: Record<string, string> | null = null;
  if (zone)
    try {
      parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", {
          timeZone: zone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        })
          .formatToParts(d)
          .map((p) => [p.type, p.value]),
      );
    } catch {
      parts = null;
    }
  if (parts)
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} the hub's time`;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} local time`;
}

/** A public key in hex (64 characters), or null. */
export function parseKey(hex: string): Uint8Array | null {
  const t = hex.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(t) ? new Uint8Array(Buffer.from(t, "hex")) : null;
}

/** `update status` in lines. */
export function statusLines(s: UpdatesState): string[] {
  const when = (ms: number) => whenIn(ms, s.zone);
  const kind = s.current.kind;
  const channel = s.settings.channel === "stable" ? "stable" : "pre-release";
  const lines = [`openshrimp ${s.current.version} (${kind}), on the ${channel} channel`];
  lines.push(
    s.settings.check
      ? `Daily check: on, at ${s.settings.at} ${s.zone ? `the hub's time (${s.zone})` : "local time"}${s.settings.atDefault ? " (the default: 04:00 and this hub's own minutes)" : ""}${s.next !== null ? `; next ${when(s.next)}` : ""}`
      : "Daily check: off (openshrimp update settings --check on)",
  );
  lines.push(
    `Automatic updates: ${s.settings.automatic ? `on${s.installs ? "" : " (this hub does not update itself: it runs nothing)"}` : "off"}`,
  );
  if (s.last) lines.push(`Last check: ${when(s.last.at)}: ${s.last.text}`);
  else lines.push("Last check: none yet");
  if (s.available) lines.push(`Available: ${s.available.version} (${s.available.channel})`);
  if (s.hubUpdate)
    lines.push(
      `Last hub update: ${s.hubUpdate.at !== null ? `${when(s.hubUpdate.at)}: ` : ""}${s.hubUpdate.text}`,
    );
  const sys = s.system;
  if (sys?.run) {
    const r = sys.run;
    lines.push(
      `${r.ended === null ? "System update" : "Last system update"}: ${r.version} (${r.by === "automatic" ? "automatic" : r.who}), ${r.ended === null ? r.phase : `${r.phase} ${when(r.ended)}`}: ${r.text}`,
    );
    for (const x of r.shrimps) lines.push(`  ${x.name}: ${x.step} (${x.text})`);
  }
  if (sys?.later)
    lines.push(`Later: ${sys.later.version} is asked about again after ${when(sys.later.until)}`);
  if (sys?.question) lines.push(`${sys.question.text} (openshrimp update install)`);
  if (sys?.held) lines.push(`Held back: ${sys.held.text}`);
  if (sys?.rest) lines.push(sys.rest.text);
  lines.push(s.summary);
  return lines;
}

export async function updateCommand(
  action: string | undefined,
  args: string[],
  o: UpdateCommandOptions,
): Promise<number | null> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const f = o.flags;
  const devCheck = action === "check" && f.dev === true;
  const keyAllowed = devCheck || action === "verify-dir";
  if (!keyAllowed && (f.from !== undefined || (f.key ?? []).length > 0)) {
    err(
      "--from and --key are for update check --dev (a release of your own, tried in memory) and --key for update verify-dir: never for the hub's own checks",
    );
    return 2;
  }
  if (action === "verify-dir" && args.length === 1)
    return verifyDir(args[0]!, f.key ?? [], o.keys ?? BUILT_IN_RELEASE_KEYS, out, err);
  if (devCheck && args.length === 0) {
    if (f.dirsGiven) {
      err(
        "update check --dev reads no settings and keeps no state: leave out --config-dir and --data-dir",
      );
      return 2;
    }
    return devCheckCommand(o, out, err);
  }
  if (f.dev) {
    err("--dev is for update check --dev --from <dir|url> --key <public key>");
    return 2;
  }
  /** These files, read here (`all`: only read; `state`: the settings may be written). */
  const local = (readOnly?: "all" | "state") =>
    new ReleaseChecks({
      configDir: o.configDir,
      stateDir: o.stateDir,
      hubId: o.hubId(),
      version: o.version,
      clock: { now: () => Date.now(), later: () => () => {} },
      log: () => {},
      scheduler: null,
      ...(o.keys ? { keys: o.keys } : {}),
      ...(readOnly ? { readOnly } : {}),
    });

  if (action === "status" && args.length === 0) {
    let state: UpdatesState;
    const r = o.hub ? await o.hub("", { method: "GET" }) : null;
    if (r?.status === 200) state = r.body as unknown as UpdatesState;
    else {
      // Read here: the times are this machine's, so they are said as local time.
      const { zone: _zone, ...here } = local("all").state();
      state = here;
      if (r)
        err(`(the hub did not answer: ${String(r.body.error ?? r.status)}; read from the files)`);
    }
    for (const l of statusLines(state)) out(l);
    return 0;
  }

  if (action === "check" && args.length === 0) {
    let res: CheckResult;
    const r = o.hub ? await o.hub("/check", { method: "POST" }) : null;
    if (r?.status === 200) res = r.body as unknown as CheckResult;
    else {
      if (notHere(r, o, err)) return 1;
      res = await local().check("openshrimp update check");
    }
    (res.ok ? out : err)(res.text);
    return res.ok ? 0 : 1;
  }

  if ((action === "install" || action === "later") && args.length <= 1) {
    if (!o.hub) {
      err(
        "No hub runs on this data dir: the system update runs in the hub (a release install under its launcher). Start it, then ask again.",
      );
      return 1;
    }
    const body = args.length ? JSON.stringify({ version: args[0] }) : "";
    const r = await o.hub(`/${action}`, { method: "POST", body });
    if (r.status === 200) {
      out(String(r.body.text));
      return 0;
    }
    err(r.status === 0 ? `The hub did not answer: ${String(r.body.error)}` : String(r.body.error));
    return 1;
  }

  if (action === "cancel" && args.length === 0) {
    if (!o.hub) {
      err("No hub runs on this data dir: no update runs.");
      return 1;
    }
    const r = await o.hub("/cancel", { method: "POST" });
    (r.status === 200 ? out : err)(String(r.status === 200 ? r.body.text : r.body.error));
    return r.status === 200 ? 0 : 1;
  }

  if (action === "channel" && args.length <= 1) {
    if (args.length === 0) {
      const s = local("all").settings();
      out(`This hub follows the ${s.channel === "stable" ? "stable" : "pre-release"} channel.`);
      for (const c of ["stable", "prerelease"] as const) out(`  ${c}: ${CHANNEL_WORDS[c]}`);
      return 0;
    }
    const channel = args[0]!;
    if (channel !== "stable" && channel !== "prerelease") {
      err(`"${channel}" is not stable or prerelease`);
      return 2;
    }
    return change({ channel: channel as ReleaseChannel }, o, local, out, err);
  }

  if (action === "settings" && args.length === 0) {
    const onOff = (flag: string, v: string | undefined): boolean | undefined | string => {
      if (v === undefined) return undefined;
      if (v === "on" || v === "off") return v === "on";
      return `${flag} is on or off, not "${v}"`;
    };
    const check = onOff("--check", f.check);
    const automatic = onOff("--automatic", f.automatic);
    for (const v of [check, automatic])
      if (typeof v === "string") {
        err(v);
        return 2;
      }
    const body: Record<string, unknown> = {};
    if (check !== undefined) body.check = check;
    if (automatic !== undefined) body.automatic = automatic;
    if (f.at !== undefined) body.at = f.at === "default" ? null : f.at;
    if (f.channel !== undefined) body.channel = f.channel;
    if (Object.keys(body).length === 0) {
      const s = local("all").state().settings;
      out(
        `check ${s.check ? "on" : "off"}, at ${s.at}${s.atDefault ? " (default)" : ""}, channel ${s.channel}, automatic ${s.automatic ? "on" : "off"}`,
      );
      return 0;
    }
    const patch = readPatch(body);
    if (typeof patch === "string") {
      err(patch);
      return 2;
    }
    return change(patch, o, local, out, err);
  }
  return null;
}

/**
 * Whether the update state belongs to a hub that is not answering here (it answered with an
 * error, or one runs on this state dir but not on the port asked): then this command refuses,
 * and says how to reach it. One writer of `state.json`, never two.
 */
function notHere(
  r: { status: number; body: Record<string, unknown> } | null,
  o: UpdateCommandOptions,
  err: Out,
): boolean {
  if (r && r.status !== 0) {
    err(`The hub answered: ${String(r.body.error ?? r.status)}. Nothing was done here.`);
    return true;
  }
  const pid = hubPidState(o.stateDir);
  const why = r ? ` (${String(r.body.error)})` : "";
  if (pid.kind === "hub") {
    err(
      `A hub runs on this machine (process ${pid.pid}) and keeps the update state, but it did not answer${why}: give its --port, or stop it first. Nothing was done here. (If no hub runs, delete ${pid.file}.)`,
    );
    return true;
  }
  if (pid.kind === "unsure") {
    err(
      `${pid.file} names process ${pid.pid}, which runs, but whether it is a hub cannot be told here; no hub answered${why}. Nothing was done here: if no hub runs, delete ${pid.file}.`,
    );
    return true;
  }
  return false;
}

async function change(
  patch: SettingsPatch,
  o: UpdateCommandOptions,
  local: (readOnly?: "all" | "state") => ReleaseChecks,
  out: Out,
  err: Out,
): Promise<number> {
  const r = o.hub
    ? await o.hub("/settings", { method: "POST", body: JSON.stringify(patch) })
    : null;
  if (r?.status === 200) {
    out(String(r.body.said));
    return 0;
  }
  if (notHere(r, o, err)) return 1;
  try {
    // The settings file only: the state is the hub's, and left as it is.
    out(local("state").change(patch, "openshrimp update").said);
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    err(e.message);
    return 1;
  }
  if (r) err("(no hub answered: written to the settings file, read at its next start)");
  return 0;
}

async function verifyDir(
  dir: string,
  keyHex: string[],
  lists: ReleaseKeyLists,
  out: Out,
  err: Out,
): Promise<number> {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    err(`no such folder: ${dir}`);
    return 1;
  }
  let keys: ReleaseKey[];
  if (keyHex.length) {
    const parsed = keyHex.map(parseKey);
    if (parsed.some((k) => k === null)) {
      err("--key is a public key in hex (64 characters), as keygen.ts and sign.ts key print it");
      return 2;
    }
    // A key given here is trusted for either channel: the index says which it is for.
    keys = parsed.map((k) => ({ public: k!, channels: ["stable", "prerelease"] }));
  } else keys = trustedKeys("prerelease", lists);
  const r = await verifyReleaseDir(dir, keys);
  for (const l of r.lines) out(l);
  for (const p of r.problems) err(p);
  out(r.ok ? `The release in ${dir} checks out.` : `The release in ${dir} does not check out.`);
  return r.ok ? 0 : 1;
}

async function devCheckCommand(o: UpdateCommandOptions, out: Out, err: Out): Promise<number> {
  const f = o.flags;
  if (!f.from || (f.key ?? []).length !== 1) {
    err("update check --dev needs --from <dir|url> and one --key <public key hex>");
    return 2;
  }
  const key = parseKey(f.key![0]!);
  if (!key) {
    err("--key is a public key in hex (64 characters)");
    return 2;
  }
  const channel = f.channel ?? "prerelease";
  if (channel !== "stable" && channel !== "prerelease") {
    err(`--channel is stable or prerelease, not "${channel}"`);
    return 2;
  }
  let source;
  if (/^https?:\/\//.test(f.from)) {
    try {
      source = urlSource(f.from, o.fetch ? { fetch: o.fetch } : {});
    } catch {
      err(`"${f.from}" is not an address`);
      return 2;
    }
  } else if (existsSync(f.from) && statSync(f.from).isDirectory()) source = dirSource(f.from);
  else {
    err(`--from is a folder or an http(s) address; "${f.from}" is neither`);
    return 2;
  }
  out(
    `Development check (in memory: no setting read, no state kept), ${channel} channel, from ${source.name}:`,
  );
  const found = await findRelease({
    source,
    channel,
    keys: [{ public: key, channels: ["stable", "prerelease"] }],
    seen: {},
  });
  if (found.kind !== "found") {
    err(found.text);
    return 1;
  }
  out(found.text);
  const i = found.index;
  const a = available(
    {
      [i.channel]: {
        version: i.version,
        order: i.order,
        commit: i.commit,
        at: 0,
      },
    },
    channel,
    o.version,
  );
  const hub = `This hub (${o.version.version}, order ${o.version.order})`;
  out(
    !a
      ? `${hub} is as new or newer: no update.`
      : a.comparable
        ? `${hub} would see it as an update.`
        : `${hub} has no release tag behind it: it would say that a release exists.`,
  );
  return 0;
}
