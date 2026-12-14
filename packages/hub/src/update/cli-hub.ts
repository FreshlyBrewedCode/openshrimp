import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
import { CURRENT, LAUNCHER_FILE, linkedRelease, writeAtomic } from "./install-root.ts";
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
 * `serve` flags and `Environment=` lines of the unit that is there already (a checkout's), so
 * the move keeps them. The config, data and state dirs stay where they are (the unit names them
 * only when this command was given other ones), so pairings, tokens, the secret store and the
 * data move with no copy.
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
  out?: Out;
  err?: Out;
}

/** `$XDG_CONFIG_HOME/systemd/user`. */
export function userUnitDir(env: Record<string, string | undefined> = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "systemd", "user");
}

/** A word for `ExecStart=`: quoted when it must be, `%` doubled (systemd's specifiers). */
function unitWord(s: string): string {
  const t = s.replace(/%/g, "%%");
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(t) ? t : `"${t.replace(/(["\\])/g, "\\$1")}"`;
}

/** What a unit that is there already carries over: its `serve` flags and environment. */
export function carried(text: string): { serve: string | null; env: string[] } {
  let serve: string | null = null;
  const env: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("ExecStart=")) {
      const m = /(?:^|\s)serve(?:\s+(.*))?$/.exec(line.slice("ExecStart=".length));
      if (m) serve = (m[1] ?? "").trim();
    } else if (/^Environment(File)?=/.test(line)) {
      // The install root and the launcher are the new unit's own; a checkout's PATH is not needed.
      if (/^Environment="?(PATH|OPENSHRIMP_HOME|OPENSHRIMP_LAUNCHER)=/.test(line)) continue;
      env.push(line);
    }
  }
  return { serve, env };
}

/** The systemd user unit that runs a release install under its launcher. */
export function unitText(o: { root: string; serve: string; env: readonly string[] }): string {
  // No version in it: the unit does not change with the release, so installing the next one
  // finds it unchanged.
  const lines = [
    "# Written by openshrimp hub install: the hub from a release install, under its launcher,",
    "# which goes back to the release before when a new one is not healthy.",
    "[Unit]",
    "Description=OpenShrimp hub (release install)",
    "Wants=network-online.target",
    "After=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `Environment=${unitWord(`OPENSHRIMP_HOME=${o.root}`)}`,
    ...o.env,
    `ExecStart=${unitWord(join(o.root, LAUNCHER_FILE))} serve${o.serve ? ` ${o.serve}` : ""}`,
    "Restart=on-failure",
    "RestartSec=5",
    "# 78: the launcher has nothing it can run (no release, a runtime refused): starting it again would not help.",
    "RestartPreventExitStatus=78",
    "# The launcher passes SIGTERM to the hub and waits for it.",
    "KillMode=mixed",
    "TimeoutStopSec=30",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ];
  return lines.join("\n");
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

  out(`Install root: ${o.root}`);
  out(`Looking for the newest release on the ${channel} channel (${source.name})…`);
  const found = await findRelease({
    source,
    channel,
    keys,
    seen: {},
    ...(o.testKeys ? { testKeys: true } : {}),
  });
  if (found.kind !== "found") {
    err(`${found.text} Nothing was changed.`);
    return 1;
  }
  out(found.text);

  let result: InstallResult;
  const already = linkedRelease(o.root, CURRENT) === found.index.version;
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
  const unitFile = join(o.unitDir, UNIT_NAME);
  const existing = existsSync(unitFile) ? readFileSync(unitFile, "utf8") : null;
  const from = existing ? carried(existing) : { serve: null, env: [] };
  const serve = o.serveFlags !== null ? o.serveFlags.map(unitWord).join(" ") : (from.serve ?? "");
  const env = [...from.env];
  for (const d of o.dirs)
    if (d.custom && !env.some((l) => l.includes(`${d.name}=`)))
      env.push(`Environment=${unitWord(`${d.name}=${d.path}`)}`);
  const text = unitText({ root: o.root, serve, env });
  const launcher = join(o.root, LAUNCHER_FILE);
  if (existing !== null && o.serveFlags === null)
    out(`The unit takes the serve flags and environment of the one there now (${unitFile}).`);

  let target = unitFile;
  if (existing !== null) target = existing === text ? unitFile : `${unitFile}.new`;
  if (!f.service) {
    out("");
    out(`The systemd user unit (not written: --service writes it to ${target}):`);
    out("");
    for (const l of text.trimEnd().split("\n")) out(`  ${l}`);
    out("");
  } else if (existing === text) {
    out(`${unitFile} is already this unit: unchanged.`);
  } else {
    mkdirSync(o.unitDir, { recursive: true });
    writeAtomic(target, text);
    out(`Wrote ${target}. Nothing was enabled, started or restarted.`);
  }

  out("");
  out("To run the hub from the release:");
  if (existing !== null && existing !== text) {
    out(`  cp ${sh(unitFile)} ${sh(`${unitFile}.backup`)}            # keep the unit there now`);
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
      `The hub that runs now (${result.from}) runs until then. At its start ${result.version} is on trial: if it is not healthy within 3 minutes, the launcher goes back to ${result.from} by itself.`,
    );
  out(`Its commands: ${sh(launcher)} <command> (for example ${sh(launcher)} update status).`);
  if (!f.dev && f.channel && f.channel !== settingsChannel)
    out(
      `This hub's settings follow the ${settingsChannel} channel: to keep following ${f.channel}, run: ${sh(launcher)} update channel ${f.channel}`,
    );
  return 0;
}
