import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  BOARD_BY_MODEL,
  RELEASE_CHANNELS,
  type ReleaseChannel,
  type SystemHubStep,
  type SystemPhase,
  type SystemShrimpStep,
  type SystemUpdateEvent,
  type SystemUpdateState,
} from "@openshrimp/protocol";
import { printable } from "../device-auth.ts";
import type { Clock, Log } from "../hub.ts";
import type { HubVersion } from "../version.ts";
import { channelAllows } from "./channel.ts";
import { available, type ReleaseChecks } from "./checks.ts";
import type { FetchPolicy } from "./fetch-verify.ts";
import type { FirmwareKey } from "./firmware-key.ts";
import type { HubFirmware } from "./hub-firmware.ts";
import { installRelease, type InstallResult } from "./install.ts";
import { isProven, launchWords, readLaunch, RELEASES } from "./install-root.ts";
import {
  dropStaged,
  finishPromotions,
  promoteFirmware,
  stageFirmware,
  type StagedBoard,
} from "./stage.ts";
import { reasonText, shortHash, type UpdateEnd, type UpdatePeer, type Updates } from "./updates.ts";
import type { VerifiedIndex } from "./verified.ts";

/**
 * **The system update** (epic #227, task K, #237; ADR 0015, section 6): one version, one Yes,
 * the hub first, then every shrimp, one after another.
 *
 * 1. **The Yes** comes from the owner (`openshrimp update install`, the phone's Update:
 *    `updates-start`) or from **automatic updates** at the daily check's time (the owner's
 *    standing Yes, off by default). Only a `release` install of the hub, under its launcher,
 *    updates itself: a checkout, a Nix build or an install the hub cannot place is refused in
 *    words (ADR 0015, open point 8: update it your way), and nothing runs for its shrimps either.
 *    **The channel rule** (channel.ts) holds at every step: a pre-release only while the hub
 *    follows the pre-release channel.
 * 2. **Hub first:** the release's verified index; its firmware staged (stage.ts: a pre-release's
 *    re-signed with this hub's key); the hub installed beside this one (install.ts); `current`
 *    switched; the hub exits 75 and its launcher starts the new release on trial.
 * 3. **The new hub resumes the run** from `updates/state.json` once it proved itself (its health
 *    mark, within {@link PROOF_LIMIT_MS}): the staged firmware becomes the hub's own
 *    (`<data dir>/firmware/`), then **the shrimps, one at a time**, each offered the image as the
 *    owner's command (`origin` `owner`: the Yes was given; the shrimp asks nothing, and still
 *    waits for idle and its power rule). **Only up:** a shrimp whose firmware is as new as the
 *    image (another build of the same order) or newer is left as it is, in words; with automatic
 *    updates, so is one that does not say its order.
 * 4. **The ends:** a shrimp that **rolls back stops the rest** (`stopped`); a hub that **goes back**
 *    (the launcher's trial) **touches no shrimp** (`went-back`); a failure before the switch
 *    changes nothing (`failed`). A shrimp that is **away, below the power rule or busy waits**: it
 *    goes to the back, the others go on, and it is offered again when it signs in (and, while it
 *    is connected, after {@link RETRY_STEPS_MS}); a run where only such shrimps are left is
 *    `waiting`, for as long as it takes, and a newer release's Yes replaces it.
 * 5. **A release that went back, failed here or stopped the shrimps is remembered** (`failed`):
 *    it is not asked about again, nor installed automatically, until a newer release appears; a
 *    shrimp that went back from it is not offered it again by a system update.
 *
 * **Restarts:** the run is written before every step that can end the process; a hub that starts
 * finds it and resumes it, or ends it in words (`resume`).
 *
 * **Later** holds the question until the next local midnight (automatic updates wait too).
 */

/** A shrimp that waits (below the power rule, busy) is offered again after these, while connected: then hourly. */
export const RETRY_STEPS_MS = [15 * 60_000, 30 * 60_000, 60 * 60_000] as const;
/** The first wait of {@link RETRY_STEPS_MS}. */
export const RETRY_MS = RETRY_STEPS_MS[0];
/** How often the new hub looks for its health mark before the shrimps' turn. */
export const PROOF_POLL_MS = 5_000;
/**
 * How long the new hub waits for its health mark: the launcher's trial (5 minutes) and a margin.
 * A hub still running without it after that ends the run in words.
 */
export const PROOF_LIMIT_MS = 7 * 60_000;
/** The format of the system update's part of `updates/state.json`. */
export const SYSTEM_FORMAT = 1;
/**
 * An error of this machine, not of the release (a full or read-only disk, no access): such a
 * failure is not held against the release.
 */
const MACHINE_FAULT = /\b(ENOSPC|EDQUOT|EIO|EROFS|EACCES|EPERM)\b/;
/** How many releases that failed here are remembered. */
const FAILED_KEPT = 8;

/** The wait before the `tries`-th offer again (1: the first). */
export const retryDelay = (tries: number): number =>
  RETRY_STEPS_MS[Math.min(Math.max(tries, 1), RETRY_STEPS_MS.length) - 1]!;

interface ShrimpRec {
  name: string;
  key: string;
  step: SystemShrimpStep;
  text: string;
  /** The device update under way (updates.ts), while `updating`. */
  update?: number;
  /** Waiting: offered again from then (0: when it signs in). */
  retryAt?: number;
  /** Offers again so far while it waits (for the back-off). */
  tries?: number;
}

interface Run {
  id: string;
  version: string;
  /** The release's order and channel, once its index was read (0 before). */
  order: number;
  channel: ReleaseChannel;
  from: string;
  by: "owner" | "automatic";
  who: string;
  started: number;
  ended: number | null;
  phase: SystemPhase;
  hub: SystemHubStep;
  boards: StagedBoard[];
  shrimps: ShrimpRec[];
  text: string;
}

/** A release that went back, failed here, or stopped the shrimps (a shrimp went back from it). */
interface Failed {
  version: string;
  order: number;
  why: "went-back" | "failed" | "stopped";
  text: string;
  at: number;
  /** The shrimps (keys) that went back from its firmware. */
  shrimps: string[];
}

interface Stored {
  later: { version: string; until: number } | null;
  run: Run | null;
  failed: Failed[];
}

const ENDS: readonly SystemPhase[] = [
  "done",
  "stopped",
  "went-back",
  "failed",
  "cancelled",
  "replaced",
];
const isEnd = (p: SystemPhase) => ENDS.includes(p);
/** A run that holds the hub or a shrimp now: a second Yes is refused. */
const isActive = (r: Run | null) =>
  !!r && (r.phase === "hub" || r.phase === "restarting" || r.phase === "shrimps");

const PHASES: readonly string[] = [
  "hub",
  "restarting",
  "shrimps",
  "waiting",
  ...ENDS,
] satisfies readonly SystemPhase[];
const HUB_STEPS: readonly string[] = [
  "staging",
  "installing",
  "restarting",
  "on-trial",
  "updated",
  "went-back",
  "failed",
  "skipped",
] satisfies readonly SystemHubStep[];
const SHRIMP_STEPS: readonly string[] = [
  "queued",
  "updating",
  "waiting",
  "updated",
  "current",
  "failed",
  "rolled-back",
  "not-started",
  "skipped",
] satisfies readonly SystemShrimpStep[];

type Raw = Record<string, unknown>;
const str = (v: unknown, max = 200): v is string => typeof v === "string" && v.length <= max;
const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const u32 = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
const obj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);

function readBoard(v: unknown): StagedBoard | null {
  if (!obj(v)) return null;
  if (
    !str(v.board, 32) ||
    !str(v.sha256, 64) ||
    !/^[0-9a-f]{64}$/.test(v.sha256) ||
    !str(v.version, 32) ||
    !u32(v.order) ||
    (v.signer !== "release" && v.signer !== "hub")
  )
    return null;
  return { board: v.board, sha256: v.sha256, version: v.version, order: v.order, signer: v.signer };
}

function readShrimp(v: unknown): ShrimpRec | null {
  if (!obj(v)) return null;
  if (!str(v.name, 64) || !str(v.key, 128) || !SHRIMP_STEPS.includes(v.step as string)) return null;
  if (!str(v.text, 500)) return null;
  const s: ShrimpRec = { name: v.name, key: v.key, step: v.step as SystemShrimpStep, text: v.text };
  for (const f of ["update", "tries"] as const)
    if (v[f] !== undefined) {
      if (!u32(v[f])) return null;
      s[f] = v[f];
    }
  if (v.retryAt !== undefined) {
    if (!time(v.retryAt)) return null;
    s.retryAt = v.retryAt;
  }
  return s;
}

function readFailed(v: unknown): Failed | null {
  if (!obj(v)) return null;
  if (
    !str(v.version, 32) ||
    !u32(v.order) ||
    (v.why !== "went-back" && v.why !== "failed" && v.why !== "stopped") ||
    !str(v.text, 1000) ||
    !time(v.at) ||
    !Array.isArray(v.shrimps) ||
    v.shrimps.length > 256 ||
    !v.shrimps.every((k) => str(k, 128))
  )
    return null;
  return {
    version: v.version,
    order: v.order,
    why: v.why,
    text: v.text,
    at: v.at,
    shrimps: v.shrimps as string[],
  };
}

/**
 * The system update's part of `updates/state.json`, read field by field: what does not read is
 * no run (never a guess at one), said once in the log. A format other than
 * {@link SYSTEM_FORMAT} (a newer release wrote it, and the launcher went back to this one) is
 * foreign: no run, and the hub leaves it as it is until the owner starts or holds an update.
 */
export function readStored(v: unknown): { stored: Stored; bad: string[] } {
  const stored: Stored = { later: null, run: null, failed: [] };
  const bad: string[] = [];
  if (v === undefined || v === null) return { stored, bad };
  if (!obj(v)) return { stored, bad: ["system"] };
  if (v.v !== SYSTEM_FORMAT)
    return {
      stored,
      bad: [
        u32(v.v) && v.v > SYSTEM_FORMAT
          ? `system (format ${v.v}, newer than this hub reads: ${SYSTEM_FORMAT})`
          : "system",
      ],
    };
  if (v.later !== undefined && v.later !== null) {
    const l = v.later;
    if (obj(l) && str(l.version, 32) && time(l.until))
      stored.later = { version: l.version, until: l.until };
    else bad.push("system.later");
  }
  if (v.failed !== undefined) {
    const f = Array.isArray(v.failed) && v.failed.length <= 64 ? v.failed.map(readFailed) : null;
    if (f && f.every((x) => x)) stored.failed = (f as Failed[]).slice(0, FAILED_KEPT);
    else bad.push("system.failed");
  }
  if (v.run !== undefined && v.run !== null) {
    const r = v.run;
    const boards = obj(r) && Array.isArray(r.boards) ? r.boards.map(readBoard) : null;
    const shrimps = obj(r) && Array.isArray(r.shrimps) ? r.shrimps.map(readShrimp) : null;
    if (
      obj(r) &&
      str(r.id, 32) &&
      str(r.version, 32) &&
      u32(r.order) &&
      (RELEASE_CHANNELS as readonly unknown[]).includes(r.channel) &&
      str(r.from, 32) &&
      (r.by === "owner" || r.by === "automatic") &&
      str(r.who, 100) &&
      time(r.started) &&
      (r.ended === null || time(r.ended)) &&
      PHASES.includes(r.phase as string) &&
      HUB_STEPS.includes(r.hub as string) &&
      str(r.text, 1000) &&
      boards?.every((b) => b) &&
      shrimps?.every((s) => s) &&
      shrimps.length <= 256 &&
      boards.length <= 16
    )
      stored.run = {
        id: r.id,
        version: r.version,
        order: r.order,
        channel: r.channel as ReleaseChannel,
        from: r.from,
        by: r.by,
        who: r.who,
        started: r.started,
        ended: r.ended as number | null,
        phase: r.phase as SystemPhase,
        hub: r.hub as SystemHubStep,
        boards: boards as StagedBoard[],
        shrimps: shrimps as ShrimpRec[],
        text: r.text,
      };
    else bad.push("system.run");
  }
  return { stored, bad };
}

/** The next local midnight after `now` (ms): "Later" holds until then. */
export function nextLocalDay(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

const KIND_WORDS: Record<HubVersion["kind"], string> = {
  release: "a release install",
  checkout: "a git checkout",
  nix: "a Nix build",
  unknown: "an install it cannot place",
};

export interface SystemUpdateOptions {
  checks: ReleaseChecks;
  version: HubVersion;
  /** The release install's root when this hub runs under its launcher; else null. */
  installRoot: string | null;
  dataDir: string | null;
  updates: Updates;
  /** The hub's own firmware (`<data dir>/firmware/`), where the shrimps' images come from. */
  hubFirmware: HubFirmware;
  /** The paired shrimps (not phones, not simulators), in pairing order. */
  shrimps: () => { name: string; key: string }[];
  /** This hub's firmware key, made when there is none (a pre-release's firmware needs it). */
  hubKey: () => Promise<FirmwareKey>;
  /** Its key id (hex), when it has one. */
  hubKeyId: () => string | null;
  /**
   * Resolves once the hub's firmware key was read at start (the server reads it from the secret
   * store in the background): no shrimp is offered firmware before, since a hub-signed manifest
   * cannot be checked without it.
   */
  ready?: Promise<unknown>;
  clock: Clock;
  log: Log;
  /** Exit 75: the launcher starts the new `current`. */
  restart: () => void;
  /** The install step (default: `installRelease` into `installRoot`). */
  install?: (index: VerifiedIndex) => Promise<InstallResult>;
  /** How release files are fetched (tests: the fake GitHub). */
  policy?: FetchPolicy;
  repo?: string;
  /** Every event, for the owner role (`update` events) and tests. */
  onEvent?: (e: SystemUpdateEvent) => void;
}

export type SystemAnswer =
  | { ok: true; text: string; run?: string; until?: number }
  | { ok: false; code: "refused" | "conflict" | "unavailable"; text: string };

export class SystemUpdate {
  private stored: Stored = { later: null, run: null, failed: [] };
  private unhook: () => void = () => {};
  private proofTimer: () => void = () => {};
  private retryTimer: () => void = () => {};
  /** The question last said as an event (its version), so it is said once. */
  private asked: string | null = null;
  /** The hub step (or a replacing Yes's check) runs in this process: a second Yes is refused. */
  private stepping = false;
  private stopped = false;
  private warnedAutomatic: string | null = null;
  /**
   * The stored part did not read (garbage, or a newer format): nothing is written until the
   * owner starts or holds an update, so a newer release can still read what it wrote.
   */
  private untouched = false;
  /** The hub's firmware key was read (see `ready`). */
  private keyRead = true;
  /** When this process began to wait for its own health mark. */
  private proofSince = 0;
  /** Why each shrimp waits, as last said (a wait is said once, not at every offer again). */
  private readonly waitSaid = new Map<string, string>();

  constructor(private readonly o: SystemUpdateOptions) {}

  private get firmwareDir(): string {
    return join(this.o.dataDir ?? "", "firmware");
  }

  /** Reads the run, hooks into the shrimps' updates, and resumes (or ends) what it finds. */
  start(): void {
    const { stored, bad } = readStored(this.o.checks.file.system);
    if (bad.length) {
      this.untouched = true;
      this.o.log(
        `system update: ${this.o.checks.file.file}: ${bad.join(", ")} did not read; no run is resumed, and it is left as it is until an update is started or held`,
      );
    }
    this.stored = bad.length ? { later: null, run: null, failed: [] } : stored;
    if (this.o.dataDir) {
      const p = finishPromotions(this.firmwareDir, this.o.version.version);
      for (const v of p.finished)
        this.o.log(`system update: finished putting ${v}'s firmware in place (cut short before)`);
      for (const v of p.undone)
        this.o.log(
          `system update: undid putting ${v}'s firmware in place (cut short, and this hub runs ${this.o.version.version}): that board has no firmware here until the next update`,
        );
    }
    if (this.o.ready) {
      this.keyRead = false;
      const go = () => {
        this.keyRead = true;
        this.next();
      };
      this.o.ready.then(go, go);
    }
    this.unhook = this.o.updates.hook({
      ended: (e) => queueMicrotask(() => this.ended(e)),
      connected: (p) => queueMicrotask(() => this.connected(p)),
    });
    this.o.checks.attach(this);
    this.resume();
    this.reconcile();
  }

  stop(): void {
    this.stopped = true;
    this.unhook();
    this.proofTimer();
    this.retryTimer();
  }

  // ---------- what may run ----------

  /** Whether this hub can update itself and its shrimps, and why not in words. */
  can(): { ok: boolean; text: string } {
    const v = this.o.version;
    if (v.kind !== "release")
      return {
        ok: false,
        text: `This hub runs from ${KIND_WORDS[v.kind]}: it does not install releases itself; update it your way (then openshrimp device update <shrimp> <image> updates a shrimp).`,
      };
    if (!this.o.installRoot)
      return {
        ok: false,
        text: "This hub runs from a release, but not under its launcher: start it with <install root>/launcher serve to update it.",
      };
    if (!this.o.dataDir)
      return { ok: false, text: "This hub has no data dir: it keeps no firmware and no run." };
    return { ok: true, text: "One Yes updates the hub, then every shrimp." };
  }

  /** A run holds the hub or a shrimp now (a second Yes is refused). */
  busy(): boolean {
    return isActive(this.run) || this.stepping;
  }

  installs(): boolean {
    return this.can().ok;
  }

  /**
   * Why `index` may not be installed now, or null: **the channel rule** (a pre-release only
   * while the hub follows the pre-release channel, at the moment of use) and **never older**.
   */
  private indexProblem(index: VerifiedIndex): string | null {
    if (!channelAllows(this.o.checks.settings().channel, index.channel))
      return `${index.version} is a pre-release, and this hub follows the stable channel now: it installs no pre-release (openshrimp update channel prerelease switches back)`;
    const hub = this.o.version;
    if (index.order < hub.order || (index.order === hub.order && index.version !== hub.version))
      return `this hub runs ${hub.version}, newer than ${index.version}: nothing to install`;
    return null;
  }

  // ---------- the state ----------

  private get run(): Run | null {
    return this.stored.run;
  }

  /** The release `version`, when it went back, failed here or stopped the shrimps. */
  private failedRelease(version: string): Failed | null {
    return this.stored.failed.find((f) => f.version === version) ?? null;
  }

  /** The newest release on the hub's channel that is newer than the hub, or null. */
  private newest() {
    const a = available(
      this.o.checks.file.state.seen,
      this.o.checks.settings().channel,
      this.o.version,
    );
    return a && a.comparable ? a : null;
  }

  /** The question ("Update to 0.4.0? · hub + 2 shrimps"), or null. */
  question(): SystemUpdateState["question"] {
    if (!this.can().ok) return null;
    const run = this.run;
    if (isActive(run) || this.stepping) return null;
    const a = this.newest();
    if (!a) return null;
    // A release that went back or failed here is not asked about again (until a newer one).
    if (this.failedRelease(a.version)) return null;
    // A run that waits for a shrimp holds its own version; a newer one may replace it.
    if (run?.phase === "waiting" && run.version === a.version) return null;
    const l = this.stored.later;
    if (l && l.version === a.version && this.o.clock.now() < l.until) return null;
    const shrimps = this.o.shrimps().map((s) => s.name);
    const n = shrimps.length;
    return {
      version: a.version,
      channel: a.channel,
      scope: { hub: true, shrimps },
      text: `Update to ${a.version}? The hub first, then ${n === 0 ? "no shrimp" : n === 1 ? `${shrimps[0]}` : `${n} shrimps, one after another`}.`,
    };
  }

  /** The newest release, held back because it went back or failed here. */
  private held(): SystemUpdateState["held"] {
    if (!this.can().ok) return null;
    const a = this.newest();
    const f = a ? this.failedRelease(a.version) : null;
    if (!a || !f) return null;
    return {
      version: a.version,
      text: `${a.version} did not work here on ${new Date(f.at).toISOString().slice(0, 10)}: ${f.text} It is not asked about again until a newer release; openshrimp update install ${a.version} tries it once more.`,
    };
  }

  /** The shrimps the last run left behind on the hub's own version (firmware only). */
  rest(): SystemUpdateState["rest"] {
    const run = this.run;
    if (!run || !isEnd(run.phase) || this.stepping || !this.can().ok) return null;
    if (run.version !== this.o.version.version || run.phase === "replaced") return null;
    // The channel rule: no Yes is shown for a pre-release's firmware on a hub that follows stable.
    if (!channelAllows(this.o.checks.settings().channel, run.channel)) return null;
    // The hub itself failed with it here (no proof in time): no Yes for its firmware.
    if (this.failedRelease(run.version)?.why === "failed") return null;
    const paired = new Set(this.o.shrimps().map((s) => s.key));
    const behind = run.shrimps.filter((s) => s.step === "not-started" && paired.has(s.key));
    if (!behind.length) return null;
    const names = behind.map((s) => printable(s.name));
    return {
      version: run.version,
      shrimps: names,
      text: `${names.join(", ")} ${names.length === 1 ? "does" : "do"} not run ${run.version} yet: openshrimp update install ${run.version} updates ${names.length === 1 ? "it" : "them"} (firmware only).`,
    };
  }

  state(): SystemUpdateState {
    this.reconcile();
    const r = this.run;
    const l = this.stored.later;
    return {
      question: this.question(),
      later: l && this.o.clock.now() < l.until ? { ...l } : null,
      run: r
        ? {
            id: r.id,
            version: r.version,
            from: r.from,
            by: r.by,
            who: r.who,
            started: r.started,
            ended: r.ended,
            phase: r.phase,
            hub: r.hub,
            shrimps: r.shrimps.map((s) => ({ name: s.name, step: s.step, text: s.text })),
            text: r.text,
          }
        : null,
      can: this.can(),
      held: this.held(),
      rest: this.rest(),
    };
  }

  private save(): void {
    if (this.untouched) return;
    this.o.checks.file.saveSystem({ v: SYSTEM_FORMAT, ...this.stored });
  }

  /** The owner starts or holds an update: what did not read is replaced from now on. */
  private claim(who: string): void {
    if (!this.untouched) return;
    this.untouched = false;
    this.o.log(
      `system update: ${this.o.checks.file.file}: the part that did not read is replaced (${who})`,
    );
  }

  private emit(e: SystemUpdateEvent): void {
    try {
      this.o.onEvent?.(e);
    } catch (err) {
      this.o.log(`system update: an event's listener failed: ${(err as Error).message}`);
    }
  }

  /** The run's sentence, kept and logged (not logged when `quiet`). */
  private say(text: string, quiet = false): void {
    const r = this.run;
    if (r) r.text = text;
    if (!quiet) this.o.log(`system update: ${text}`);
  }

  /** Remembers `run`'s release as one that went back, failed here or stopped the shrimps. */
  private remember(run: Run, why: Failed["why"], text: string, shrimp?: string): void {
    const before = this.failedRelease(run.version);
    const shrimps = [...new Set([...(before?.shrimps ?? []), ...(shrimp ? [shrimp] : [])])];
    this.stored.failed = [
      { version: run.version, order: run.order, why, text, at: this.o.clock.now(), shrimps },
      ...this.stored.failed.filter((f) => f.version !== run.version),
    ].slice(0, FAILED_KEPT);
  }

  /**
   * A health mark that came after the run gave up on it (the 7 minutes): the hub runs that
   * release, proven, so it is not held as failed here; `rest` offers its firmware to the
   * shrimps (the run marked them not started).
   */
  private reconcile(): void {
    const run = this.run;
    const running = this.o.version.version;
    if (!run || run.phase !== "failed" || run.version !== running || !this.o.installRoot) return;
    const f = this.failedRelease(running);
    if (!f || f.why !== "failed" || !isProven(this.o.installRoot, running)) return;
    this.stored.failed = this.stored.failed.filter((x) => x !== f);
    this.o.log(
      `system update: ${running} proved itself after all (its health mark came late): it is not held back`,
    );
    this.save();
  }

  /**
   * **The channel rule after the install** (channel.ts): a run whose release is a pre-release
   * ends once the hub follows the stable channel. Its staged firmware goes, no further shrimp
   * is offered it. True when the run ended.
   */
  private offChannel(run: Run, words = ""): boolean {
    if (channelAllows(this.o.checks.settings().channel, run.channel)) return false;
    if (this.o.dataDir) dropStaged(this.firmwareDir, run.version);
    this.dropRest("not started: the hub follows the stable channel now");
    this.end(
      "failed",
      `Ended: the hub follows the stable channel now, and ${run.version} is a pre-release: its firmware is given to no further shrimp${words}; ${doneWords(run)}.`,
    );
    return true;
  }

  // ---------- the owner's operations ----------

  /**
   * The Yes: `version` the release the owner saw (null: the newest found). Refused while a run
   * holds the hub or a shrimp, and on a hub that does not install itself. Answers once the run
   * started; it goes on in the background (`state`, the events). A Yes that would replace a
   * waiting run checks the new release first: a Yes that cannot run leaves the waiting run be.
   */
  async approve(o: {
    version: string | null;
    by: "owner" | "automatic";
    who: string;
  }): Promise<SystemAnswer> {
    const can = this.can();
    if (!can.ok) return { ok: false, code: "unavailable", text: can.text };
    const run = this.run;
    if (isActive(run) || this.stepping)
      return {
        ok: false,
        code: "refused",
        text: `An update to ${run?.version ?? "a release"} runs already (${run?.text || "the hub's step"}). One at a time: it ends, or openshrimp update cancel stops it.`,
      };
    const version = o.version ?? this.newest()?.version ?? null;
    if (!version)
      return {
        ok: false,
        code: "refused",
        text: `Nothing newer than this hub (${this.o.version.version}) was found: openshrimp update check looks again.`,
      };
    const failed = this.failedRelease(version);
    if (failed && o.by === "automatic")
      return {
        ok: false,
        code: "refused",
        text: `${failed.text} Automatic updates do not try it again.`,
      };
    if (run?.phase === "waiting") {
      if (run.version === version)
        return {
          ok: false,
          code: "refused",
          text: `The update to ${version} runs already: it waits for ${waitingNames(run)}. openshrimp update cancel stops it.`,
        };
      // Checked before the waiting run is given up: a Yes that cannot run changes nothing.
      this.stepping = true;
      let found: Awaited<ReturnType<ReleaseChecks["indexFor"]>>;
      try {
        found = await this.o.checks.indexFor(version, o.who);
      } catch (e) {
        found = { text: (e as Error).message };
      } finally {
        this.stepping = false;
      }
      const why =
        "index" in found ? this.indexProblem(found.index) : found.text.replace(/[.\s]+$/, "");
      if (this.run !== run || run.phase !== "waiting" || this.stopped)
        return {
          ok: false,
          code: "conflict",
          text: `The update to ${run.version} changed meanwhile: look again.`,
        };
      if (why)
        return {
          ok: false,
          code: "refused",
          text: `Not started: ${why}. The update to ${run.version} goes on waiting for ${waitingNames(run)}.`,
        };
      run.phase = "replaced";
      run.ended = this.o.clock.now();
      for (const s of run.shrimps)
        if (s.step === "waiting" || s.step === "queued") {
          s.step = "not-started";
          s.text = `not started: ${version} replaced ${run.version}`;
        }
      this.say(
        `The update to ${run.version} was replaced by ${version} before every shrimp had it.`,
      );
      this.emit({ step: "ended", phase: "replaced", text: run.text });
    }
    this.claim(o.who);
    this.waitSaid.clear();
    const now = this.o.clock.now();
    this.stored.run = {
      id: randomBytes(6).toString("hex"),
      version,
      order: 0,
      channel: this.o.checks.settings().channel,
      from: this.o.version.version,
      by: o.by,
      who: o.who,
      started: now,
      ended: null,
      phase: "hub",
      hub: "staging",
      boards: [],
      shrimps: this.o.shrimps().map((s) => ({
        name: s.name,
        key: s.key,
        step: "queued" as const,
        text: "waits for its turn",
      })),
      text: "",
    };
    this.stored.later = null;
    const firmwareOnly = version === this.o.version.version;
    this.say(
      `${o.by === "automatic" ? "Automatic update" : "Update"} to ${version} (${o.who}): ${firmwareOnly ? "the hub runs it already, so" : "the hub first, then"} ${this.stored.run.shrimps.length} shrimp(s).${failed ? ` ${version} ${failed.why === "went-back" ? "went back" : failed.why === "stopped" ? "stopped the shrimps" : "failed"} here before: trying it once more.` : ""}`,
    );
    this.save();
    this.emit({ step: "started", version, by: o.by });
    this.stepping = true;
    const id = this.stored.run.id;
    void this.hubStep(id).finally(() => {
      this.stepping = false;
    });
    return { ok: true, run: id, text: this.stored.run.text };
  }

  /** "Later": the question for `version` waits until the next local midnight. */
  later(o: { version: string | null; who: string }): SystemAnswer {
    if (isActive(this.run) || this.stepping)
      return {
        ok: false,
        code: "refused",
        text: "An update runs: Later is for the question before it (openshrimp update cancel stops it).",
      };
    const q = this.question();
    const version = o.version ?? q?.version ?? null;
    if (!q || version !== q.version)
      return {
        ok: false,
        code: "conflict",
        text: q
          ? `The update on offer is ${q.version}, not ${version}.`
          : "No update is on offer now.",
      };
    this.claim(o.who);
    const until = nextLocalDay(this.o.clock.now());
    this.stored.later = { version, until };
    this.save();
    this.o.log(`system update: Later for ${version} (${o.who}): asked again after midnight`);
    this.emit({ step: "later", version, until });
    return { ok: true, until, text: `Later: ${version} is asked about again tomorrow.` };
  }

  /** The channel changed: a Later was for the other channel's release. */
  channelChanged(): void {
    if (this.stored.later) {
      this.stored.later = null;
      this.save();
    }
    // A run on a pre-release ends at once when the hub follows stable now (the hub's own step
    // checks before its restart; an offer under way finishes first).
    const run = this.run;
    if (!run || isEnd(run.phase) || this.stepping) return;
    if (channelAllows(this.o.checks.settings().channel, run.channel)) return;
    if (run.phase === "restarting") this.waitProof();
    else this.next();
  }

  /**
   * Stops the run: the shrimps not started yet are not started; the update of the shrimp under
   * way is withdrawn (unless it restarts into it already). The hub's own step, once begun, runs
   * to its restart: it is never stopped half-way. Once the new release runs (on trial), cancel
   * ends the run before any shrimp is touched.
   */
  cancel(who: string): SystemAnswer {
    const run = this.run;
    if (!run || isEnd(run.phase)) return { ok: false, code: "refused", text: "No update runs." };
    const onTrial = run.phase === "restarting" && this.o.version.version === run.version;
    if (this.stepping || run.phase === "hub" || (run.phase === "restarting" && !onTrial))
      return {
        ok: false,
        code: "refused",
        text: `The hub is being updated to ${run.version} now; that is never stopped half-way. Once it restarted, cancel stops the shrimps.`,
      };
    if (onTrial) {
      this.dropRest("cancelled");
      if (this.o.dataDir) dropStaged(this.firmwareDir, run.version);
      this.end(
        "cancelled",
        `Cancelled (${who}): the hub runs ${run.version} (on trial until it proved itself); no shrimp was touched, and its firmware stays as it was.`,
      );
      return { ok: true, text: run.text };
    }
    for (const s of run.shrimps) {
      if (s.step === "updating" && s.update !== undefined) this.o.updates.cancel(s.update);
      if (s.step === "queued" || s.step === "waiting" || s.step === "updating") {
        s.step = s.step === "updating" ? "failed" : "not-started";
        s.text = "cancelled";
      }
    }
    this.end("cancelled", `Cancelled (${who}): the hub runs ${run.version}; ${doneWords(run)}.`);
    return { ok: true, text: run.text };
  }

  /** The daily check ended: automatic updates install what it found, at its time. */
  afterDailyCheck(): void {
    const s = this.o.checks.settings();
    if (!s.automatic) return;
    const can = this.can();
    if (!can.ok) {
      if (this.warnedAutomatic !== can.text)
        this.o.log(`system update: automatic updates are on, but nothing runs: ${can.text}`);
      this.warnedAutomatic = can.text;
      return;
    }
    const q = this.question();
    if (!q) return;
    void this.approve({ version: q.version, by: "automatic", who: "automatic updates" }).then(
      (r) => {
        if (!r.ok) this.o.log(`system update: automatic update not started: ${r.text}`);
      },
    );
  }

  /** A check ended: a new question is said once (the moments hang on it). */
  checked(): void {
    const q = this.question();
    if (q && q.version !== this.asked) {
      this.asked = q.version;
      this.emit({ step: "question", version: q.version, scope: q.scope });
    }
  }

  // ---------- the hub's step ----------

  private failRun(text: string): void {
    const run = this.run;
    if (!run || isEnd(run.phase)) return;
    run.hub = "failed";
    if (this.o.dataDir) dropStaged(this.firmwareDir, run.version);
    for (const s of run.shrimps)
      if (s.step === "queued" || s.step === "waiting") {
        s.step = "not-started";
        s.text = "not started: the hub was not updated";
      }
    this.end("failed", text);
  }

  private end(phase: SystemPhase, text: string): void {
    const run = this.run;
    if (!run) return;
    run.phase = phase;
    run.ended = this.o.clock.now();
    this.say(text);
    this.save();
    this.retryTimer();
    this.proofTimer();
    this.emit({ step: "ended", phase, text });
  }

  private current(id: string): Run | null {
    const r = this.run;
    return r && r.id === id && !isEnd(r.phase) && !this.stopped ? r : null;
  }

  private async hubStep(id: string): Promise<void> {
    try {
      await this.hubStepInner(id);
    } catch (e) {
      if (this.current(id)) {
        const m = (e as Error).message;
        this.failRun(
          MACHINE_FAULT.test(m)
            ? `The update stopped before the hub's switch, a problem of this machine (not of the release): ${m}. Nothing changed; once it is fixed, the update can run again.`
            : `The update stopped before the hub's switch: ${m}. Nothing changed.`,
        );
      }
    }
  }

  private async hubStepInner(id: string): Promise<void> {
    let run = this.current(id);
    if (!run) return;
    const found = await this.o.checks.indexFor(run.version, run.who);
    run = this.current(id);
    if (!run) return;
    if (!("index" in found)) return this.failRun(`Not updated: ${found.text}`);
    const index = found.index;
    run.order = index.order;
    run.channel = index.channel;
    const hub = this.o.version;
    const problem = this.indexProblem(index);
    if (problem) return this.failRun(`Not updated: ${problem}.`);
    // A release that went back here stays in its folder and is never installed over it
    // (install.ts): said before anything is fetched, and remembered.
    const there = this.o.installRoot ? join(this.o.installRoot, RELEASES, index.version) : null;
    if (index.version !== hub.version && there && existsSync(there)) {
      const text = `${index.version} is in ${there} already but is not the current release (it went back here, or an install of it was cut short): it is not installed again; to try it once more, delete that folder.`;
      this.remember(run, "failed", text);
      return this.failRun(`Not updated: ${text}`);
    }
    this.say(`Hub first: fetching and checking ${index.version}'s firmware.`);
    this.save();
    const staged = await stageFirmware({
      index,
      firmwareDir: this.firmwareDir,
      keys: this.o.checks.releaseKeys,
      channel: this.o.checks.settings().channel,
      hubKey: this.o.hubKey,
      ...(this.o.policy ? { policy: this.o.policy } : {}),
      ...(this.o.repo ? { repo: this.o.repo } : {}),
      ...(this.o.checks.acceptsTestKeys ? { testKeys: true } : {}),
    });
    run = this.current(id);
    if (!run) return;
    if (!staged.ok) {
      const machine = staged.transient && MACHINE_FAULT.test(staged.message);
      const text = machine
        ? `Not updated, a problem of this machine (not of ${index.version}): ${staged.message}. The hub and the shrimps run as before; once it is fixed, the update can run again.`
        : `Not updated: ${staged.message}. The hub and the shrimps run as before.`;
      if (!staged.transient) this.remember(run, "failed", text);
      return this.failRun(text);
    }
    run.boards = staged.boards;
    // The channel may have changed while the firmware was fetched: the rule holds at each use.
    const after = this.indexProblem(index);
    if (after) return this.failRun(`Not updated: ${after}.`);
    if (index.version === hub.version) {
      // The hub runs this release already (installed by hand, a run a shrimp stopped, or a
      // run that waited was replaced): only the shrimps.
      run.hub = "skipped";
      promoteFirmware(this.firmwareDir, run.version);
      this.say(`The hub runs ${hub.version} already: the shrimps, one after another.`);
      this.toShrimps();
      return;
    }
    run.hub = "installing";
    this.say(`Hub first: installing ${index.version} beside ${hub.version}.`);
    this.save();
    this.emit({ step: "hub", version: index.version });
    const install =
      this.o.install ??
      ((ix: VerifiedIndex) =>
        installRelease({
          root: this.o.installRoot!,
          index: ix,
          ...(this.o.policy ? { policy: this.o.policy } : {}),
          ...(this.o.repo ? { repo: this.o.repo } : {}),
          ...(process.env.OPENSHRIMP_BUN ? { bun: process.env.OPENSHRIMP_BUN } : {}),
          log: (l) => this.o.log(`system update: ${l}`),
        }));
    const r = await install(index);
    run = this.current(id);
    if (!run) return;
    if (!r.ok) {
      // A download that did not come, the lock, or this machine's disk (full, read-only, no
      // access): tried again another day. The rest is the release's own, and remembered.
      const machine = MACHINE_FAULT.test(r.message);
      const text = machine
        ? `The hub was not updated (${r.step}): a problem of this machine, not of ${index.version}: ${r.message}. The hub and the shrimps run as before; once it is fixed, the update can run again.`
        : `The hub was not updated (${r.step}): ${r.message}. The hub and the shrimps run as before.`;
      if (!machine && r.step !== "download" && r.step !== "lock")
        this.remember(run, "failed", text);
      return this.failRun(text);
    }
    // The channel may have changed during the install: the release is `current` now and the hub
    // restarts into it all the same (it was installed before the switch), but its firmware goes
    // to no shrimp.
    const switched = this.offChannel(
      run,
      ` (it was installed before the switch and the hub restarts into it; openshrimp hub install of a stable release replaces it)`,
    );
    if (!switched) {
      run.phase = "restarting";
      run.hub = "restarting";
      this.say(
        `The hub restarts into ${index.version}; once it proved itself healthy, the shrimps follow.`,
      );
      this.save();
      this.emit({ step: "hub-restarting", version: index.version });
    }
    this.o.restart();
  }

  // ---------- after a restart ----------

  /** At start: a run found in the state goes on, or ends in words. */
  /** Why the hub runs the release it came from again: the launcher's words, if it said. */
  private wentBackWords(run: Run): string {
    const l = this.o.installRoot ? readLaunch(this.o.installRoot) : null;
    return l && typeof l === "object" && l.outcome === "went-back" && l.version === run.version
      ? launchWords(l)
      : `The hub runs ${this.o.version.version} again, not ${run.version}.`;
  }

  private resume(): void {
    const run = this.run;
    const running = this.o.version.version;
    if (run && isEnd(run.phase) && run.hub === "on-trial" && running === run.from) {
      // Ended on trial (cancelled, or the channel switched), then the launcher went back: that
      // release went back here all the same, and is remembered so.
      const why = this.wentBackWords(run);
      run.hub = "went-back";
      this.remember(run, "went-back", why);
      this.o.log(`system update: ${why}`);
      this.save();
      return;
    }
    if (!run || isEnd(run.phase)) return;
    if (run.phase === "hub" || run.phase === "restarting") {
      if (running === run.version) {
        const can = this.can();
        if (!can.ok) {
          // Not under the launcher (or no data dir): nothing can prove it, nothing would end.
          this.failRun(
            `The hub runs ${running}, but ${can.text.replace(/^This hub /, "it ")} It cannot prove itself here, so the update ended; no shrimp was touched.`,
          );
          return;
        }
        // The new release runs (on trial): the shrimps wait for its proof.
        run.phase = "restarting";
        run.hub = "on-trial";
        this.say(
          `The hub runs ${running} on trial; the shrimps follow once it proved itself healthy.`,
        );
        this.save();
        this.proofSince = this.o.clock.now();
        this.waitProof();
        return;
      }
      if (running === run.from && run.phase === "hub") {
        // Stopped before the switch: the install was cut short, nothing switched.
        this.failRun(
          `The hub stopped while it ${run.hub === "staging" ? "fetched" : "installed"} ${run.version}, before it switched: nothing changed. Start the update again.`,
        );
        return;
      }
      if (running === run.from) {
        run.hub = "went-back";
        this.dropRest("not started: the hub went back");
        const why = this.wentBackWords(run);
        if (this.o.dataDir) dropStaged(this.firmwareDir, run.version);
        this.remember(run, "went-back", why);
        this.emit({ step: "hub-went-back", version: run.version, text: why });
        this.end("went-back", `${why} No shrimp was touched.`);
        return;
      }
      this.failRun(
        `The hub runs ${running}, neither ${run.from} nor ${run.version}: the update to ${run.version} ended here.`,
      );
      return;
    }
    // The shrimps' turn (or waiting): the hub must still run the release.
    if (running !== run.version) {
      this.dropRest(`not started: the hub runs ${running} now`);
      this.end(
        "failed",
        `The hub runs ${running} now, not ${run.version}: the update ended; ${doneWords(run)}.`,
      );
      return;
    }
    for (const s of run.shrimps)
      if (s.step === "updating") {
        // Its update ended with the hub's restart: offered again (the shrimp lets a new offer
        // take over, or says it runs the image already).
        s.step = "queued";
        s.text = "offered again after the hub's restart";
        delete s.update;
      }
    this.save();
    this.next();
  }

  private dropRest(text: string): void {
    for (const s of this.run?.shrimps ?? [])
      if (s.step === "queued" || s.step === "waiting" || s.step === "updating") {
        s.step = "not-started";
        s.text = text;
      }
  }

  /**
   * The new hub waits for its own health mark before any shrimp is touched; for
   * {@link PROOF_LIMIT_MS} at most (the launcher goes back long before, unless it cannot).
   */
  private waitProof(): void {
    this.proofTimer();
    const run = this.run;
    if (!run || run.phase !== "restarting" || this.stopped) return;
    if (this.offChannel(run)) return;
    if (this.o.installRoot && isProven(this.o.installRoot, run.version)) {
      run.hub = "updated";
      this.emit({ step: "hub-updated", version: run.version });
      const moved = promoteFirmware(this.firmwareDir, run.version);
      this.say(
        `The hub runs ${run.version} and proved itself healthy${moved.length ? `; its firmware (${moved.join(", ")}) is in place` : ""}: the shrimps, one after another.`,
      );
      this.toShrimps();
      return;
    }
    if (this.o.clock.now() - this.proofSince >= PROOF_LIMIT_MS) {
      const text = `The hub runs ${run.version} but did not prove itself healthy within ${PROOF_LIMIT_MS / 60_000} minutes (no health mark), so the update ended: no shrimp was touched, and its firmware stays as it was.`;
      this.remember(run, "failed", text);
      this.dropRest("not started: the hub did not prove itself");
      this.failRun(text);
      return;
    }
    this.proofTimer = this.o.clock.later(PROOF_POLL_MS, () => this.waitProof());
  }

  // ---------- the shrimps ----------

  private toShrimps(): void {
    const run = this.run;
    if (!run) return;
    run.phase = "shrimps";
    this.save();
    this.next();
  }

  /** Offers the next shrimp its image, or waits, or ends the run. */
  private next(): void {
    const run = this.run;
    if (!run || this.stopped || (run.phase !== "shrimps" && run.phase !== "waiting")) return;
    // No offer before the hub's firmware key was read: a hub-signed image would look missing.
    if (!this.keyRead) return;
    if (run.shrimps.some((s) => s.step === "updating")) return;
    // The channel rule, before every offer: a run on a pre-release ends once the hub follows
    // stable (a shrimp that signs in days later is not given it).
    if (this.offChannel(run)) return;
    const now = this.o.clock.now();
    const paired = new Set(this.o.shrimps().map((s) => s.key));
    const peers = this.o.updates.connectedPeers();
    const wentBack = new Set(this.failedRelease(run.version)?.shrimps ?? []);
    const due = (s: ShrimpRec) =>
      s.step === "queued" ||
      (s.step === "waiting" && peers.some((p) => p.key === s.key) && (s.retryAt ?? 0) <= now);
    for (const s of [
      ...run.shrimps.filter((x) => x.step === "queued"),
      ...run.shrimps.filter((x) => x.step === "waiting"),
    ]) {
      if (!due(s)) continue;
      if (!paired.has(s.key)) {
        this.shrimpEnds(s, "skipped", "no longer paired");
        continue;
      }
      if (wentBack.has(s.key)) {
        this.shrimpEnds(
          s,
          "skipped",
          `it went back from ${run.version}'s firmware before: a system update does not offer it again (openshrimp device update ${s.name} <image> does, by hand)`,
        );
        continue;
      }
      const peer = peers.find((p) => p.key === s.key);
      if (!peer) {
        this.wait(s, "away: it is offered the update when it is back", 0);
        continue;
      }
      if (peer.firmware.startsWith("lab")) {
        this.shrimpEnds(s, "skipped", "a simulator: it takes no firmware");
        continue;
      }
      if (this.offer(run, s, peer)) {
        this.save();
        return;
      }
    }
    this.save();
    if (run.shrimps.some((s) => s.step === "updating")) return;
    const waiting = run.shrimps.filter((s) => s.step === "waiting");
    if (waiting.length) {
      const text = `The update to ${run.version} waits for ${waitingNames(run)}.`;
      if (run.phase !== "waiting" || run.text !== text) {
        run.phase = "waiting";
        this.say(text);
        this.save();
      }
      this.scheduleRetry();
      return;
    }
    this.finish();
  }

  /**
   * Whether the release's image may replace what `peer` runs, or why not. **Only up:** never
   * sideways (another image of the same order: a build the owner installed by hand) nor down
   * (newer firmware); a shrimp that does not say its order is updated by the owner's Yes only.
   */
  private notUp(run: Run, s: ShrimpRec, peer: UpdatePeer, image: StagedBoard): string | null {
    const order = peer.order;
    if (order === undefined)
      return run.by === "automatic"
        ? `its firmware does not say how new it is, so automatic updates leave it as it is (openshrimp update install ${run.version}, or openshrimp device update ${s.name} <image>)`
        : null;
    if (order > image.order)
      return `it runs newer firmware (order ${order}) than ${run.version}'s (order ${image.order}): not taken back`;
    if (order === image.order)
      return `it runs other firmware of the same order (${order}; a build installed by hand?): a system update never replaces it sideways (openshrimp device update ${s.name} <image> does)`;
    return null;
  }

  /** Offers `s` the release's image; true when an update started. */
  private offer(run: Run, s: ShrimpRec, peer: UpdatePeer): boolean {
    // Unchanged images keep their original orders, independently per board.
    // Select before comparing orders, including when resuming an older hub's run.
    const target = BOARD_BY_MODEL.get(peer.model);
    if (!target && run.boards.length > 1) {
      this.shrimpEnds(
        s,
        "skipped",
        `unknown model ${peer.model}: cannot choose between firmware images`,
      );
      return false;
    }
    // Older devices without a known model can still check a single image themselves.
    const board = target ? run.boards.find((b) => b.board === target) : run.boards[0];
    if (!board) {
      this.shrimpEnds(
        s,
        "skipped",
        `${run.version} carries no firmware${target ? " for " + target : ""}`,
      );
      return false;
    }
    if (peer.image === board.sha256) {
      this.shrimpEnds(s, "current", `runs ${run.version}'s firmware already`);
      return false;
    }
    const img = this.o.hubFirmware.find(board.sha256);
    if (!img) {
      this.shrimpEnds(
        s,
        "failed",
        `this hub no longer has ${run.version}'s firmware for ${board.board}`,
      );
      return false;
    }
    const notUp = this.notUp(run, s, peer, board);
    if (notUp) {
      this.shrimpEnds(s, "skipped", notUp);
      return false;
    }
    const loaded = img.load();
    if (typeof loaded === "string") {
      this.shrimpEnds(s, "failed", `the firmware does not read: ${loaded}`);
      return false;
    }
    // The owner's Yes was given (or automatic updates, the owner's standing Yes): `owner`, so
    // the shrimp asks nothing and installs once idle and within its power rule (ADR 0015, 2).
    const r = this.o.updates.start(peer.name, loaded, img.manifestBytes, {
      hubKeyId: this.o.hubKeyId(),
    });
    if (r.ok) {
      // A timed offer again (below the power rule, busy) is not news; a shrimp back from away is.
      const again = (s.tries ?? 0) > 0;
      s.step = "updating";
      s.update = r.id;
      delete s.retryAt;
      s.text = `updating to ${run.version} (firmware ${shortHash(img.sha256)})`;
      run.phase = "shrimps";
      this.say(`${s.name}'s turn: ${run.version}.`, again);
      if (!again) this.emit({ step: "shrimp", name: s.name, version: run.version });
      return true;
    }
    if (/not connected/.test(r.error))
      this.wait(s, "away: it is offered the update when it is back", 0);
    else if (/being updated already/.test(r.error)) this.waitAgain(s, `busy: ${r.error}`);
    else if (/runs this image already/.test(r.error))
      this.shrimpEnds(s, "current", `runs ${run.version}'s firmware already`);
    else this.shrimpEnds(s, "failed", r.error);
    return false;
  }

  /** `s` waits; a wait is said (log, event) when it begins or its reason changes, not again. */
  private wait(s: ShrimpRec, text: string, retryAt: number): void {
    s.step = "waiting";
    s.text = text;
    s.retryAt = retryAt;
    delete s.update;
    if (this.waitSaid.get(s.key) === text) return;
    this.waitSaid.set(s.key, text);
    this.emit({ step: "shrimp-waiting", name: s.name, text });
    this.o.log(`system update: ${s.name} waits (${text})`);
  }

  /** `s` waits to be offered again while connected: 15 minutes, 30, 60, then hourly. */
  private waitAgain(s: ShrimpRec, text: string): void {
    s.tries = (s.tries ?? 0) + 1;
    this.wait(s, text, this.o.clock.now() + retryDelay(s.tries));
  }

  private shrimpEnds(s: ShrimpRec, step: SystemShrimpStep, text: string): void {
    s.step = step;
    s.text = text;
    delete s.update;
    delete s.retryAt;
    delete s.tries;
    this.waitSaid.delete(s.key);
    this.o.log(`system update: ${s.name}: ${step} (${text})`);
    this.emit({ step: "shrimp-done", name: s.name, result: step, text });
  }

  private scheduleRetry(): void {
    this.retryTimer();
    const run = this.run;
    if (!run) return;
    const times = run.shrimps
      .filter((s) => s.step === "waiting" && (s.retryAt ?? 0) > 0)
      .map((s) => s.retryAt!);
    if (!times.length) return;
    const at = Math.min(...times);
    this.retryTimer = this.o.clock.later(Math.max(0, at - this.o.clock.now()), () => this.next());
  }

  /** A shrimp's update ended (updates.ts's hook). */
  private ended(e: UpdateEnd): void {
    const run = this.run;
    if (!run || this.stopped) return;
    const s = run.shrimps.find((x) => x.step === "updating" && x.update === e.id);
    if (!s) return;
    const ev = e.event;
    if (ev.kind === "proven")
      this.shrimpEnds(s, "updated", `runs ${run.version} (firmware ${ev.image})`);
    else if (ev.kind === "rolled-back") {
      const why = ev.reason ? ` (${reasonText(ev.reason)})` : "";
      this.shrimpEnds(s, "rolled-back", `went back from ${run.version}${why}`);
      // A rollback stops the rollout: the image did not prove itself on a shrimp. That shrimp
      // is not offered it again by a system update (remembered with the release).
      this.dropRest(`not started: ${s.name} went back from ${run.version}`);
      const text = `Stopped: ${printable(s.name)} went back from ${run.version}${why}; the other shrimps were not updated. The hub runs ${run.version}; openshrimp update install ${run.version} updates the others (firmware only, not ${printable(s.name)}).`;
      this.remember(
        run,
        "stopped",
        `${printable(s.name)} went back from ${run.version}${why}.`,
        s.key,
      );
      this.end("stopped", text);
      return;
    } else if (ev.kind === "refused" || ev.kind === "failed") {
      const r = ev.reason;
      if (r === "battery")
        this.waitAgain(s, "below its power rule: it starts on USB power or above 50 %");
      else if (r === "busy" || r === "pending" || r === "memory" || r === "stalled")
        this.waitAgain(s, `not now: ${reasonText(r)}`);
      else if (r === "gone") this.wait(s, "away: it is offered the update when it is back", 0);
      else if (r === "same")
        this.shrimpEnds(s, "current", `runs ${run.version}'s firmware already`);
      else this.shrimpEnds(s, "failed", ev.message);
    } else if (ev.kind === "cancelled") {
      if (s.step === "updating") this.shrimpEnds(s, "failed", "its update was cancelled");
    }
    this.save();
    this.next();
  }

  /** A shrimp signed in: one that waits is offered the update now. */
  private connected(peer: UpdatePeer): void {
    const run = this.run;
    if (!run || this.stopped || (run.phase !== "shrimps" && run.phase !== "waiting")) return;
    const s = run.shrimps.find((x) => x.key === peer.key && x.step === "waiting");
    if (!s) return;
    s.retryAt = 0;
    this.next();
  }

  private finish(): void {
    const run = this.run;
    if (!run) return;
    this.end(
      "done",
      `Updated to ${run.version}: ${run.hub === "skipped" ? "the hub ran it already" : "the hub"}${doneWords(run, true)}.`,
    );
  }
}

/** "desk (away) and lab (below its power rule)". */
function waitingNames(run: Run): string {
  return (
    run.shrimps
      .filter((s) => s.step === "waiting")
      .map((s) => `${printable(s.name)} (${s.text.split(":")[0]})`)
      .join(", ") || "no shrimp"
  );
}

/** What became of the shrimps, in words. */
function doneWords(run: Run, joined = false): string {
  const by = (step: SystemShrimpStep) =>
    run.shrimps.filter((s) => s.step === step).map((s) => printable(s.name));
  const updated = [...by("updated"), ...by("current")];
  const parts: string[] = [];
  if (joined)
    parts.push(
      updated.length
        ? ` and ${updated.length === 1 ? updated[0] : `${updated.length} shrimps`}`
        : "",
    );
  else
    parts.push(
      updated.length
        ? `${updated.join(", ")} ${updated.length === 1 ? "runs" : "run"} it`
        : "no shrimp was updated",
    );
  const failed = run.shrimps.filter((s) => s.step === "failed");
  for (const f of failed) parts.push(`; ${printable(f.name)} was not updated: ${f.text}`);
  const skipped = run.shrimps.filter((s) => s.step === "skipped");
  for (const f of skipped) parts.push(`; ${printable(f.name)} was left as it is: ${f.text}`);
  return parts.join("");
}
