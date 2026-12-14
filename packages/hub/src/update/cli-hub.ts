import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  RELEASE_REPOSITORY,
  releaseFileUrl,
  releaseTag,
  type ReleaseChannel,
  type ReleaseKey,
} from "@openshrimp/protocol";
import type { HubVersion } from "../version.ts";
import type { FetchPolicy } from "./fetch-verify.ts";
import { installRelease, type InstallResult } from "./install.ts";
import {
  CURRENT,
  failedWords,
  LAUNCHER_FILE,
  linkedRelease,
  readTrial,
  writeAtomic,
} from "./install-root.ts";
import { parseKey } from "./cli-updates.ts";
import { BUILT_IN_RELEASE_KEYS, trustedKeys, type ReleaseKeyLists } from "./release-keys.ts";
import { dirSource, findRelease, githubSource, urlSource, type ReleaseSource } from "./releases.ts";
import { loadSettings } from "./settings.ts";

/**
 * `openshrimp hub install` (docs/agents/hub.md, "Installing the hub from a release"; epic #227,
 * #236): the first install of a release, from a checkout or any hub, by the same verified path
 * as a release hub's own update (install.ts).
 *
 *   hub install [--channel stable|prerelease] [--service] [-- <serve flags>]
 *   hub install --dev --from <dir|url> --key <public key hex> [--service] [-- <serve flags>]
 *
 * It finds the newest release on the channel (the settings' channel when not given), checks it
 * with the keys built into this hub, installs it into the install root (`OPENSHRIMP_HOME`, else
 * `~/.local/share/openshrimp-hub`) and points `current` at it. **It changes nothing outside the
 * install root**, with one exception the owner asks for by name: `--service` writes the systemd
 * user unit. Even then it **never enables, starts, stops or restarts anything**, and never
 * replaces an existing unit file: it writes `<unit>.new` next to it and says how to switch.
 * Without `--service` it prints the unit it would write.
 *
 * The unit runs `<root>/launcher serve` with the owner's flags: those after `--`, else the
 * `serve` flags of the unit that is there already (a checkout's). Every other line of that unit
 * stays (`planUnit`: the environment, credentials, PATH, …), and what changed is printed line by
 * line; drop-ins are named. The config, data and state dirs stay where they are (the unit names
 * them only when this command was given other ones), so pairings, tokens, the secret store and
 * the data move with no copy. An install that used `OPENSHRIMP_BUN` writes it into the unit.
 *
 * Before it installs anything it asks systemd, read-only (`systemctl --user show`), where the
 * unit and its drop-ins are: a unit that lives outside `$XDG_CONFIG_HOME/systemd/user` (a
 * system-wide one, one a configuration manager writes) is not shadowed by a second one here. And
 * the unit it proposes is checked with `systemd-analyze --user verify`, on a temp copy, before it
 * says how to switch to it.
 */

export const HUB_HELP = `  hub install [--channel stable|prerelease] [--service] [-- <serve flags>]
                                 Install the newest release into the install root
                                 (OPENSHRIMP_HOME, default ~/.local/share/openshrimp-hub): checked
                                 with the keys built in, installed beside the hub that runs, which
                                 it does not touch. Prints the systemd user unit that runs it
                                 under its launcher; --service writes it (never over an existing
                                 one, and never starts anything)
  hub install --dev --from <dir|url> --key <public key hex>
                                 Development: install a release of your own from a folder or an
                                 address, checked with that key
`;

export const HUB_USAGE =
  "usage: openshrimp hub install [--channel stable|prerelease] [--service] [-- <serve flags>] | hub install --dev --from <dir|url> --key <hex>";

export const UNIT_NAME = "openshrimp-hub.service";

type Out = (line: string) => void;

export interface HubCommandOptions {
  /** The install root (`installRoot()`). */
  root: string;
  configDir: string;
  /** The dirs `serve` would use now, and whether each is not the default (the unit names those). */
  dirs: {
    name: "OPENSHRIMP_CONFIG_DIR" | "OPENSHRIMP_DATA_DIR" | "OPENSHRIMP_STATE_DIR";
    path: string;
    custom: boolean;
  }[];
  /** `$XDG_CONFIG_HOME/systemd/user`. */
  unitDir: string;
  version: HubVersion;
  flags: {
    channel?: string;
    service?: boolean;
    dev?: boolean;
    from?: string;
    key?: string[];
  };
  /** What came after `--`: the flags of `serve` (null: none given). */
  serveFlags: string[] | null;
  /** `OPENSHRIMP_BUN`. */
  bun?: string;
  /** Tests: the keys, the fetch, the target, the environment of the install's processes. */
  keys?: ReleaseKeyLists;
  testKeys?: boolean;
  fetch?: FetchPolicy["fetch"];
  target?: string | null;
  env?: Record<string, string>;
  /** Tests: the time in the backup's name. */
  now?: Date;
  /** Where systemd has the unit (default: `systemctl --user show`, read-only). */
  unitLocation?: () => Promise<UnitLocation | null>;
  /** The check of the new unit (default: `systemd-analyze --user verify` on a temp copy). */
  verifyUnit?: (text: string) => Promise<string | null>;
  out?: Out;
  err?: Out;
}

/** `$XDG_CONFIG_HOME/systemd/user`. */
export function userUnitDir(env: Record<string, string | undefined> = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "systemd", "user");
}

/** A word for `Environment=`: quoted when it must be, `%` doubled (systemd's specifiers). */
function unitWord(s: string): string {
  const t = s.replace(/%/g, "%%");
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(t) ? t : `"${t.replace(/(["\\])/g, "\\$1")}"`;
}

/** A word for `ExecStart=`: as `unitWord`, and `$` doubled (systemd expands `$NAME` there). */
const execWord = (s: string): string => unitWord(s).replace(/\$/g, "$$$$");

// ---------- the unit ----------

/** The two lines at the top of a unit this command wrote. */
const UNIT_HEADER = [
  "# Written by openshrimp hub install: the hub from a release install, under its launcher,",
  "# which goes back to the release before when a new one is not healthy.",
];

/** The unit when none is there: what `planUnit` merges into (no version in it, see below). */
const UNIT_BASE = [
  ...UNIT_HEADER,
  "[Unit]",
  "Description=OpenShrimp hub (release install)",
  "Wants=network-online.target",
  "After=network-online.target",
  "",
  "[Service]",
  "Type=simple",
  "",
  "[Install]",
  "WantedBy=default.target",
  "",
].join("\n");

/** One logical line of a unit: its physical lines (a `\` at the end continues one), section, key. */
interface UnitEntry {
  raw: string[];
  section: string | null;
  /** The key of a `Key=value` line; null for comments, blanks and section headers. */
  key: string | null;
  value: string;
}

/** A unit file's logical lines, in order. */
export function parseUnit(text: string): UnitEntry[] {
  const out: UnitEntry[] = [];
  let section: string | null = null;
  const lines = text.replace(/\n$/, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = [lines[i]!];
    const trimmed = lines[i]!.trim();
    if (trimmed.startsWith("#") || trimmed.startsWith(";") || trimmed === "") {
      out.push({ raw, section, key: null, value: "" });
      continue;
    }
    const head = /^\[(.+)\]$/.exec(trimmed);
    if (head) {
      section = head[1]!;
      out.push({ raw, section, key: null, value: "" });
      continue;
    }
    while (raw[raw.length - 1]!.endsWith("\\") && i + 1 < lines.length) raw.push(lines[++i]!);
    // A continued line: the `\` goes, the pieces are joined by one blank.
    const joined = raw
      .map((l, n) => (n < raw.length - 1 ? l.slice(0, -1).trimEnd() : l))
      .map((l, n) => (n > 0 ? l.trimStart() : l))
      .join(" ");
    const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(joined);
    out.push({ raw, section, key: m ? m[1]! : null, value: m ? m[2]!.trim() : "" });
  }
  return out;
}

/**
 * The words of a unit's value, unquoted as systemd reads them: split by blanks, a word quoted
 * with "…" or '…' (in part or whole), `\` escaping the next character. Each with where it ends
 * in the value.
 */
export function unitWords(value: string): { word: string; end: number }[] {
  const words: { word: string; end: number }[] = [];
  let word = "";
  let inWord = false;
  let quote: string | null = null;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === "\\" && i + 1 < value.length && quote !== "'") {
      word += value[++i];
      inWord = true;
    } else if (quote) {
      if (c === quote) quote = null;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) words.push({ word, end: i });
      word = "";
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (inWord) words.push({ word, end: value.length });
  return words;
}

/** The assignments of an `Environment=` value, as systemd reads them. */
export function envAssignments(value: string): string[] {
  return unitWords(value)
    .map((w) => w.word)
    .filter((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
}

/** The names an entry's `Environment=` assigns. */
const envNames = (e: UnitEntry): string[] =>
  e.key === "Environment" ? envAssignments(e.value).map((a) => a.slice(0, a.indexOf("="))) : [];

/**
 * The `serve` flags of an `ExecStart=` value, as written there (null when `serve` is not a word
 * of the command line itself: inside a `sh -c "…"`, or a script such as `bun run hub:serve`).
 * Split as systemd splits it, so the flags are whole words of the command line, quoting and
 * `$NAME` as they were.
 */
export function serveFlagsOf(value: string): string | null {
  // The prefixes systemd allows before the program (`-`, `@`, `:`, `+`, `!`).
  const prefix = /^[-@:+!]*/.exec(value)![0];
  const body = value.slice(prefix.length);
  const words = unitWords(body);
  const at = words.findIndex((w, i) => i > 0 && w.word === "serve");
  if (at === -1) return null;
  const tail = body.slice(words[at]!.end).trim();
  // `:` turned systemd's `$NAME` off: the new line has no `:`, so a `$` stays a `$` as `$$`.
  return prefix.includes(":") ? tail.replace(/\$/g, "$$$$") : tail;
}

/** The `--` flags an `ExecStart=` gives before its `serve` (the hub's global flags, likely). */
export function flagsBeforeServe(value: string): string[] {
  const words = unitWords(value.replace(/^[-@:+!]+/, "")).map((w) => w.word);
  const at = words.findIndex((w, i) => i > 0 && w === "serve");
  const first = words.findIndex((w, i) => i > 0 && i < at && /^--[a-z]/.test(w));
  return at === -1 || first === -1 ? [] : words.slice(first, at);
}

/** A path as a unit's value names it: full (or a specifier, `%h/…`), or not. */
const fullPath = (v: string) => isAbsolute(v) || v.startsWith("%");

/** A folder a value names is the install root or inside it (a `-` before it: may be missing). */
const insideRoot = (root: string, v: string) => {
  const p = v.replace(/^-/, "").replace(/%%/g, "%");
  return p === root || p.startsWith(`${root.replace(/\/$/, "")}/`);
};

export interface UnitPlan {
  /** Why the unit cannot be made (nothing is installed then), or null. */
  refusal: string | null;
  text: string;
  /** What changed against the unit there, line by line: `- old`, `+ new  (why)`. */
  changes: string[];
  /** How many lines of the unit there were kept as they were (key lines only). */
  kept: number;
  /** The serve flags the unit runs with, and whether they came from the unit there. */
  serve: string;
  serveFromUnit: boolean;
}

/**
 * The unit that runs a release install under its launcher, merged into the unit there (or into
 * `UNIT_BASE` when there is none). Every line of the unit there stays, in its place, but these:
 * - every `ExecStart=` goes; the new one runs `<root>/launcher serve` with the flags after `--`,
 *   else the old `serve` flags;
 * - `KillMode=` other than `mixed`, and a `Type=` the launcher cannot be (it does not notify
 *   systemd, it does not fork), are replaced;
 * - a lone `Environment=OPENSHRIMP_HOME=…` (and `OPENSHRIMP_BUN=…` when this install used one)
 *   is written again, after the owner's environment (the later setting wins in systemd).
 * Added when missing: `Restart=on-failure`, `RestartSec=5`, `TimeoutStopSec=30`,
 * `RestartPreventExitStatus=78`, `KillMode=mixed`, the dirs this command was given. The
 * environment in every form, `EnvironmentFile=`, credentials, `WorkingDirectory=` and `PATH` (the
 * hub finds `systemd-creds`, `claude` and the connections' programs with it) stay as they were.
 * No version in it: merging into its own output changes nothing, so the next release finds it
 * unchanged.
 */
export function planUnit(o: {
  root: string;
  existing: string | null;
  serveFlags: string[] | null;
  dirs: HubCommandOptions["dirs"];
  bun?: string;
}): UnitPlan {
  const base = parseUnit(o.existing ?? UNIT_BASE);
  const managed = new Set(["OPENSHRIMP_HOME", ...(o.bun ? ["OPENSHRIMP_BUN"] : [])]);
  const isManagedEnv = (e: UnitEntry) => {
    const names = envNames(e);
    return names.length === 1 && managed.has(names[0]!);
  };
  let oldServe: string | null = null;
  let oldExec: string | null = null;
  for (const e of base)
    if (e.section === "Service" && e.key === "ExecStart" && e.value !== "") {
      oldExec = e.value;
      oldServe = serveFlagsOf(e.value);
    }
  const before = oldExec !== null ? flagsBeforeServe(oldExec) : [];
  let refusal =
    o.serveFlags === null && oldExec !== null && oldServe === null
      ? `the unit there runs ${JSON.stringify(oldExec)}, where serve is not a word of the command line itself (a shell command line, or a script such as bun run hub:serve): its flags cannot be carried over safely. Give them after --, as in: openshrimp hub install --service -- --port 7970 (or -- alone for none). Nothing was changed`
      : o.serveFlags === null && before.length
        ? `the unit there gives ${before.join(" ")} before serve (${JSON.stringify(oldExec)}): flags before serve would be lost with its command line. Give all of the hub's flags after --, as in: openshrimp hub install --service -- --config-dir /full/path --port 7970. Nothing was changed`
        : null;
  const serve = o.serveFlags !== null ? o.serveFlags.map(execWord).join(" ") : (oldServe ?? "");
  const svc = base.filter((e) => e.section === "Service" && e.key);
  const has = (key: string) => svc.some((e) => e.key === key);
  const assigned = new Set(svc.flatMap(envNames));
  const typeOk = (v: string) => ["simple", "exec", "idle"].includes(v);

  const workingElsewhere = (e: UnitEntry) =>
    e.key === "WorkingDirectory" && !insideRoot(o.root, e.value);
  const dropped = (e: UnitEntry) =>
    e.section === "Service" &&
    (e.key === "ExecStart" ||
      (e.key === "KillMode" && e.value !== "mixed") ||
      (e.key === "Type" && !typeOk(e.value)) ||
      workingElsewhere(e) ||
      isManagedEnv(e));

  const added: { line: string; why: string; comment?: string }[] = [];
  if (svc.some(workingElsewhere))
    added.push({
      line: `WorkingDirectory=${o.root.replace(/%/g, "%%")}`,
      why: "the hub starts in its release's folder: a checkout's folder would give it the checkout's .env and bunfig.toml, and one that is gone would stop systemd before the launcher",
    });
  if (svc.some((e) => e.key === "Type" && !typeOk(e.value)))
    added.push({
      line: "Type=simple",
      why: "the launcher neither notifies systemd nor forks",
    });
  if (!has("Restart")) added.push({ line: "Restart=on-failure", why: "none was set" });
  if (!has("RestartSec")) added.push({ line: "RestartSec=5", why: "none was set" });
  if (!svc.some((e) => e.key === "RestartPreventExitStatus" && e.value.split(/\s+/).includes("78")))
    added.push({
      line: "RestartPreventExitStatus=78",
      why: "78: the launcher has nothing it can run; starting it again would not help",
      comment: "# 78: the launcher has nothing it can run; starting it again would not help.",
    });
  if (!svc.some((e) => e.key === "KillMode" && e.value === "mixed"))
    added.push({
      line: "KillMode=mixed",
      why: "systemd signals the launcher, which passes the signal to the hub and waits for it",
      comment: "# systemd signals the launcher; the launcher passes the signal to the hub.",
    });
  if (!has("TimeoutStopSec")) added.push({ line: "TimeoutStopSec=30", why: "none was set" });
  // Last, in this order (so the next merge finds them where they are): the dirs given, then the
  // managed environment, then ExecStart.
  for (const d of o.dirs)
    if (d.custom && !assigned.has(d.name))
      added.push({
        line: `Environment=${unitWord(`${d.name}=${d.path}`)}`,
        why: "the dir this install was given",
      });
  if (o.bun)
    added.push({
      line: `Environment=${unitWord(`OPENSHRIMP_BUN=${o.bun}`)}`,
      why: "the Bun this install used (OPENSHRIMP_BUN): the launcher needs it too",
    });
  const homeElsewhere = svc.some(
    (e) =>
      !isManagedEnv(e) &&
      envAssignments(e.value).some(
        (a) => a.startsWith("OPENSHRIMP_HOME=") && a !== `OPENSHRIMP_HOME=${o.root}`,
      ),
  );
  added.push({
    line: `Environment=${unitWord(`OPENSHRIMP_HOME=${o.root}`)}`,
    why: homeElsewhere
      ? "the install root; after the line that set it to another folder, so this one wins"
      : "the install root",
  });
  added.push({
    line: `ExecStart=${execWord(join(o.root, LAUNCHER_FILE))} serve${serve ? ` ${serve}` : ""}`,
    why: "the launcher runs the release, and goes back when a new one is not healthy",
  });

  // The new text: the header (once), the unit there without the dropped lines, ours at the end
  // of [Service] (a [Service] made when there is none).
  const out: string[] = [];
  const startsWithHeader = UNIT_HEADER.every((l, i) => base[i]?.raw[0] === l);
  if (!startsWithHeader) out.push(...UNIT_HEADER);
  const ours = added.flatMap((a) => (a.comment ? [a.comment, a.line] : [a.line]));
  const lastService = base.findLastIndex((e) => e.section === "Service" && e.key !== null);
  const serviceHead = base.findIndex((e) => e.section === "Service" && e.key === null);
  let placed = false;
  base.forEach((e, i) => {
    if (!dropped(e)) out.push(...e.raw);
    if (!placed && (i === lastService || (lastService === -1 && i === serviceHead))) {
      out.push(...ours);
      placed = true;
    }
  });
  if (!placed) {
    // No [Service] at all: one before [Install], or at the end.
    const at = out.findIndex((l) => l.trim() === "[Install]");
    const block = ["[Service]", ...ours, ""];
    if (at === -1) out.push("", ...block);
    else out.splice(at, 0, ...block);
  }
  const text = `${out.join("\n").replace(/\n+$/, "")}\n`;

  // What changed, key lines only.
  const changes: string[] = [];
  let kept = 0;
  if (o.existing !== null) {
    const now = parseUnit(text);
    const lineOf = (e: UnitEntry) => e.raw.join("\n").trim();
    const newLines = new Set(now.filter((e) => e.key).map(lineOf));
    const oldLines = new Set(base.filter((e) => e.key).map(lineOf));
    for (const e of base.filter((x) => x.key)) {
      if (newLines.has(lineOf(e))) kept++;
      else changes.push(`- ${lineOf(e)}`);
    }
    for (const a of added) if (!oldLines.has(a.line)) changes.push(`+ ${a.line}  (${a.why})`);
  }
  // Relative dirs meant the folder the unit started in, which is not where the hub starts now:
  // never guessed, refused (the owner writes the full path).
  const relative: string[] = [];
  for (const e of base.filter((x) => x.section === "Service" && !dropped(x)))
    for (const a of envAssignments(e.key === "Environment" ? e.value : "")) {
      const [name, value] = [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)];
      if (/^OPENSHRIMP_(CONFIG|DATA|STATE)_DIR$/.test(name) && value && !fullPath(value))
        relative.push(`${name}=${value}`);
    }
  const flagWords = unitWords(serve).map((w) => w.word);
  const relativeFlags: string[] = [];
  flagWords.forEach((w, i) => {
    const m = /^--(config|data)-dir(?:=(.*))?$/.exec(w);
    const v = m ? (m[2] ?? flagWords[i + 1]) : undefined;
    if (m && v && !fullPath(v)) relativeFlags.push(`--${m[1]}-dir ${v}`);
  });
  if (!refusal && o.serveFlags !== null && relativeFlags.length)
    refusal = `${relativeFlags.join(", ")} after -- is relative, and the hub from a release starts in its release's folder: give the full path. Nothing was changed`;
  else if (!refusal && (relative.length || relativeFlags.length)) {
    const wd = svc.find((e) => e.key === "WorkingDirectory")?.value;
    refusal = `the unit there names ${[...relative, ...relativeFlags].join(", ")}: relative to ${wd ? `its WorkingDirectory (${wd})` : "the folder systemd starts it in"}, which is not where the hub from a release starts. Write the full path in the unit (or give the dirs after --), then run this again. Nothing was changed`;
  }
  return {
    refusal,
    text,
    changes,
    kept,
    serve,
    serveFromUnit: o.serveFlags === null && oldServe !== null,
  };
}

/**
 * The drop-ins of a unit: `<unit>.d/*.conf` beside it, and those systemd names (any folder), each
 * with what in it works against the launcher: an `ExecStart=` (it replaces the launcher's), a
 * `KillMode=` other than `mixed`, a `Type=` the launcher cannot be, a `WorkingDirectory=` outside
 * the install root.
 */
export function dropIns(
  unitFile: string,
  o: { root?: string; also?: readonly string[] } = {},
): { file: string; setsExecStart: boolean; against: string[] }[] {
  const files = new Set<string>(o.also ?? []);
  try {
    const dir = `${unitFile}.d`;
    for (const n of readdirSync(dir)) if (n.endsWith(".conf")) files.add(join(dir, n));
  } catch {
    // None beside it.
  }
  return [...files].sort().map((file) => {
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {
      // Listed all the same.
    }
    const entries = parseUnit(text).filter((e) => e.section === "Service");
    const against: string[] = [];
    for (const e of entries) {
      if (e.key === "ExecStart" && e.value !== "")
        against.push("sets ExecStart=, which replaces the launcher's");
      if (e.key === "KillMode" && e.value !== "mixed")
        against.push(
          `sets KillMode=${e.value}, so systemd would stop the hub itself, not through the launcher (it needs mixed)`,
        );
      if (e.key === "Type" && !["simple", "exec", "idle"].includes(e.value))
        against.push(
          `sets Type=${e.value}, which the launcher is not (it neither notifies systemd nor forks)`,
        );
      if (e.key === "WorkingDirectory" && o.root && !insideRoot(o.root, e.value))
        against.push(
          `sets WorkingDirectory=${e.value}, outside the install root (systemd fails at the start if it is gone)`,
        );
    }
    return { file, setsExecStart: against.some((a) => a.startsWith("sets ExecStart")), against };
  });
}

/** Where systemd has the unit, read-only: its file and drop-ins, or null (not asked, or no answer). */
export interface UnitLocation {
  /** The unit file systemd loaded (empty: none). */
  fragment: string | null;
  dropIns: string[];
}

/** `systemctl --user show -p FragmentPath -p DropInPaths openshrimp-hub.service`, read-only. */
export async function systemdUnitLocation(): Promise<UnitLocation | null> {
  if (!Bun.which("systemctl")) return null;
  try {
    const p = Bun.spawn(
      ["systemctl", "--user", "show", "-p", "FragmentPath", "-p", "DropInPaths", "--", UNIT_NAME],
      { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
    );
    const timer = setTimeout(() => p.kill("SIGKILL"), 5_000);
    const [text, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    clearTimeout(timer);
    if (code !== 0) return null;
    const field = (k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(text)?.[1]?.trim() ?? "";
    return {
      fragment: field("FragmentPath") || null,
      dropIns: field("DropInPaths").split(/\s+/).filter(Boolean),
    };
  } catch {
    return null;
  }
}

/**
 * `systemd-analyze --user verify` on a temp copy of the unit (never loaded into the running
 * manager): null when it passes or there is no systemd-analyze, else what it said.
 */
export async function verifyUnitText(text: string): Promise<string | null> {
  if (!Bun.which("systemd-analyze")) return null;
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-unit-"));
  try {
    const file = join(dir, UNIT_NAME);
    writeFileSync(file, text);
    const p = Bun.spawn(["systemd-analyze", "--user", "verify", file], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => p.kill("SIGKILL"), 20_000);
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    clearTimeout(timer);
    if (code === 0) return null;
    const said = `${out}${err}`.trim().split("\n").filter(Boolean).slice(-6).join(" / ");
    return said || `it exited ${code}`;
  } catch (e) {
    return `it did not run (${(e as Error).message})`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `YYYYMMDD-HHMMSS`, local time: a backup's name that does not overwrite an earlier one. */
function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Shell quoting for the lines printed for the owner to run. */
const sh = (s: string) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;

/**
 * A `--dev --from` source's files as a download: the release's addresses on github.com are
 * answered from the folder (or the address) given; anything else (Bun's own download) goes out.
 */
function devFetch(
  from: string,
  version: string,
  isDir: boolean,
  next: NonNullable<FetchPolicy["fetch"]>,
): NonNullable<FetchPolicy["fetch"]> {
  const prefix = releaseFileUrl(releaseTag(version), "", RELEASE_REPOSITORY);
  const base = from.endsWith("/") ? from : `${from}/`;
  return async (url, init) => {
    if (!url.startsWith(prefix)) return next(url, init);
    const name = url.slice(prefix.length);
    if (!/^[A-Za-z0-9._-]+$/.test(name)) return new Response("no", { status: 404 });
    if (!isDir) return next(new URL(name, base).href, init);
    const file = join(from, name);
    if (!existsSync(file)) return new Response("not found", { status: 404 });
    const b = readFileSync(file);
    return new Response(new Uint8Array(b), { headers: { "content-length": String(b.length) } });
  };
}

export async function hubCommand(
  action: string | undefined,
  args: string[],
  o: HubCommandOptions,
): Promise<number | null> {
  if (action !== "install" || args.length !== 0) return null;
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const f = o.flags;
  const net = o.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));

  // Which release, from where, checked with which keys.
  let source: ReleaseSource;
  let keys: ReleaseKey[];
  let channel: ReleaseChannel;
  let fromDir: boolean | null = null;
  const settingsChannel = loadSettings(o.configDir, () => {}, { readOnly: true }).settings.channel;
  const ch = f.channel ?? (f.dev ? "prerelease" : settingsChannel);
  if (ch !== "stable" && ch !== "prerelease") {
    err(`--channel is stable or prerelease, not "${ch}"`);
    return 2;
  }
  channel = ch;
  if (f.dev) {
    const key = f.from && f.key?.length === 1 ? parseKey(f.key[0]!) : null;
    if (!f.from || !key) {
      err("hub install --dev needs --from <dir|url> and one --key <public key hex>");
      return 2;
    }
    if (/^https?:\/\//.test(f.from)) {
      source = urlSource(f.from, { fetch: net });
      fromDir = false;
    } else if (existsSync(f.from) && statSync(f.from).isDirectory()) {
      source = dirSource(f.from);
      fromDir = true;
    } else {
      err(`--from is a folder or an http(s) address; "${f.from}" is neither`);
      return 2;
    }
    keys = [{ public: key, channels: ["stable", "prerelease"] }];
  } else {
    if (f.from !== undefined || (f.key ?? []).length) {
      err("--from and --key are for hub install --dev (a release of your own)");
      return 2;
    }
    keys = trustedKeys(channel, o.keys ?? BUILT_IN_RELEASE_KEYS);
    source = githubSource({ version: o.version.version, cache: {}, policy: { fetch: net } });
  }
  if (keys.length === 0) {
    err(
      `No release key is built into this hub yet, so it cannot install a release (the ${channel === "stable" ? "stable" : "pre-release"} channel). Nothing was changed.`,
    );
    return 1;
  }

  // The unit first: what cannot be carried over, or would be shadowed, stops before anything
  // is installed.
  const unitFile = join(o.unitDir, UNIT_NAME);
  const existing = existsSync(unitFile) ? readFileSync(unitFile, "utf8") : null;
  const plan = planUnit({
    root: o.root,
    existing,
    serveFlags: o.serveFlags,
    dirs: o.dirs,
    ...(o.bun ? { bun: o.bun } : {}),
  });
  if (plan.refusal) {
    err(`hub install: ${plan.refusal}.`);
    return 2;
  }
  const where = await (o.unitLocation ?? systemdUnitLocation)();
  const elsewhere =
    where?.fragment && resolve(dirname(where.fragment)) !== resolve(o.unitDir)
      ? where.fragment
      : null;
  if (elsewhere && f.service) {
    err(
      `systemd loads ${UNIT_NAME} from ${elsewhere}, not from ${o.unitDir}: a unit written here would shadow that one. Change that unit yourself (the unit this command proposes is printed without --service), or remove it first. Nothing was changed.`,
    );
    return 2;
  }

  out(`Install root: ${o.root}`);
  out(`Looking for the newest release on the ${channel} channel (${source.name})…`);
  const found = await findRelease({
    source,
    channel,
    keys,
    seen: {},
    knownOrder: o.version.order,
    ...(o.testKeys ? { testKeys: true } : {}),
  });
  if (found.kind !== "found") {
    err(`${found.text} Nothing was changed.`);
    return 1;
  }
  out(found.text);

  let result: InstallResult;
  const already = linkedRelease(o.root, CURRENT) === found.index.version;
  const failedTrial = readTrial(o.root);
  if (already && failedTrial?.version === found.index.version && failedTrial.failed) {
    // Not "already current, nothing to do": the launcher starts it no more.
    err(failedWords(o.root, failedTrial));
    return 1;
  }
  if (already) {
    out(`${found.index.version} is already the current release in ${o.root}.`);
    result = { ok: true, version: found.index.version, from: null, trial: false, removed: [] };
  } else {
    const policy: FetchPolicy = {
      fetch: f.dev ? devFetch(f.from!, found.index.version, fromDir === true, net) : net,
    };
    result = await installRelease({
      root: o.root,
      index: found.index,
      policy,
      ...(o.bun ? { bun: o.bun } : {}),
      ...(o.target !== undefined ? { target: o.target } : {}),
      ...(o.env ? { env: o.env } : {}),
      log: (l) => out(`  ${l}`),
    });
  }
  if (!result.ok) {
    err(
      `The install stopped at "${result.step}": ${result.message}. The hub that runs, and ${o.root}/current, are as they were.`,
    );
    return 1;
  }
  if (!already) out(`Installed ${result.version} in ${o.root}.`);
  if (result.removed.length) out(`Removed what is no longer needed: ${result.removed.join(", ")}.`);

  // The unit.
  const text = plan.text;
  const launcher = join(o.root, LAUNCHER_FILE);
  const same = existing === text;
  if (existing !== null && !same) {
    out("");
    out(`Against the unit there now (${unitFile}):`);
    for (const c of plan.changes) out(`  ${c}`);
    out(
      `  Kept as they were: ${plan.kept} other line(s) (the environment, credentials, PATH, …)${plan.serveFromUnit ? "; the serve flags are the old ExecStart's" : ""}.`,
    );
  }
  if (where === null)
    out(`(systemd could not be asked where ${UNIT_NAME} is: looked in ${o.unitDir} only.)`);
  const drops = dropIns(unitFile, { root: o.root, also: where?.dropIns ?? [] });
  if (drops.length) {
    out("");
    out(`Drop-ins still apply on top of the unit: ${drops.map((d) => d.file).join(", ")}.`);
    for (const d of drops)
      for (const a of d.against)
        out(
          `  Warning: ${d.file} ${a}: the release would not run as it should under its launcher. Change that line (or the file) before you switch.`,
        );
  }
  if (elsewhere) {
    // Only printed (with --service it stopped above): the owner changes that unit.
    out("");
    out(`The unit this command would make (not written):`);
    out("");
    for (const l of text.trimEnd().split("\n")) out(`  ${l}`);
    out("");
    out(
      `systemd loads ${UNIT_NAME} from ${elsewhere}: a unit in ${o.unitDir} would shadow it, so none is proposed there. Change that unit yourself to run ${sh(join(o.root, LAUNCHER_FILE))} serve as above.`,
    );
    return 0;
  }
  // The proposal, checked by systemd itself (on a temp copy) before the steps to switch to it.
  const refused = same ? null : await (o.verifyUnit ?? verifyUnitText)(text);
  if (refused) {
    err(
      `systemd-analyze verify does not accept the unit this command made: ${refused}. ${result.version} is installed in ${o.root}; the unit was not written. Please report this.`,
    );
    if (!f.service) for (const l of text.trimEnd().split("\n")) out(`  ${l}`);
    return 1;
  }

  let target = unitFile;
  if (existing !== null) target = same ? unitFile : `${unitFile}.new`;
  if (!f.service) {
    out("");
    out(`The systemd user unit (not written: --service writes it to ${target}):`);
    out("");
    for (const l of text.trimEnd().split("\n")) out(`  ${l}`);
    out("");
  } else if (same) {
    out(`${unitFile} is already this unit: unchanged.`);
  } else {
    mkdirSync(o.unitDir, { recursive: true });
    writeAtomic(target, text);
    out(`Wrote ${target}. Nothing was enabled, started or restarted.`);
  }

  out("");
  out("To run the hub from the release:");
  if (existing !== null && !same) {
    const backup = `${unitFile}.backup-${stamp(o.now ?? new Date())}`;
    out(`  cp ${sh(unitFile)} ${sh(backup)}            # keep the unit there now`);
    out(`  mv ${sh(`${unitFile}.new`)} ${sh(unitFile)}`);
    if (!f.service)
      out(
        `    (after writing the unit above to ${sh(`${unitFile}.new`)}, or run this again with --service)`,
      );
    out("  systemctl --user daemon-reload && systemctl --user restart openshrimp-hub");
  } else if (existing === null) {
    if (!f.service)
      out(`  write the unit above to ${sh(unitFile)} (or run this again with --service), then`);
    out("  systemctl --user daemon-reload && systemctl --user enable --now openshrimp-hub");
  } else {
    out("  systemctl --user restart openshrimp-hub");
  }
  if (result.trial)
    out(
      `The hub that runs now (${result.from}) runs until then. At its start ${result.version} is on trial: if it is not healthy within 5 minutes, the launcher goes back to ${result.from} by itself.`,
    );
  out(`Its commands: ${sh(launcher)} <command> (for example ${sh(launcher)} update status).`);
  if (!f.dev && f.channel && f.channel !== settingsChannel)
    out(
      `This hub's settings follow the ${settingsChannel} channel: to keep following ${f.channel}, run: ${sh(launcher)} update channel ${f.channel}`,
    );
  return 0;
}
