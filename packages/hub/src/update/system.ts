import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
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
import { available, type ReleaseChecks } from "./checks.ts";
import type { FetchPolicy } from "./fetch-verify.ts";
import type { FirmwareKey } from "./firmware-key.ts";
import type { HubFirmware } from "./hub-firmware.ts";
import { installRelease, type InstallResult } from "./install.ts";
import { isProven, launchWords, readLaunch } from "./install-root.ts";
import { dropStaged, promoteFirmware, stageFirmware, type StagedBoard } from "./stage.ts";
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
 * 2. **Hub first:** the release's verified index; its firmware staged (stage.ts: a pre-release's
 *    re-signed with this hub's key); the hub installed beside this one (install.ts); `current`
 *    switched; the hub exits 75 and its launcher starts the new release on trial.
 * 3. **The new hub resumes the run** from `updates/state.json` once it proved itself (its health
 *    mark): the staged firmware becomes the hub's own (`<data dir>/firmware/`), then **the shrimps,
 *    one at a time**, each offered the image as the owner's command (`origin` `owner`: the Yes was
 *    given; the shrimp asks nothing, and still waits for idle and its power rule).
 * 4. **The ends:** a shrimp that **rolls back stops the rest** (`stopped`); a hub that **goes back**
 *    (the launcher's trial) **touches no shrimp** (`went-back`); a failure before the switch
 *    changes nothing (`failed`). A shrimp that is **away, below the power rule or busy waits**: it
 *    goes to the back, the others go on, and it is offered again when it signs in (and every
 *    {@link RETRY_MS} while it is connected); a run where only such shrimps are left is `waiting`,
 *    for as long as it takes, and a newer release's Yes replaces it.
 *
 * **Restarts:** the run is written before every step that can end the process; a hub that starts
 * finds it and resumes it, or ends it in words (`resume`).
 *
 * **Later** holds the question until the next local midnight (automatic updates wait too).
 */

/** A shrimp that waits (below the power rule, busy) is offered again this often while connected. */
export const RETRY_MS = 15 * 60_000;
/** How often the new hub looks for its health mark before the shrimps' turn. */
export const PROOF_POLL_MS = 5_000;
/** The format of the system update's part of `updates/state.json`. */
export const SYSTEM_FORMAT = 1;

interface ShrimpRec {
  name: string;
  key: string;
  step: SystemShrimpStep;
  text: string;
  /** The device update under way (updates.ts), while `updating`. */
  update?: number;
  /** Waiting: offered again from then (0: when it signs in). */
  retryAt?: number;
  /** The board image tried (an index into the run's boards). */
  board?: number;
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

interface Stored {
  later: { version: string; until: number } | null;
  run: Run | null;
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
  if (v.update !== undefined) {
    if (!u32(v.update)) return null;
    s.update = v.update;
  }
  if (v.retryAt !== undefined) {
    if (!time(v.retryAt)) return null;
    s.retryAt = v.retryAt;
  }
  if (v.board !== undefined) {
    if (!u32(v.board)) return null;
    s.board = v.board;
  }
  return s;
}

/**
 * The system update's part of `updates/state.json`, read field by field: what does not read is
 * no run (never a guess at one), said once in the log. `later` reads on its own.
 */
export function readStored(v: unknown): { stored: Stored; bad: string[] } {
  const stored: Stored = { later: null, run: null };
  const bad: string[] = [];
  if (v === undefined || v === null) return { stored, bad };
  if (!obj(v) || !u32(v.v) || v.v < 1) return { stored, bad: ["system"] };
  if (v.later !== undefined && v.later !== null) {
    const l = v.later;
    if (obj(l) && str(l.version, 32) && time(l.until))
      stored.later = { version: l.version, until: l.until };
    else bad.push("system.later");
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
  private stored: Stored = { later: null, run: null };
  private unhook: () => void = () => {};
  private proofTimer: () => void = () => {};
  private retryTimer: () => void = () => {};
  /** The question last said as an event (its version), so it is said once. */
  private asked: string | null = null;
  /** The hub step runs in this process (a second Yes meanwhile is refused). */
  private stepping = false;
  private stopped = false;
  private warnedAutomatic: string | null = null;

  constructor(private readonly o: SystemUpdateOptions) {}

  private get firmwareDir(): string {
    return join(this.o.dataDir ?? "", "firmware");
  }

  /** Reads the run, hooks into the shrimps' updates, and resumes (or ends) what it finds. */
  start(): void {
    const { stored, bad } = readStored(this.o.checks.file.system);
    if (bad.length)
      this.o.log(
        `system update: ${this.o.checks.file.file}: ${bad.join(", ")} did not read; no run is resumed (it is written anew by the next one)`,
      );
    this.stored = stored;
    this.unhook = this.o.updates.hook({
      ended: (e) => queueMicrotask(() => this.ended(e)),
      connected: (p) => queueMicrotask(() => this.connected(p)),
    });
    this.o.checks.attach(this);
    this.resume();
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

  // ---------- the state ----------

  private get run(): Run | null {
    return this.stored.run;
  }

  /** The question ("Update to 0.4.0? · hub + 2 shrimps"), or null. */
  question(): SystemUpdateState["question"] {
    if (!this.can().ok) return null;
    const run = this.run;
    if (isActive(run) || this.stepping) return null;
    const channel = this.o.checks.settings().channel;
    const a = available(this.o.checks.file.state.seen, channel, this.o.version);
    if (!a || !a.comparable) return null;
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

  state(): SystemUpdateState {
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
    };
  }

  private save(): void {
    this.o.checks.file.saveSystem({ v: SYSTEM_FORMAT, ...this.stored });
  }

  private emit(e: SystemUpdateEvent): void {
    try {
      this.o.onEvent?.(e);
    } catch (err) {
      this.o.log(`system update: an event's listener failed: ${(err as Error).message}`);
    }
  }

  /** The run's sentence, kept and logged. */
  private say(text: string): void {
    const r = this.run;
    if (r) r.text = text;
    this.o.log(`system update: ${text}`);
  }

  // ---------- the owner's operations ----------

  /**
   * The Yes: `version` the release the owner saw (null: the newest found). Refused while a run
   * holds the hub or a shrimp, and on a hub that does not install itself. Answers once the run
   * started; it goes on in the background (`state`, the events).
   */
  approve(o: { version: string | null; by: "owner" | "automatic"; who: string }): SystemAnswer {
    const can = this.can();
    if (!can.ok) return { ok: false, code: "unavailable", text: can.text };
    const run = this.run;
    if (isActive(run) || this.stepping)
      return {
        ok: false,
        code: "refused",
        text: `An update to ${run?.version ?? "a release"} runs already (${run?.text ?? "the hub's step"}). One at a time: it ends, or openshrimp update cancel stops it.`,
      };
    const a = available(
      this.o.checks.file.state.seen,
      this.o.checks.settings().channel,
      this.o.version,
    );
    const version = o.version ?? a?.version ?? null;
    if (!version)
      return {
        ok: false,
        code: "refused",
        text: `Nothing newer than this hub (${this.o.version.version}) was found: openshrimp update check looks again.`,
      };
    if (run?.phase === "waiting") {
      if (run.version === version)
        return {
          ok: false,
          code: "refused",
          text: `The update to ${version} runs already: it waits for ${waitingNames(run)}. openshrimp update cancel stops it.`,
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
    this.say(
      `${o.by === "automatic" ? "Automatic update" : "Update"} to ${version} (${o.who}): the hub first, then ${this.stored.run.shrimps.length} shrimp(s).`,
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
    const until = nextLocalDay(this.o.clock.now());
    this.stored.later = { version, until };
    this.save();
    this.o.log(`system update: Later for ${version} (${o.who}): asked again after midnight`);
    this.emit({ step: "later", version, until });
    return { ok: true, until, text: `Later: ${version} is asked about again tomorrow.` };
  }

  /**
   * Stops the run: the shrimps not started yet are not started; the update of the shrimp under
   * way is withdrawn (unless it restarts into it already). The hub's own step, once begun, runs
   * to its restart: it is never stopped half-way.
   */
  cancel(who: string): SystemAnswer {
    const run = this.run;
    if (!run || isEnd(run.phase)) return { ok: false, code: "refused", text: "No update runs." };
    if (run.phase === "hub" || run.phase === "restarting" || this.stepping)
      return {
        ok: false,
        code: "refused",
        text: `The hub is being updated to ${run.version} now; that is never stopped half-way. Once it restarted, cancel stops the shrimps.`,
      };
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
    const r = this.approve({ version: q.version, by: "automatic", who: "automatic updates" });
    if (!r.ok) this.o.log(`system update: automatic update not started: ${r.text}`);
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
      if (this.current(id))
        this.failRun(
          `The update stopped before the hub's switch: ${(e as Error).message}. Nothing changed.`,
        );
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
    if (index.order < hub.order || (index.order === hub.order && index.version !== hub.version))
      return this.failRun(
        `This hub runs ${hub.version}, newer than ${index.version}: nothing to install.`,
      );
    this.say(`Hub first: fetching and checking ${index.version}'s firmware.`);
    this.save();
    const staged = await stageFirmware({
      index,
      firmwareDir: this.firmwareDir,
      keys: this.o.checks.releaseKeys,
      hubKey: this.o.hubKey,
      ...(this.o.policy ? { policy: this.o.policy } : {}),
      ...(this.o.repo ? { repo: this.o.repo } : {}),
      ...(this.o.checks.acceptsTestKeys ? { testKeys: true } : {}),
    });
    run = this.current(id);
    if (!run) return;
    if (!staged.ok)
      return this.failRun(`Not updated: ${staged.message}. The hub and the shrimps run as before.`);
    run.boards = staged.boards;
    if (index.version === hub.version) {
      // The hub runs this release already (installed by hand, or a run that waited was
      // replaced): only the shrimps.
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
    if (!r.ok)
      return this.failRun(
        `The hub was not updated (${r.step}): ${r.message}. The hub and the shrimps run as before.`,
      );
    run.phase = "restarting";
    run.hub = "restarting";
    this.say(
      `The hub restarts into ${index.version}; once it proved itself healthy, the shrimps follow.`,
    );
    this.save();
    this.emit({ step: "hub-restarting", version: index.version });
    this.o.restart();
  }

  // ---------- after a restart ----------

  /** At start: a run found in the state goes on, or ends in words. */
  private resume(): void {
    const run = this.run;
    if (!run || isEnd(run.phase)) return;
    const running = this.o.version.version;
    if (run.phase === "hub" || run.phase === "restarting") {
      if (running === run.version) {
        // The new release runs (on trial): the shrimps wait for its proof.
        run.phase = "restarting";
        run.hub = "on-trial";
        this.say(
          `The hub runs ${running} on trial; the shrimps follow once it proved itself healthy.`,
        );
        this.save();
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
        const l = this.o.installRoot ? readLaunch(this.o.installRoot) : null;
        const why =
          l && typeof l === "object" && l.outcome === "went-back" && l.version === run.version
            ? launchWords(l)
            : `The hub runs ${running} again, not ${run.version}.`;
        if (this.o.dataDir) dropStaged(this.firmwareDir, run.version);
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

  /** The new hub waits for its own health mark before any shrimp is touched. */
  private waitProof(): void {
    this.proofTimer();
    const run = this.run;
    if (!run || run.phase !== "restarting" || this.stopped) return;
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
    if (run.shrimps.some((s) => s.step === "updating")) return;
    const now = this.o.clock.now();
    const paired = new Set(this.o.shrimps().map((s) => s.key));
    const peers = this.o.updates.connectedPeers();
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
      if (run.phase !== "waiting") {
        run.phase = "waiting";
        this.say(`The update to ${run.version} waits for ${waitingNames(run)}.`);
        this.save();
      }
      this.scheduleRetry();
      return;
    }
    this.finish();
  }

  /** Offers `s` the release's image; true when an update started. */
  private offer(run: Run, s: ShrimpRec, peer: UpdatePeer): boolean {
    const images = run.boards.map((b) => this.o.hubFirmware.find(b.sha256));
    if (peer.image !== undefined && run.boards.some((b) => b.sha256 === peer.image)) {
      this.shrimpEnds(s, "current", `runs ${run.version}'s firmware already`);
      return false;
    }
    const at = s.board ?? 0;
    const img = images[at];
    if (!img) {
      this.shrimpEnds(
        s,
        "failed",
        run.boards.length
          ? `this hub no longer has ${run.version}'s firmware for it`
          : `${run.version} carries no firmware`,
      );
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
      s.step = "updating";
      s.update = r.id;
      delete s.retryAt;
      s.text = `updating to ${run.version} (firmware ${shortHash(img.sha256)})`;
      run.phase = "shrimps";
      this.say(`${s.name}'s turn: ${run.version}.`);
      this.emit({ step: "shrimp", name: s.name, version: run.version });
      return true;
    }
    if (/not connected/.test(r.error))
      this.wait(s, "away: it is offered the update when it is back", 0);
    else if (/being updated already/.test(r.error))
      this.wait(s, `busy: ${r.error}`, this.o.clock.now() + RETRY_MS);
    else if (/runs this image already/.test(r.error))
      this.shrimpEnds(s, "current", `runs ${run.version}'s firmware already`);
    else this.shrimpEnds(s, "failed", r.error);
    return false;
  }

  private wait(s: ShrimpRec, text: string, retryAt: number): void {
    const was = s.step;
    s.step = "waiting";
    s.text = text;
    s.retryAt = retryAt;
    delete s.update;
    if (was !== "waiting" || s.text !== text)
      this.emit({ step: "shrimp-waiting", name: s.name, text });
    this.o.log(`system update: ${s.name} waits (${text})`);
  }

  private shrimpEnds(s: ShrimpRec, step: SystemShrimpStep, text: string): void {
    s.step = step;
    s.text = text;
    delete s.update;
    delete s.retryAt;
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
    const now = this.o.clock.now();
    if (ev.kind === "proven")
      this.shrimpEnds(s, "updated", `runs ${run.version} (firmware ${ev.image})`);
    else if (ev.kind === "rolled-back") {
      this.shrimpEnds(
        s,
        "rolled-back",
        `went back from ${run.version}${ev.reason ? `: ${reasonText(ev.reason)}` : ""}`,
      );
      // A rollback stops the rollout: the image did not prove itself on a shrimp.
      this.dropRest(`not started: ${s.name} went back from ${run.version}`);
      this.end(
        "stopped",
        `Stopped: ${printable(s.name)} went back from ${run.version}${ev.reason ? ` (${reasonText(ev.reason)})` : ""}; the other shrimps were not updated. The hub runs ${run.version}.`,
      );
      return;
    } else if (ev.kind === "refused" || ev.kind === "failed") {
      const r = ev.reason;
      if (r === "battery")
        this.wait(s, "below its power rule: it starts on USB power or above 50 %", now + RETRY_MS);
      else if (r === "busy" || r === "pending" || r === "memory" || r === "stalled")
        this.wait(s, `not now: ${reasonText(r)}`, now + RETRY_MS);
      else if (r === "gone") this.wait(s, "away: it is offered the update when it is back", 0);
      else if (r === "same")
        this.shrimpEnds(s, "current", `runs ${run.version}'s firmware already`);
      else if (r === "board" && (s.board ?? 0) + 1 < run.boards.length) {
        s.board = (s.board ?? 0) + 1;
        s.step = "queued";
        delete s.update;
      } else this.shrimpEnds(s, "failed", ev.message);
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
  const skipped = by("skipped");
  if (skipped.length) parts.push(`; ${skipped.join(", ")} skipped`);
  return parts.join("");
}
