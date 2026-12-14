import type { ReleaseChannel, UpdatesState } from "@openshrimp/protocol";
import type { Clock, Log } from "../hub.ts";
import type { Scheduler } from "../schedule.ts";
import type { HubVersion } from "../version.ts";
import type { FetchPolicy } from "./fetch-verify.ts";
import { BUILT_IN_RELEASE_KEYS, trustedKeys, type ReleaseKeyLists } from "./release-keys.ts";
import {
  findRelease,
  githubSource,
  type ListingCache,
  type ReleaseSource,
  type Seen,
} from "./releases.ts";
import {
  checkTime,
  loadSettings,
  saveSettings,
  StateFile,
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
 * **The outbound call** (principle 5): one GET to GitHub's public API for the list of releases
 * (`api.github.com`, conditional on the last answer's ETag), then two small files of the newest
 * release from github.com (the index and its signature, a few KB). No account, no cookie; the
 * `User-Agent` says `openshrimp-hub/<version>`. On by default (ADR 0015, open point 12), one switch
 * turns it off (`check: false`). **With no release key built in, nothing is called at all**: the
 * hub could trust no answer, so it does not ask.
 *
 * **Never a retry storm:** a failed check says why in one line and waits for the next day; the
 * owner's "Check now" reaches GitHub at most once a minute.
 */

/** The scheduler entry of the daily check (`schedules/hub.updates.json` in the data dir). */
export const UPDATES_OWNER = "hub:updates";
export const DAILY_ID = "daily";
/** "Check now" reaches the source at most once in this long; within it, the last result. */
export const CHECK_NOW_MS = 60_000;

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
export function availableWords(version: string, hub: HubVersion): string {
  return hub.kind === "release"
    ? `Update available: ${version}. This hub cannot install it by itself yet.`
    : `Update available: ${version}, update it your way (this hub runs from ${KIND_WORDS[hub.kind]}).`;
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
  /** Tests: the keys (production: the built-in lists, `release-keys.ts`, and nothing else). */
  keys?: ReleaseKeyLists;
  /** Tests: accept the protocol's test keys when they are in `keys`. */
  testKeys?: boolean;
  /** Where releases are found (default: GitHub, with the last ETag). */
  source?: (cache: ListingCache | null) => ReleaseSource;
  /** The fetch for the default source (tests: a fake GitHub). */
  fetch?: FetchPolicy["fetch"];
}

export interface CheckResult {
  ok: boolean;
  text: string;
}

export class ReleaseChecks {
  readonly file: StateFile;
  private readonly keys: ReleaseKeyLists;
  private running: Promise<CheckResult> | null = null;
  private unhandle: (() => void) | null = null;

  constructor(private readonly o: ReleaseChecksOptions) {
    this.keys = o.keys ?? BUILT_IN_RELEASE_KEYS;
    this.file = new StateFile(o.stateDir, o.log);
  }

  /** The settings, read fresh (the CLI may have changed them). */
  settings(): UpdateSettings {
    const l = loadSettings(this.o.configDir, this.o.log);
    return l.settings;
  }

  /** Whether this hub has a key it could trust a release on `channel` with. */
  hasKey(channel: ReleaseChannel): boolean {
    return trustedKeys(channel, this.keys).length > 0;
  }

  /** The daily check's handler, and its entry as the settings say. */
  start(): void {
    const l = loadSettings(this.o.configDir, this.o.log);
    for (const p of l.problems) this.o.log(`updates: ${p}`);
    const s = this.o.scheduler;
    if (!s) return;
    this.unhandle = s.handle(UPDATES_OWNER, async () => {
      await this.check("the daily check", { daily: true });
      // Always settled: a failed check waits for the next day (no retries from the scheduler).
      return { ok: true };
    });
    this.reschedule(l.settings);
  }

  async stop(): Promise<void> {
    this.unhandle?.();
    this.unhandle = null;
    await this.running?.catch(() => {});
  }

  /** The daily check's entry: there at the settings' time when the check is on, else gone. */
  private reschedule(settings: UpdateSettings) {
    const s = this.o.scheduler;
    if (!s) return;
    if (!settings.check) {
      s.cancel(UPDATES_OWNER, DAILY_ID);
      return;
    }
    const at = checkTime(settings, this.o.hubId);
    const cur = s.get(UPDATES_OWNER, DAILY_ID);
    if (cur && cur.at === at && cur.repeat === "daily") return;
    s.add({ owner: UPDATES_OWNER, id: DAILY_ID, target: "check", at, repeat: "daily" });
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
   * owner's checks reach the source at most once a minute.
   */
  check(by: string, o: { daily?: boolean } = {}): Promise<CheckResult> {
    if (this.running) return this.running;
    const last = this.file.load().last;
    const channel = this.settings().channel;
    if (!o.daily && last && last.channel === channel && this.o.clock.now() - last.at < CHECK_NOW_MS)
      return Promise.resolve({ ok: last.ok, text: last.text });
    this.running = this.run(by).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(by: string): Promise<CheckResult> {
    const settings = this.settings();
    const channel = settings.channel;
    const st = this.file.load();
    let cache = st.github;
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
      ...(this.o.testKeys ? { testKeys: true } : {}),
      onListing: (l) => {
        if (l.cache) cache = l.cache;
      },
    });
    const now = this.o.clock.now();
    const seen = { ...st.seen };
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
    else if (avail) text = availableWords(avail.version, this.o.version);
    else if (found.kind === "none") text = found.text;
    else
      text = `Up to date: ${this.o.version.version} is the newest on the ${channel === "stable" ? "stable" : "pre-release"} channel.`;
    if (found.kind === "older") this.o.log(`updates: ${found.text}`);
    if (found.kind === "refused") this.o.log(`updates: ${found.text}`);
    next.last = { at: now, ok, text, channel };
    this.file.save(next);
    this.o.log(`updates: ${by}: ${text}`);
    return { ok, text };
  }

  /** Changes the settings, as the owner asked; the daily check follows them at once. */
  change(patch: SettingsPatch, by: string): { settings: UpdateSettings; said: string } {
    const before = this.settings();
    const settings = saveSettings(this.o.configDir, patch, this.o.log);
    this.reschedule(settings);
    const said = changeWords(
      before,
      settings,
      checkTime(settings, this.o.hubId),
      this.hasKey(settings.channel),
    );
    this.o.log(`updates: ${by}: ${said || "nothing changed"}`);
    return { settings, said: said || "Nothing changed." };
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
          text: availableWords(avail.version, this.o.version),
        }
      : null;
    const last = st.last ? { at: st.last.at, ok: st.last.ok, text: st.last.text } : null;
    const next = settings.check ? this.next() : null;
    let summary: string;
    if (!this.hasKey(settings.channel))
      summary = "No release key is built into this hub yet, so it cannot check for releases.";
    else if (availItem) summary = availItem.text;
    else if (last) summary = last.text;
    else if (settings.check && next !== null)
      summary = `Not checked yet: the daily check runs at ${checkTime(settings, this.o.hubId)}.`;
    else summary = "Not checked yet. The daily check is off.";
    return {
      current: { version: this.o.version.version, kind: this.o.version.kind },
      installs: false,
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
    };
  }

  /** The line `serve` prints: the outbound call, when, to where, and how to turn it off. */
  startLine(): string {
    const s = this.settings();
    const channel = s.channel === "stable" ? "stable" : "pre-release";
    if (!s.check)
      return `off (the daily check; openshrimp update settings --check on), ${channel} channel`;
    if (!this.hasKey(s.channel))
      return `daily check at ${checkTime(s, this.o.hubId)}, ${channel} channel: no release key is built in yet, so it calls nothing (openshrimp update settings --check off)`;
    if (!this.o.scheduler) return `${channel} channel; no daily check without a data dir`;
    return `daily check at ${checkTime(s, this.o.hubId)} with GitHub (api.github.com, no account), ${channel} channel (openshrimp update settings --check off)`;
  }
}

/** The newest release seen on the channels a hub on `channel` follows, if newer than the hub. */
export function available(
  seen: Partial<Record<ReleaseChannel, Seen>>,
  channel: ReleaseChannel,
  hub: HubVersion,
): (Seen & { channel: ReleaseChannel }) | null {
  const channels: ReleaseChannel[] = channel === "stable" ? ["stable"] : ["stable", "prerelease"];
  let best: (Seen & { channel: ReleaseChannel }) | null = null;
  for (const c of channels) {
    const s = seen[c];
    if (s && (!best || s.order > best.order)) best = { ...s, channel: c };
  }
  return best && best.order > hub.order ? best : null;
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
        ? "Automatic updates are on. This version of the hub does not install updates by itself yet; it keeps the choice for when it does."
        : "Automatic updates are off: an update waits for your yes.",
    );
  if (out.length && !hasKey)
    out.push("No release key is built into this hub yet, so it cannot check for releases.");
  return out.join(" ");
}
