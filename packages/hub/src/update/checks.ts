import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ReleaseChannel, UpdatesState } from "@openshrimp/protocol";
import type { Clock, Log } from "../hub.ts";
import type { Scheduler } from "../schedule.ts";
import {
  compareVersions,
  DEV_VERSION,
  parseVersion,
  type HubVersion,
  type Version,
} from "../version.ts";
import type { FetchPolicy } from "./fetch-verify.ts";
import type { VerifiedIndex } from "./verified.ts";
import { channelAllows } from "./channel.ts";
import { failedWords, launchWords, readLaunch, readTrial } from "./install-root.ts";
import { BUILT_IN_RELEASE_KEYS, trustedKeys, type ReleaseKeyLists } from "./release-keys.ts";
import {
  findRelease,
  githubSource,
  type ListingCaches,
  type ReleaseSource,
  type Seen,
} from "./releases.ts";
import {
  checkTime,
  saveSettings,
  SettingsFile,
  STATE_DIR,
  StateFile,
  writeJson,
  type SettingsPatch,
  type UpdateSettings,
  type UpdateState,
} from "./settings.ts";

/**
 * The hub's release check (epic #227, task H; docs/agents/releases.md, "The hub's update check"):
 * once a day at the time the settings give, and when the owner asks, it looks for the newest
 * release on the hub's channel, checks it, and keeps what it found. It installs nothing: a
 * checkout, a Nix build or an unknown install is told "update it your way" (ADR 0015, open point
 * 8); a release install learns that an update exists (installing it is a later task).
 *
 * **The outbound call** (principle 5): one GET to GitHub's public API (`api.github.com`; the
 * stable channel asks for the latest release, the pre-release channel for the newest page of
 * releases; conditional on the last answer's ETag for that address), then two small files of
 * that release from github.com (the index and its signature, a few KB). No account, no cookie; the
 * `User-Agent` says `openshrimp-hub/<version>`. On by default (ADR 0015, open point 12), one switch
 * turns it off (`check: false`). **With no release key built in, nothing is called at all**: the
 * hub could trust no answer, so it does not ask.
 *
 * **Never a retry storm:** a failed check says why in one line and waits for the next day; the
 * owner's "Check now" reaches GitHub at most once a minute, whatever the channel.
 *
 * **Never in the hub's way:** nothing here may stop or delay the hub's start. A daily check that
 * cannot be set up (its schedule file cannot be written: a read-only folder, a full disk) is one
 * line in the log, and the hub runs without it.
 */

/** The scheduler entry of the daily check (`schedules/hub.updates.json` in the data dir). */
export const UPDATES_OWNER = "hub:updates";
export const DAILY_ID = "daily";
/** "Check now" reaches the source at most once in this long; within it, the last result. */
export const CHECK_NOW_MS = 60_000;
/**
 * The running hub's process id, in the state dir (`updates/hub.pid`): a CLI that finds it alive
 * does not write the update state itself (one writer), it asks that hub or refuses.
 */
export const HUB_PID_FILE = "hub.pid";

/** What each channel means, said where it is chosen. */
export const CHANNEL_WORDS: Record<ReleaseChannel, string> = {
  stable: "Stable: only releases signed as stable, each one approved by the project. The default.",
  prerelease:
    "Pre-release: what the main branch ships, built and signed by this repository's CI on every merge, with nobody approving each one: checked only to come from this repository's CI.",
};

const KIND_WORDS: Record<HubVersion["kind"], string> = {
  release: "a release install",
  checkout: "a git checkout",
  nix: "a Nix build",
  unknown: "an install it cannot place",
};

/** "Update available" in words: who installs it depends on how this hub was installed. */
export function availableWords(
  a: { version: string; comparable: boolean },
  hub: HubVersion,
): string {
  if (!a.comparable)
    return `A release exists: ${a.version}. This hub runs from ${KIND_WORDS[hub.kind]} with no release tag behind it, so whether it is older cannot be told: update it your way if it is.`;
  return hub.kind === "release"
    ? `Update available: ${a.version}. One Yes updates the hub, then every shrimp: openshrimp update install, or Update in the phone app.`
    : `Update available: ${a.version}, update it your way (this hub runs from ${KIND_WORDS[hub.kind]}).`;
}

/**
 * The release a hub that is not one is based on: a checkout's or a build's version is the newest
 * release tag behind it (`0.4.0-pre.12+3.abc1234-dev` → 0.4.0-pre.12; version.ts); null with no
 * tag (`0.0.0-dev`).
 */
export function baseRelease(hub: HubVersion): Version | null {
  if (hub.version === DEV_VERSION) return null;
  const core = hub.version.replace(/-dev$/, "").split("+")[0]!;
  return parseVersion(core);
}

export interface ReleaseChecksOptions {
  configDir: string;
  stateDir: string;
  /** Spreads the default check time over the hour (`checkMinutes`). */
  hubId: Uint8Array;
  version: HubVersion;
  clock: Clock;
  log: Log;
  /** The data dir's scheduler; without one there is no daily check (only "Check now"). */
  scheduler: Scheduler | null;
  /** The hub's time zone (serve's `timeZone`); the scheduler's own wins. Default: this machine's. */
  timeZone?: string;
  /**
   * The CLI without a running hub: `state` read-only (a broken state file is left as it is and
   * nothing is written), `all` read-only (the settings too). The hub: neither.
   */
  readOnly?: "state" | "all";
  /**
   * The serving hub: it keeps `updates/hub.pid` while it runs (one writer of the state), from
   * `claimPid` (once its port is bound) to `stop`.
   */
  serving?: boolean;
  /** Tests: the keys (production: the built-in lists, `release-keys.ts`, and nothing else). */
  keys?: ReleaseKeyLists;
  /** Tests: accept the protocol's test keys when they are in `keys`. */
  testKeys?: boolean;
  /**
   * A release install's root, when this hub runs from one under the launcher: its last update
   * of itself (the trial, `launch.json`) is said at start and in the state.
   */
  installRoot?: string | null;
  /** Where releases are found (default: GitHub, with the last ETags). */
  source?: (cache: ListingCaches) => ReleaseSource;
  /** The fetch for the default source (tests: a fake GitHub). */
  fetch?: FetchPolicy["fetch"];
}

export interface CheckResult {
  ok: boolean;
  text: string;
}

/** What the system update (system.ts) adds to the checks: its part of the state, and the daily
 * check's end (automatic updates run then). */
export interface SystemPart {
  state(): NonNullable<UpdatesState["system"]>;
  /** This hub installs an update itself (a release install under its launcher). */
  installs(): boolean;
  /** The daily check ended (automatic updates start from here). */
  afterDailyCheck(): void;
  /** Any check ended (a new question is said once). */
  checked(): void;
  /** The channel changed: a Later for the other channel's release is dropped. */
  channelChanged(): void;
}

export class ReleaseChecks {
  readonly file: StateFile;
  private readonly settingsFile: SettingsFile;
  private readonly keys: ReleaseKeyLists;
  private running: Promise<CheckResult> | null = null;
  private unhandle: (() => void) | null = null;
  /** Why the daily check is not scheduled, when setting it up failed (null: all well). */
  private broken: string | null = null;
  /** This hub wrote `updates/hub.pid` (`claimPid`). */
  private claimed = false;
  /** The newest release found and verified by this process (the system update installs it). */
  private found: VerifiedIndex | null = null;
  /** The system update, once it is attached (system.ts). */
  private system: SystemPart | null = null;

  constructor(private readonly o: ReleaseChecksOptions) {
    this.keys = o.keys ?? BUILT_IN_RELEASE_KEYS;
    this.file = new StateFile(o.stateDir, o.log, o.readOnly !== undefined);
    this.settingsFile = new SettingsFile(o.configDir, o.log, o.readOnly === "all");
  }

  /** The settings, read again when the file changed (the CLI may have changed them). */
  settings(): UpdateSettings {
    return this.settingsFile.get().settings;
  }

  /** The release keys this hub checks with (the system update checks firmware with the same). */
  get releaseKeys(): ReleaseKeyLists {
    return this.keys;
  }

  /** Whether the protocol's test keys count (tests only). */
  get acceptsTestKeys(): boolean {
    return this.o.testKeys === true;
  }

  /** The system update's part of the state, and its hook after the daily check. */
  attach(system: SystemPart): void {
    this.system = system;
  }

  /**
   * The verified index of the newest release this hub can update to, from this process's last
   * check (null: none found since the hub started, or no longer the newest seen). The system
   * update asks for a check of its own when there is none ({@link indexFor}).
   */
  latestIndex(): VerifiedIndex | null {
    const f = this.found;
    if (!f) return null;
    const avail = available(this.file.state.seen, this.settings().channel, this.o.version);
    return avail && avail.order === f.order && avail.version === f.version ? f : null;
  }

  /**
   * A verified index for `version` (the newest found): from memory, else from a check now (it
   * counts as one of the owner's, but is not held back by the minute between them: an update
   * the owner just approved needs the index it approved). Null with the reason in words.
   */
  async indexFor(
    version: string | null,
    by: string,
  ): Promise<{ index: VerifiedIndex } | { text: string }> {
    // The channel rule (channel.ts): what was found on the pre-release channel is not used once
    // the hub follows stable again (`change` forgets it too; this holds if the settings file
    // was changed by hand).
    const usable = () => {
      const f = this.found;
      return f && channelAllows(this.settings().channel, f.channel) ? f : null;
    };
    const now = usable();
    if (now && (version === null || now.version === version)) return { index: now };
    const r = await this.check(by, { daily: true });
    const f = usable();
    if (f && (version === null || f.version === version)) return { index: f };
    if (!r.ok) return { text: r.text };
    return {
      text: f
        ? `The newest release is ${f.version}, not ${version}: look again before you update.`
        : `No release to install: ${r.text}`,
    };
  }

  /** Whether this hub has a key it could trust a release on `channel` with. */
  hasKey(channel: ReleaseChannel): boolean {
    return trustedKeys(channel, this.keys).length > 0;
  }

  /**
   * The daily check's handler, and its entry as the settings say. Never throws: what fails is a
   * line in the log, and the hub runs on without the daily check.
   */
  start(): void {
    const hu = this.hubUpdate();
    if (hu) this.o.log(`updates: ${hu.text}`);
    try {
      const settings = this.settings();
      const s = this.o.scheduler;
      if (!s) return;
      this.unhandle = s.handle(UPDATES_OWNER, async () => {
        await this.check("the daily check", { daily: true });
        // Automatic updates run at the daily check's time (system.ts): after it, never instead.
        try {
          this.system?.afterDailyCheck();
        } catch (e) {
          this.o.log(`updates: after the daily check: ${(e as Error).message}`);
        }
        // Always settled: a failed check waits for the next day (no retries from the scheduler).
        return { ok: true };
      });
      this.reschedule(settings);
    } catch (e) {
      this.setUpFailed(e);
    }
  }

  async stop(): Promise<void> {
    this.unhandle?.();
    this.unhandle = null;
    await this.running?.catch(() => {});
    this.removePid();
  }

  private setUpFailed(e: unknown) {
    this.broken = (e as Error)?.message ?? String(e);
    this.o.log(
      `updates: the daily check could not be set up (${this.broken}); the hub runs without it (openshrimp update check still works)`,
    );
  }

  /**
   * The daily check's entry: there at the settings' time when the check is on, else gone. A
   * schedule file that cannot be written is logged (`setUpFailed`), never thrown.
   */
  private reschedule(settings: UpdateSettings): boolean {
    const s = this.o.scheduler;
    if (!s) return true;
    try {
      if (!settings.check) s.cancel(UPDATES_OWNER, DAILY_ID);
      else {
        const at = checkTime(settings, this.o.hubId);
        const cur = s.get(UPDATES_OWNER, DAILY_ID);
        if (!cur || cur.at !== at || cur.repeat !== "daily")
          s.add({
            owner: UPDATES_OWNER,
            id: DAILY_ID,
            target: "check",
            at,
            repeat: "daily",
          });
      }
      this.broken = null;
      return true;
    } catch (e) {
      this.setUpFailed(e);
      return false;
    }
  }

  private get pidFile(): string {
    return join(this.o.stateDir, STATE_DIR, HUB_PID_FILE);
  }

  /**
   * Says that this hub keeps the update state (`updates/hub.pid`). The serving hub calls it once
   * its port is bound, never before: a hub that fails to bind (the port taken by another hub on
   * the same dirs) must not leave a file naming itself, or the CLI would take the running hub
   * for gone and write the state beside it.
   */
  claimPid(): void {
    if (!this.o.serving) return;
    const other = hubPidState(this.o.stateDir);
    if (other.kind === "hub" || other.kind === "unsure")
      this.o.log(
        `updates: another hub (process ${other.pid}) says in ${this.pidFile} that it keeps the update state of this state dir; this hub takes it over. Two hubs on one state dir write the same files: stop one`,
      );
    try {
      writeJson(this.pidFile, { pid: process.pid, start: processStart(process.pid) });
      this.claimed = true;
    } catch (e) {
      this.o.log(
        `updates: ${this.pidFile} was not written (${(e as Error).message}); the CLI may not see that this hub runs`,
      );
    }
  }

  /** Removes `updates/hub.pid` at stop, only when it still names this hub (and this run). */
  private removePid() {
    if (!this.claimed) return;
    this.claimed = false;
    try {
      if (hubPidState(this.o.stateDir).kind === "self") rmSync(this.pidFile, { force: true });
    } catch {
      // Left behind: the next CLI finds that the process is gone, or is not a hub, and goes on.
    }
  }

  /** When the daily check runs next (ms), or null. */
  next(): number | null {
    return this.o.scheduler?.get(UPDATES_OWNER, DAILY_ID)?.next ?? null;
  }

  /** "the daily one at 04:17", or what else follows a failed check. */
  private nextWords(settings: UpdateSettings): string {
    if (!settings.check) return "the daily check is off, so the next check is when you ask";
    if (!this.o.scheduler) return "the next check is when you ask";
    return `the next check is the daily one at ${checkTime(settings, this.o.hubId)}`;
  }

  /**
   * Looks for a release now. One at a time (a second caller gets the running one's result); the
   * owner's checks reach the source at most once a minute, by time alone (switching the channel
   * back and forth spends no more of GitHub's limit for calls without an account).
   */
  check(by: string, o: { daily?: boolean } = {}): Promise<CheckResult> {
    if (this.running) return this.running;
    const last = this.file.load().last;
    if (!o.daily && last && this.o.clock.now() - last.at < CHECK_NOW_MS) {
      const channel = this.settings().channel;
      return Promise.resolve(
        last.channel === channel
          ? { ok: last.ok, text: last.text }
          : {
              ok: false,
              text: `Checked less than a minute ago (on the ${channelName(last.channel)} channel): ask again in a minute to check the ${channelName(channel)} channel.`,
            },
      );
    }
    this.running = this.run(by).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(by: string): Promise<CheckResult> {
    const settings = this.settings();
    const channel = settings.channel;
    const st = this.file.load();
    const cache: ListingCaches = { ...st.github };
    const source = this.o.source
      ? this.o.source(cache)
      : githubSource({
          version: this.o.version.version,
          cache,
          ...(this.o.fetch ? { policy: { fetch: this.o.fetch } } : {}),
        });
    const found = await findRelease({
      source,
      channel,
      keys: trustedKeys(channel, this.keys),
      seen: st.seen,
      knownOrder: this.o.version.order,
      ...(this.o.testKeys ? { testKeys: true } : {}),
      onListing: (l) => {
        if (l.cache)
          cache[l.cache.url] = {
            etag: l.cache.etag,
            candidates: l.cache.candidates,
          };
      },
    });
    const now = this.o.clock.now();
    const seen = { ...st.seen };
    // Only what this check found counts: a check that found nothing newer (or failed) forgets
    // the last one, so nothing found on another channel or before a release was taken back is
    // installed from memory.
    this.found = found.kind === "found" ? found.index : null;
    if (found.kind === "found") {
      const before = seen[found.index.channel];
      if (!before || found.index.order > before.order)
        seen[found.index.channel] = {
          version: found.index.version,
          order: found.index.order,
          commit: found.index.commit,
          at: now,
        };
    }
    const next: UpdateState = { ...st, seen, github: cache };
    const ok = found.kind === "found" || found.kind === "none" || found.kind === "older";
    const avail = available(next.seen, channel, this.o.version);
    let text: string;
    if (found.kind === "no-key") text = found.text;
    else if (!ok) text = `The update check failed: ${found.text}; ${this.nextWords(settings)}.`;
    else if (avail) text = availableWords(avail, this.o.version);
    else if (found.kind === "none") text = found.text;
    else
      text = `Up to date: ${this.o.version.version} is the newest on the ${channelName(channel)} channel.`;
    if (found.kind === "older") this.o.log(`updates: ${found.text}`);
    if (found.kind === "refused") this.o.log(`updates: ${found.text}`);
    next.last = { at: now, ok, text, channel };
    this.file.save(next);
    this.o.log(`updates: ${by}: ${text}`);
    try {
      this.system?.checked();
    } catch (e) {
      this.o.log(`updates: after the check: ${(e as Error).message}`);
    }
    return { ok, text };
  }

  /**
   * Changes the settings, as the owner asked; the daily check follows them at once. Throws
   * `SettingsError` (a sentence) when the settings cannot be written.
   */
  change(patch: SettingsPatch, by: string): { settings: UpdateSettings; said: string } {
    const before = this.settings();
    let settings: UpdateSettings;
    try {
      settings = saveSettings(this.o.configDir, patch, this.o.log);
    } catch (e) {
      throw new SettingsError(`The update settings were not written: ${(e as Error).message}.`);
    }
    let said = changeWords(
      before,
      settings,
      checkTime(settings, this.o.hubId),
      this.hasKey(settings.channel),
    );
    if (before.channel !== settings.channel) {
      // What was found, and a Later, were for the other channel.
      this.found = null;
      try {
        this.system?.channelChanged();
      } catch (e) {
        this.o.log(`updates: after the channel change: ${(e as Error).message}`);
      }
    }
    if (!this.reschedule(settings))
      said = `${said || "Saved."} The daily check could not be scheduled (${this.broken}): it follows the settings at the hub's next start.`;
    this.o.log(`updates: ${by}: ${said || "nothing changed"}`);
    return { settings, said: said || "Nothing changed." };
  }

  private launchProblem: string | null = null;

  /** This release install's last update of itself, or null (none, or not a release install). */
  hubUpdate(): NonNullable<UpdatesState["hubUpdate"]> | null {
    const root = this.o.installRoot;
    if (!root) return null;
    const trial = readTrial(root);
    if (trial && trial.version === this.o.version.version && trial.failed)
      return {
        outcome: "failed",
        version: trial.version,
        from: trial.from,
        at: null,
        text: failedWords(root, trial),
      };
    if (trial && trial.version === this.o.version.version)
      return {
        outcome: "on-trial",
        version: trial.version,
        from: trial.from,
        at: null,
        text: `On trial: ${trial.version}${trial.from ? ` (updated from ${trial.from})` : ""} must be healthy within 5 minutes of its start, or the launcher goes back${trial.from ? ` to ${trial.from}` : ""}.`,
      };
    const r = readLaunch(root);
    if (typeof r === "string") {
      // Said once per problem, not at every look (the phone and the CLI ask often).
      if (r !== this.launchProblem) this.o.log(`updates: ${r}`);
      this.launchProblem = r;
      return null;
    }
    this.launchProblem = null;
    if (!r) return null;
    return {
      outcome: r.outcome,
      version: r.version,
      from: r.from,
      at: r.at,
      text: launchWords(r),
    };
  }

  /** The state as the phone and `update status` show it. */
  state(): UpdatesState {
    const settings = this.settings();
    const st = this.file.state;
    const avail = available(st.seen, settings.channel, this.o.version);
    const availItem = avail
      ? {
          version: avail.version,
          channel: avail.channel,
          text: availableWords(avail, this.o.version),
        }
      : null;
    // The last check's sentence as it is now: once this hub runs what that check found (it
    // updated since), "Update available" is no longer true, and nothing newer is on offer. Only
    // when that check looked at the channel followed now and the hub runs the newest it found
    // there (so its version is that channel's); otherwise the stored sentence stays.
    const newest = newestSeen(st.seen, settings.channel);
    const upToDate =
      st.last?.ok &&
      st.last.channel === settings.channel &&
      !avail &&
      newest?.version === this.o.version.version
        ? `Up to date: ${this.o.version.version} is the newest on the ${channelName(settings.channel)} channel.`
        : null;
    const last = st.last
      ? { at: st.last.at, ok: st.last.ok, text: upToDate ?? st.last.text }
      : null;
    const next = settings.check ? this.next() : null;
    let summary: string;
    if (!this.hasKey(settings.channel))
      summary = "No release key is built into this hub yet, so it cannot check for releases.";
    else if (availItem) summary = availItem.text;
    else if (last) summary = last.text;
    else if (settings.check && next !== null)
      summary = `Not checked yet: the daily check runs at ${checkTime(settings, this.o.hubId)}.`;
    else if (settings.check && this.broken)
      summary = `Not checked yet. The daily check could not be set up (${this.broken}); Check now still works.`;
    else summary = "Not checked yet. The daily check is off.";
    const system = this.system?.state() ?? null;
    if (system?.run && !system.run.ended) summary = system.run.text;
    return {
      current: { version: this.o.version.version, kind: this.o.version.kind },
      installs: this.system?.installs() ?? false,
      settings: {
        check: settings.check,
        at: checkTime(settings, this.o.hubId),
        atDefault: settings.at === null,
        channel: settings.channel,
        automatic: settings.automatic,
      },
      channels: (["stable", "prerelease"] as const).map((id) => ({ id, words: CHANNEL_WORDS[id] })),
      next,
      checking: this.running !== null,
      last,
      available: availItem,
      summary,
      zone: this.o.scheduler?.timeZone ?? this.o.timeZone ?? hubZone(),
      hubUpdate: this.hubUpdate(),
      system,
    };
  }

  /** The line `serve` prints: the outbound call, when, to where, and how to turn it off. */
  startLine(): string {
    const s = this.settings();
    const channel = channelName(s.channel);
    if (this.broken)
      return `the daily check could not be set up (${this.broken}), ${channel} channel`;
    if (!s.check)
      return `off (the daily check; openshrimp update settings --check on), ${channel} channel`;
    if (!this.hasKey(s.channel))
      return `daily check at ${checkTime(s, this.o.hubId)}, ${channel} channel: no release key is built in yet, so it calls nothing (openshrimp update settings --check off)`;
    if (!this.o.scheduler) return `${channel} channel; no daily check without a data dir`;
    return `daily check at ${checkTime(s, this.o.hubId)} with GitHub (api.github.com, no account), ${channel} channel (openshrimp update settings --check off)`;
  }
}

/** This hub's time zone (IANA): the daily check's time and `next` are in it. */
export function hubZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** A settings write that failed, in a sentence. */
export class SettingsError extends Error {}

const channelName = (c: ReleaseChannel) => (c === "stable" ? "stable" : "pre-release");

/** The newest release seen on the channels a hub on `channel` follows (the stable one too). */
function newestSeen(
  seen: Partial<Record<ReleaseChannel, Seen>>,
  channel: ReleaseChannel,
): (Seen & { channel: ReleaseChannel }) | null {
  const channels: ReleaseChannel[] = channel === "stable" ? ["stable"] : ["stable", "prerelease"];
  let best: (Seen & { channel: ReleaseChannel }) | null = null;
  for (const c of channels) {
    const s = seen[c];
    if (s && (!best || s.order > best.order)) best = { ...s, channel: c };
  }
  return best;
}

/**
 * The newest release seen on the channels a hub on `channel` follows, if newer than the hub: a
 * release install by its order; a checkout or a build (order 0) by the release tag it is based
 * on (`baseRelease`); one with no tag behind it cannot be compared (`comparable: false`).
 */
export function available(
  seen: Partial<Record<ReleaseChannel, Seen>>,
  channel: ReleaseChannel,
  hub: HubVersion,
): (Seen & { channel: ReleaseChannel; comparable: boolean }) | null {
  const best = newestSeen(seen, channel);
  if (!best) return null;
  if (hub.order > 0) return best.order > hub.order ? { ...best, comparable: true } : null;
  const base = baseRelease(hub);
  if (!base) return { ...best, comparable: false };
  const v = parseVersion(best.version);
  return v && compareVersions(v, base) > 0 ? { ...best, comparable: true } : null;
}

/**
 * The process start time of `pid` (`/proc/<pid>/stat`, field 22, in clock ticks since boot), or
 * null where there is no `/proc` (or it cannot be read). With the process id it names one run of
 * one process: an id the system gave again to another process has another start.
 */
export function processStart(pid: number, proc = "/proc"): string | null {
  try {
    const stat = readFileSync(join(proc, String(pid), "stat"), "utf8");
    // The command name (field 2) is in parentheses and may hold spaces: count after the last ")".
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const start = fields[19];
    return start && /^\d+$/.test(start) ? start : null;
  } catch {
    return null;
  }
}

/**
 * Whether a command line (`/proc/<pid>/cmdline`, NUL-separated) is a hub's `serve`: run from
 * its source (`…/hub/src/cli.ts`, as `bun run hub`, the launcher and a checkout start it) or as
 * an `openshrimp` program.
 */
export function looksLikeHub(cmdline: string): boolean {
  const args = cmdline.split("\0").filter(Boolean);
  return (
    args.includes("serve") &&
    args.some((a) => /(^|\/)hub\/src\/cli\.ts$/.test(a) || /(^|\/)openshrimp$/.test(a))
  );
}

export type HubPidState =
  /** No file, or one that names no process id. */
  | { kind: "none"; file: string }
  /** This process, in this run. */
  | { kind: "self"; file: string; pid: number }
  /** A hub runs under that id (the same run that wrote the file, or a hub's command line). */
  | { kind: "hub"; file: string; pid: number }
  /** The id is free, or taken by a process that is not that hub: the file is left over. */
  | { kind: "stale"; file: string; pid: number }
  /** A process runs under that id and this system cannot tell what it is (no `/proc`). */
  | { kind: "unsure"; file: string; pid: number };

/**
 * Who keeps the update state of this state dir (`updates/hub.pid`). A process id alone is not
 * enough: after a crash or a reboot the id may belong to anything, another user's process
 * included. So the file also holds the process's start time (`processStart`), and the id counts
 * as the hub only while a process with that id and that start runs; a file without one (an
 * older hub's) counts when the process's command line is a hub's `serve`. Where neither can be
 * read (no `/proc`), a live process is `unsure`: the CLI refuses and names the file to delete.
 */
export function hubPidState(stateDir: string, proc = "/proc"): HubPidState {
  const file = join(stateDir, STATE_DIR, HUB_PID_FILE);
  if (!existsSync(file)) return { kind: "none", file };
  let body: { pid?: unknown; start?: unknown };
  try {
    body = JSON.parse(readFileSync(file, "utf8")) as typeof body;
  } catch {
    return { kind: "none", file };
  }
  const pid = body.pid;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return { kind: "none", file };
  const recorded = typeof body.start === "string" ? body.start : null;
  const start = processStart(pid, proc);
  if (pid === process.pid)
    return recorded === null || start === null || recorded === start
      ? { kind: "self", file, pid }
      : { kind: "stale", file, pid };
  try {
    process.kill(pid, 0);
  } catch (e) {
    // EPERM: a process runs under that id, as another user. Anything else: none does.
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return { kind: "stale", file, pid };
  }
  if (start !== null && recorded !== null)
    return { kind: start === recorded ? "hub" : "stale", file, pid };
  let cmdline: string | null = null;
  try {
    cmdline = readFileSync(join(proc, String(pid), "cmdline"), "utf8");
  } catch {
    // Not readable here (no /proc, or hidden).
  }
  if (cmdline !== null) return { kind: looksLikeHub(cmdline) ? "hub" : "stale", file, pid };
  return { kind: "unsure", file, pid };
}

/** What a change of the settings means, in a sentence or a few. */
export function changeWords(
  before: UpdateSettings,
  after: UpdateSettings,
  at: string,
  hasKey: boolean,
): string {
  const out: string[] = [];
  if (before.channel !== after.channel)
    out.push(
      after.channel === "prerelease"
        ? "This hub now follows the pre-release channel: it runs what the main branch ships, checked only to come from this repository's CI, with nobody approving each release."
        : "This hub follows the stable channel again: only stable releases. It keeps the version it runs until a newer stable release exists.",
    );
  if (before.check !== after.check)
    out.push(
      after.check
        ? `The daily check is on: at ${at} this hub asks GitHub for the newest release (no account, nothing about you).`
        : "The daily check is off: this hub calls GitHub only when you ask it to check.",
    );
  else if (after.check && before.at !== after.at)
    out.push(`The daily check runs at ${at} (this hub's local time).`);
  if (before.automatic !== after.automatic)
    out.push(
      after.automatic
        ? `Automatic updates are on: at the daily check's time (${at}), a newer release is installed without asking, the hub first, then every shrimp (each when it is plugged in or above 50 %). Only a release install of the hub updates itself.`
        : "Automatic updates are off: an update waits for your yes.",
    );
  if (after.automatic && !after.check && (!before.automatic || before.check))
    out.push("The daily check is off, so nothing runs by itself until it is on again.");
  if (out.length && !hasKey)
    out.push("No release key is built into this hub yet, so it cannot check for releases.");
  return out.join(" ");
}
