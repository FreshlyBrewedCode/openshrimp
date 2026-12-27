import {
  APP_GRANTS,
  checkManifest,
  checkParams,
  mcpGrant,
  paramsJsonSchema,
  validateWidget,
  type AppManifest,
  type AppGrant,
  type Grant,
  type WidgetSpec,
} from "@openshrimp/schema";
import { z } from "zod";
import { mayApproveOutside } from "../connections/approver.ts";
import { MAX_STORE_BYTES, type Data } from "../data.ts";
import { systemClock, type Clock, type Hub, type Log, type WidgetEvent } from "../hub.ts";
import {
  MAX_RUNS_PER_MINUTE,
  type FireOutcome,
  type Firing,
  type ScheduleEntry,
  type ScheduleNotice,
  type ScheduleOp,
} from "../schedule.ts";
import { isHomeGrant } from "../home/plugin.ts";
import { mergePatch, setAt } from "./pointer.ts";
import { BUILTIN_APPS } from "./builtins.ts";
import {
  AppMcp,
  Held,
  mcpGrantWords,
  type AppConnections,
  type AppProblem,
  type McpLimits,
  type McpRun,
} from "./mcp.ts";
import { createQuickJsRunner } from "./quickjs.ts";
import {
  buildWidget,
  execute,
  storeBytes,
  Tx,
  type Effect,
  type Env,
  type Invocation,
  type RunReport,
  type Shown,
  type Store,
  type Via,
} from "./run.ts";
import { formatRunError, type Json, type Limits, type RunError, type Runner } from "./sandbox.ts";
import {
  Draft,
  loadId,
  loadInput,
  mergeMissing,
  triggerInput,
  validate,
  type TestRun,
  type Validation,
} from "./validate.ts";

/**
 * The apps runtime (ADR 0007): keeps apps, runs their functions in the sandbox on the hub's
 * clock and on device events, without a model. The API the MCP tools build on:
 *
 *   const apps = new AppRuntime({ hub, data, log });
 *   apps.start();                               // kept apps come back, their widgets too
 *   await apps.validate(manifest)               // errors for a model, test runs
 *   await apps.testRun(manifest | id, "fire", { id: "r1" })
 *   await apps.keep(manifest)                   // validate, save a version, start
 *   await apps.edit("reminders", { functions: { fire: { code } } })   // a merge patch
 *   await apps.call("reminders", "add", { text: "Trash", at: "19:00" })
 *   await apps.pause(id); await apps.resume(id); await apps.remove(id)
 *   apps.list(); apps.get(id); apps.runs(id)
 *
 * Runs of one app take turns (a queue per app), so a function sees its store as it left it.
 * Runs of different apps interleave on the event loop, one sandbox slice at a time.
 *
 * An app whose latest version no longer passes the static check when the hub starts (a corrupt
 * file, rules a hub upgrade tightened) is **broken**: listed with its errors, its store, widgets
 * and schedules kept but nothing runs, until `edit` (or `keep`) repairs it.
 */

/** Run records kept per app (in memory), newest last. */
export const RUNS_KEPT = 20;

export interface RunRecord {
  at: number;
  fn: string;
  via: Via;
  ok: boolean;
  ms: number;
  result?: Json;
  error?: RunError;
  logs: string[];
  /** Not a run: what the scheduler did about one (a missed firing, firings that wait). */
  note?: string;
}

/** A run's report, with the call a connection's tool held (#139), if one did. */
type Report = RunReport & { held?: Held };

/** A firing that gave up after `MAX_TRIES` (see schedule.ts). */
export interface MissedFiring {
  /** The schedule's id. */
  id: string;
  fn: string;
  /** When it was due, and when it gave up (epoch ms). */
  due: number;
  at: number;
  tries: number;
  error: string;
  /** A one-off: kept, but it no longer fires until the app is changed or it is scheduled again. */
  parked: boolean;
}

/** running; paused; waiting for grants to be approved; broken (its manifest no longer checks). */
export type AppState = "running" | "paused" | "waiting" | "broken";

/** One app in the list. */
export interface AppInfo {
  id: string;
  title: string;
  description: string;
  version: number;
  paused: boolean;
  /** Ships with the hub (Reminders): it can be paused, not removed or overwritten. */
  builtIn: boolean;
  grants: Grant[];
  /** Grants it uses that are not approved yet: until they are, it does not run. */
  pending: Grant[];
  actions: { name: string; description: string; inputSchema: Record<string, unknown> }[];
  /** Widgets on the screen now. */
  showing: number;
  schedules: number;
  lastRun?: RunRecord;
  state: AppState;
  /** Why a broken app does not run, one line each (`<path>: <what to change>`). */
  errors?: string[];
  /** Firings that gave up, still on record (parked one-offs, a repeating one's last miss). */
  missed: MissedFiring[];
  /**
   * Problems with the connections it uses that a person fixes at the hub (#139), one line each:
   * `mail: the secret "mcp/mail/token" is missing (openshrimp secret set mcp/mail/token)`. While
   * there is one, its calm widgets are drawn stale.
   */
  problems?: string[];
  /** Tools it is asking the user about now (`mail/send_mail`). */
  asking?: string[];
}

export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; error: string };

/**
 * Grants approved without asking when an app is kept (wave 1): an app that only shows its own
 * widgets, keeps its own store and schedules itself. Every other grant (a connection's tool,
 * `mcp:<connection>/<tool>`, #139) waits for `openshrimp app approve <id>`.
 */
export const AUTO_GRANTS: readonly AppGrant[] = ["screen", "store", "schedule"];

/** What each grant lets an app do, in words for the user. */
export const GRANT_WORDS: Record<AppGrant, string> = {
  screen: "show its own widgets on the screen",
  store: "keep its own small store of data",
  schedule: "run its functions at times it sets",
};

/**
 * The grants in one sentence: "show its own widgets …, keep … and run …". A connection's tool in
 * words from what the hub knows of it ("read from mail (list unread mail)").
 */
export function grantWords(
  grants: readonly string[],
  mcpWords: (grant: string) => string = (g) => mcpGrantWords(g),
): string {
  const words = [
    ...APP_GRANTS.filter((g) => grants.includes(g)).map((g) => GRANT_WORDS[g]),
    ...grants.filter((g) => mcpGrant(g)).map(mcpWords),
  ];
  if (words.length === 0) return "nothing beyond running its own code when called";
  return words.length === 1 ? words[0]! : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** Why an agent that is not the hub's own brain may not touch an app that reaches the home. */
export const HOME_APP_REFUSED =
  "an app that reaches the home's devices or sensors is the shrimp's own assistant's and the user's: this token may not call, test or change it.";

/** The result of `keep` and `edit`. */
export type KeepResult =
  | {
      ok: true;
      id: string;
      version: number;
      validation: Validation;
      grants: Grant[];
      /** Grants waiting for approval; the app does not run until they are approved. */
      pending: Grant[];
    }
  | { ok: false; error: string; validation: Validation };

const RuntimeDoc = z.object({
  version: z.literal(1),
  paused: z.boolean(),
  /** Grants the user (or the wave-1 rule) approved; missing in records from before approval. */
  approved: z.array(z.string()).optional(),
  /** A built-in app: the release of it that was installed. */
  builtin: z.number().int().optional(),
  showing: z.record(
    z.string(),
    z.object({ template: z.string(), key: z.string(), state: z.record(z.string(), z.unknown()) }),
  ),
  /** Problems with its connections a person fixes (#139), by connection; a hub before #139
   *  ignores the field. */
  problems: z
    .record(z.string(), z.object({ text: z.string(), fix: z.string(), at: z.number() }))
    .optional(),
});

/** An app whose latest version does not check: kept on disk, listed, not run. */
interface BrokenApp {
  id: string;
  version: number;
  /** The latest version as stored (what `edit` patches); undefined when none is readable. */
  raw: unknown;
  errors: string[];
  record: z.infer<typeof RuntimeDoc>;
}

interface App {
  id: string;
  manifest: AppManifest;
  version: number;
  paused: boolean;
  approved: Set<string>;
  builtin?: number;
  store: Store;
  showing: Map<string, Shown>;
  queue: Promise<unknown>;
  runs: RunRecord[];
  unhandle: (() => void) | null;
  /** Set while the runtime takes the app's widgets off the screen itself (pause, remove). */
  hiding: boolean;
  /** Problems with its connections a person fixes, by connection: its calm widgets are stale. */
  problems: Map<string, AppProblem>;
}

export interface AppRuntimeOptions {
  hub: Hub;
  data: Data;
  clock?: Clock;
  log?: Log;
  runner?: Runner;
  limits?: Partial<Limits>;
  /** Grants approved at keep without asking (tests narrow it); `AUTO_GRANTS` by default. */
  autoApprove?: readonly AppGrant[];
  /**
   * The ids of the built-in apps this hub installs (`BUILTIN_APPS`): reserved from the start,
   * so nobody keeps an app with one of them before the installer has run.
   */
  builtins?: readonly string[];
  /** The hub's connections, for `tools.mcp` (#139); none: an app that calls one does not validate. */
  connections?: () => AppConnections | null;
  /** Tests narrow the caps on connections' tools (`MCP_LIMITS`). */
  mcpLimits?: Partial<McpLimits>;
}

export class AppRuntime {
  private readonly hub: Hub;
  private readonly data: Data;
  private readonly clock: Clock;
  private readonly log: Log;
  private readonly runner: Runner;
  private readonly limits?: Partial<Limits>;
  private readonly autoApprove: readonly AppGrant[];
  private readonly apps = new Map<string, App>();
  private readonly broken = new Map<string, BrokenApp>();
  /**
   * Each app widget as the runtime last drew it (its spec without the device's state), by
   * widget id: a press counts as consent only on the widget as its app drew it, not as an agent
   * with the compose grant may have changed it since (#140's review).
   */
  private readonly drawn = new Map<string, string>();
  private readonly reserved: ReadonlySet<string>;
  private readonly offEvents: () => void;
  /** Connections' tools for apps: caps, asks, calls (#139). */
  readonly mcp: AppMcp;

  constructor(opts: AppRuntimeOptions) {
    this.hub = opts.hub;
    this.data = opts.data;
    this.clock = opts.clock ?? systemClock;
    this.log = opts.log ?? (() => {});
    this.runner = opts.runner ?? createQuickJsRunner();
    this.limits = opts.limits;
    this.autoApprove = opts.autoApprove ?? AUTO_GRANTS;
    this.reserved = new Set(opts.builtins ?? []);
    this.mcp = new AppMcp({
      hub: this.hub,
      clock: this.clock,
      log: this.log,
      connections: opts.connections ?? (() => null),
      ...(opts.mcpLimits ? { limits: opts.mcpLimits } : {}),
    });
    this.offEvents = this.hub.onWidgetEvent((e) => this.widgetEvent(e));
  }

  // ---------- lifecycle ----------

  /**
   * Bring back the kept apps: their stores, their widgets (re-shown from what the runtime
   * remembered, no code runs) and their schedule handlers; then each load runs once. Call it
   * before the scheduler starts, so what came due while the hub was down fires once, late.
   */
  start(): void {
    for (const id of this.data.apps.names()) {
      const latest = this.data.apps.latest(id);
      const doc = RuntimeDoc.safeParse(this.data.runtime.get(id));
      const record = doc.success ? doc.data : { version: 1 as const, paused: false, showing: {} };
      if (!doc.success && this.data.runtime.has(id))
        this.data.runtime.setAside(id, "is not an app runtime record");
      const checked = latest ? checkManifest(latest.value) : undefined;
      if (!latest || !checked?.ok || !checked.manifest || checked.manifest.id !== id) {
        const errors = !latest
          ? ["/: no version of the manifest can be read"]
          : checked!.issues.filter((i) => i.severity === "error").map(issueLine);
        if (latest && checked?.manifest && checked.manifest.id !== id)
          errors.push(`/id: is "${checked.manifest.id}", but the app is "${id}"`);
        this.markBroken({ id, version: latest?.version ?? 0, raw: latest?.value, errors, record });
        continue;
      }
      const m = checked.manifest;
      const app: App = {
        id,
        manifest: m,
        version: latest.version,
        paused: record.paused,
        approved: new Set(record.approved ?? []),
        ...(record.builtin !== undefined ? { builtin: record.builtin } : {}),
        store: this.loadStore(id, m),
        showing: new Map(Object.entries(record.showing)),
        queue: Promise.resolve(),
        runs: [],
        unhandle: null,
        hiding: false,
        problems: new Map(Object.entries(record.problems ?? {})),
      };
      this.apps.set(id, app);
      this.autoApproveGrants(app);
      if (this.running(app)) this.activate(app);
      // Waiting again after its access was taken back (`revoke`): its widgets stay, stale.
      else if (!app.paused && app.problems.size) this.putBack(app);
    }
  }

  /** An app that does not check: kept as it is (store, schedules, widgets), listed, not run. */
  private markBroken(b: BrokenApp) {
    this.broken.set(b.id, b);
    const why = b.errors.slice(0, 5).join("; ");
    const release = BUILTIN_APPS.find((a) => a.id === b.id)?.release;
    if (b.record.builtin !== undefined && release !== undefined && b.record.builtin < release)
      // An older release that this hub's rules no longer read (a catalog upgrade): the installer
      // puts this hub's release over it next, with the user's store. Not a bug.
      this.log(
        `app ${b.id}: built-in release ${b.record.builtin} does not check with this hub; release ${release} replaces it, the user's store is kept (${b.errors.length === 1 ? "1 error" : `${b.errors.length} errors`})`,
      );
    else if (b.record.builtin !== undefined || this.reserved.has(b.id))
      this.log(
        `ERROR: the built-in app ${b.id} (version ${b.version}) does not check, a bug in the hub: ${why}. It does not run; the user's store is kept.`,
      );
    else
      this.log(
        `app ${b.id}: version ${b.version} does not check any more, so it does not run until it is repaired (app_edit); its store and schedules are kept: ${why}`,
      );
  }

  /** Stop handling schedules and events, and wait for running functions. */
  async stop(): Promise<void> {
    this.offEvents();
    // A run waiting for a person's answer would hold its app's queue: the open asks end as a No.
    this.mcp.closeAsks();
    for (const app of this.apps.values()) {
      app.unhandle?.();
      app.unhandle = null;
    }
    await this.idle();
  }

  /** Resolves when no function of any app is running or queued (tests). */
  async idle(): Promise<void> {
    for (;;) {
      const queues = [...this.apps.values()].map((a) => a.queue);
      await Promise.all(queues);
      if ([...this.apps.values()].every((a, i) => a.queue === queues[i])) return;
    }
  }

  // ---------- the API for the MCP tools ----------

  /**
   * Whether an app reaches the Home plugin's entities: its code names one, or it was approved for
   * one. Only the hub's own brain and the owner may call, test or change such an app: another
   * agent would have the home through it (mcp-apps.ts).
   */
  usesHome(id: string): boolean {
    const app = this.apps.get(id);
    const grants = app
      ? [...(app.manifest.grants ?? []), ...app.approved]
      : (this.broken.get(id)?.record.approved ?? []);
    return grants.some(isHomeGrant);
  }

  /**
   * Check a manifest without keeping it: errors and warnings for a model, and the test runs.
   * `noHome`: the caller may not build or change an app that reaches the home (`usesHome`).
   */
  async validate(manifest: unknown, opts: { noHome?: boolean } = {}): Promise<Validation> {
    // From the manifest alone (its initial state), never the user's store, screen or schedules:
    // the samples are written against `state`, and the user's data can be anything (an item a
    // sample names may be done and gone). Keep then carries the user's store over.
    return validate(manifest, this.deps(), (m) =>
      opts.noHome && (this.usesHome(m.id) || (m.grants ?? []).some(isHomeGrant))
        ? `/: ${HOME_APP_REFUSED}`
        : null,
    );
  }

  /**
   * Run one function on a draft: a copy of the store (the kept app's, or the manifest's initial
   * state), a pretend screen and schedule. Returns what it returned or the error, its
   * `console.log` lines, the effects it would have and the store after.
   */
  async testRun(
    target: string | unknown,
    fn: string,
    params: Json = {},
  ): Promise<Outcome<{ run: TestRun; store: Store }>> {
    let draft: Draft;
    if (typeof target === "string") {
      const app = this.apps.get(target);
      if (!app) return this.broken.has(target) ? this.brokenError(target) : this.unknown(target);
      draft = new Draft(app.manifest, this.deps(), structuredClone(app.store), {
        screen: app.showing,
        schedules: this.data.schedules.list(owner(app.id)),
      });
    } else {
      const checked = checkManifest(target);
      if (!checked.ok || !checked.manifest)
        return {
          ok: false,
          error: checked.issues
            .filter((i) => i.severity === "error")
            .map((i) => `${i.path || "/"}: ${i.message}`)
            .join("\n"),
        };
      draft = new Draft(
        checked.manifest,
        this.deps(),
        structuredClone((checked.manifest.state ?? {}) as Store),
      );
    }
    const run = await draft.run(fn, params);
    return { ok: true, run, store: draft.doc };
  }

  /**
   * Validate and keep a manifest: a new version (the first one creates the app), its store
   * (kept across versions; top-level keys a new version's state adds are added), its triggers
   * and loads, and its widgets re-drawn with the new templates. A paused app stays paused.
   */
  async keep(
    manifest: unknown,
    opts: { builtin?: number; noHome?: boolean } = {},
  ): Promise<KeepResult> {
    const id = (manifest as { id?: unknown } | null)?.id;
    if (typeof id === "string" && this.isBuiltin(id) && opts.builtin === undefined)
      return {
        ok: false,
        error: `"${id}" is built into the hub and cannot be changed; use its actions, or build an app with another id.`,
        validation: { ok: false, errors: [], warnings: [], testRuns: [] },
      };
    const validation = await this.validate(manifest, opts);
    if (!validation.ok || !validation.manifest)
      return { ok: false, error: validation.errors.join("\n"), validation };
    const m = validation.manifest;
    const clash = this.toolClash(m);
    if (clash) return { ok: false, error: clash, validation };
    const existing = this.apps.get(m.id);
    const broken = this.broken.get(m.id);
    const work = async () => {
      // Schedules first: when they cannot be saved (the schedule store is full), nothing changes.
      this.syncSchedules(m.id, existing?.manifest, m);
      const version = this.data.apps.save(m.id, m);
      const record = broken?.record;
      const app: App = existing ?? {
        id: m.id,
        manifest: m,
        version,
        paused: record?.paused ?? false,
        approved: new Set<string>(record?.approved ?? []),
        ...(record?.builtin !== undefined ? { builtin: record.builtin } : {}),
        // A store on disk without an app in memory: a broken app (its manifest did not check at
        // start: a corrupt file, or rules that changed in a hub upgrade) or an interrupted
        // install. The data is the user's: keep it.
        store: this.storeOnDisk(m.id) ?? structuredClone((m.state ?? {}) as Store),
        showing: new Map(Object.entries(record?.showing ?? {})),
        queue: Promise.resolve(),
        runs: [],
        unhandle: null,
        hiding: false,
        problems: new Map(Object.entries(record?.problems ?? {})),
      };
      app.manifest = m;
      app.version = version;
      this.broken.delete(m.id);
      if (opts.builtin !== undefined) app.builtin = opts.builtin;
      app.store = mergeMissing(app.store, (m.state ?? {}) as Store);
      this.autoApproveGrants(app);
      this.data.stores.set(app.id, app.store);
      this.apps.set(app.id, app);
      this.saveRecord(app);
      const pending = this.pending(app);
      this.log(
        `app ${app.id}: kept version ${version}${existing ? "" : broken ? " (repaired)" : " (new)"}${pending.length ? `; waiting for approval of ${pending.join(", ")}` : ""}`,
      );
      // A changed app gets another chance at the firings it missed.
      const unparked = this.data.schedules.unpark(owner(app.id));
      if (unparked) this.log(`app ${app.id}: ${unparked} missed firing(s) fire again`);
      if (this.running(app)) {
        if (existing || broken) this.redraw(app);
        this.activate(app);
      } else if (app.unhandle) this.deactivate(app);
      return version;
    };
    let version: number;
    try {
      version = await (existing ? this.enqueue(existing, work) : work());
    } catch (e) {
      return { ok: false, error: `Not kept: ${(e as Error).message}.`, validation };
    }
    const app = this.apps.get(m.id)!;
    return {
      ok: true,
      id: m.id,
      version,
      validation,
      grants: (m.grants ?? []) as Grant[],
      pending: this.pending(app),
    };
  }

  /**
   * Approve every grant the app's latest version uses; it starts if it is not paused. Grants
   * outside `AUTO_GRANTS` are approved only here (the CLI: `openshrimp app approve <id>`).
   */
  async approve(id: string): Promise<Outcome<{ grants: Grant[] }>> {
    const app = this.apps.get(id);
    if (!app) return this.broken.has(id) ? this.brokenError(id) : this.unknown(id);
    return this.enqueue(app, async () => {
      const wasRunning = this.running(app);
      for (const g of app.manifest.grants ?? []) app.approved.add(g);
      // Access given back: the problem "taken back" is gone.
      for (const [c, p] of [...app.problems]) if (p.fix === approveFix(id)) app.problems.delete(c);
      this.saveRecord(app);
      if (!wasRunning && this.running(app)) {
        this.redraw(app);
        this.activate(app);
      }
      this.log(`app ${id}: approved ${(app.manifest.grants ?? []).join(", ") || "no grants"}`);
      return { ok: true, grants: (app.manifest.grants ?? []) as Grant[] };
    });
  }

  /**
   * Take back what an app may do beyond its own screen, store and schedules (its connections'
   * tools, #139): it waits again (its schedules wait, its actions are refused) until
   * `openshrimp app approve`; its widgets stay, drawn stale, and `app_list` says why.
   */
  async revoke(id: string): Promise<Outcome<{ revoked: string[] }>> {
    const app = this.apps.get(id);
    if (!app) return this.broken.has(id) ? this.brokenError(id) : this.unknown(id);
    return this.enqueue(app, async () => {
      const revoked = [...app.approved].filter((g) => !this.autoApprove.includes(g as AppGrant));
      if (!revoked.length) return { ok: true, revoked };
      for (const g of revoked) app.approved.delete(g);
      app.unhandle?.();
      app.unhandle = null;
      this.mcp.closeAsks(id);
      for (const c of new Set(revoked.flatMap((g) => mcpGrant(g)?.connection ?? [])))
        app.problems.set(c, {
          text: `its access to ${c} was taken back`,
          fix: approveFix(id),
          at: this.clock.now(),
        });
      this.saveRecord(app);
      if (!app.paused) this.redraw(app);
      this.log(`app ${id}: took back ${revoked.join(", ")}; it waits for openshrimp app approve`);
      return { ok: true, revoked };
    });
  }

  /**
   * Whether an app may bring a connection's content to the brain: one the user approved to call
   * a connection's tool (its widgets on the screen, its results in `app_call`, `app_test`,
   * `app_list`). The talk flow then treats the brain's session as having read untrusted content.
   */
  readsConnections(): boolean {
    for (const app of this.apps.values())
      for (const g of app.approved) if (g.startsWith("mcp:")) return true;
    return false;
  }

  /** The CLI's answer to an app's open ask (`openshrimp app answer <id> yes|no [tool]`). */
  answer(id: string, yes: boolean, tool?: string): Outcome<{ message: string }> {
    if (!this.apps.has(id)) return this.broken.has(id) ? this.brokenError(id) : this.unknown(id);
    const r = this.mcp.answer(id, yes, tool);
    return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message };
  }

  /** Change a kept app with a JSON merge patch on its latest manifest (null removes a key), then keep it. */
  async edit(id: string, patch: unknown, opts: { noHome?: boolean } = {}): Promise<KeepResult> {
    const app = this.apps.get(id);
    const broken = this.broken.get(id);
    if (!app && !broken)
      return {
        ok: false,
        error: `There is no app "${id}".`,
        validation: { ok: false, errors: [], warnings: [], testRuns: [] },
      };
    // A broken app is repaired from its latest version as stored.
    const base = app ? app.manifest : isObject(broken!.raw) ? broken!.raw : { id };
    const next = mergePatch(structuredClone(base), patch) as { id?: unknown };
    if (next.id !== id)
      return {
        ok: false,
        error: `An edit cannot change the app's id ("${id}").`,
        validation: { ok: false, errors: [], warnings: [], testRuns: [] },
      };
    return this.keep(next, opts);
  }

  /** Pause: its widgets leave the screen (and come back on resume), schedules wait, actions are refused. */
  async pause(id: string): Promise<Outcome> {
    const app = this.apps.get(id);
    if (!app) return this.broken.has(id) ? this.brokenError(id) : this.unknown(id);
    return this.enqueue(app, async () => {
      if (app.paused) return { ok: true };
      app.paused = true;
      this.mcp.closeAsks(id);
      this.saveRecord(app);
      this.deactivate(app);
      this.log(`app ${id}: paused`);
      return { ok: true };
    });
  }

  /** Resume: widgets come back, missed schedules fire once (late), loads run. */
  async resume(id: string): Promise<Outcome> {
    const app = this.apps.get(id);
    if (!app) return this.broken.has(id) ? this.brokenError(id) : this.unknown(id);
    return this.enqueue(app, async () => {
      if (!app.paused) return { ok: true };
      app.paused = false;
      this.saveRecord(app);
      if (this.running(app)) this.activate(app);
      this.log(`app ${id}: resumed`);
      return { ok: true };
    });
  }

  /** Remove an app for good: widgets, schedules, store, versions. */
  async remove(id: string): Promise<Outcome> {
    const app = this.apps.get(id);
    const broken = this.broken.get(id);
    if (!app && !broken) return this.unknown(id);
    if (this.isBuiltin(id))
      return {
        ok: false,
        error: `"${id}" is built into the hub: it can be paused (and resumed), not removed.`,
      };
    if (!app) {
      this.data.schedules.cancelAll(owner(id));
      this.data.stores.delete(id);
      this.data.runtime.delete(id);
      this.data.apps.remove(id);
      this.broken.delete(id);
      this.log(`app ${id}: removed (it was broken)`);
      return { ok: true };
    }
    return this.enqueue(app, async () => {
      this.mcp.closeAsks(id);
      this.deactivate(app);
      this.data.schedules.cancelAll(owner(id));
      this.data.stores.delete(id);
      this.data.runtime.delete(id);
      this.data.apps.remove(id);
      this.apps.delete(id);
      this.log(`app ${id}: removed`);
      return { ok: true };
    });
  }

  /** Every kept app, with its actions as tools (JSON Schema for their params). */
  list(): AppInfo[] {
    const ok = [...this.apps.values()].map((app): AppInfo => ({
      id: app.id,
      title: app.manifest.title,
      description: app.manifest.description,
      version: app.version,
      paused: app.paused,
      builtIn: app.builtin !== undefined,
      grants: (app.manifest.grants ?? []) as Grant[],
      pending: this.pending(app),
      actions: Object.entries(app.manifest.actions ?? {}).map(([name, a]) => ({
        name,
        description: a.description,
        inputSchema: paramsJsonSchema(a.params ?? {}),
      })),
      showing: app.showing.size,
      schedules: this.data.schedules.list(owner(app.id)).length,
      ...(app.runs.length ? { lastRun: app.runs.at(-1) } : {}),
      state: app.paused ? "paused" : this.pending(app).length ? "waiting" : "running",
      missed: this.missed(app.id),
      ...(app.problems.size
        ? { problems: [...app.problems].map(([c, p]) => `${c}: ${p.text} (${p.fix})`) }
        : {}),
      ...(this.mcp.openAsks(app.id).length ? { asking: this.mcp.openAsks(app.id) } : {}),
    }));
    const broken = [...this.broken.values()].map((b): AppInfo => {
      const raw = isObject(b.raw) ? b.raw : {};
      return {
        id: b.id,
        title: typeof raw.title === "string" ? raw.title : b.id,
        description: typeof raw.description === "string" ? raw.description : "",
        version: b.version,
        paused: b.record.paused,
        builtIn: b.record.builtin !== undefined || this.reserved.has(b.id),
        grants: [],
        pending: [],
        actions: [],
        showing: 0,
        schedules: this.data.schedules.list(owner(b.id)).length,
        state: "broken",
        errors: b.errors,
        missed: this.missed(b.id),
      };
    });
    return [...ok, ...broken].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** The app's firings that gave up and are still on record. */
  private missed(id: string): MissedFiring[] {
    return this.data.schedules.list(owner(id)).flatMap((e) =>
      e.missed
        ? [
            {
              id: e.id,
              fn: e.target,
              due: e.missed.due,
              at: e.missed.at,
              tries: e.missed.tries,
              error: e.missed.error,
              parked: e.parked === true,
            },
          ]
        : [],
    );
  }

  /** One app in full: manifest, store, widgets, schedules, recent runs. */
  get(id: string):
    | {
        manifest: AppManifest;
        version: number;
        versions: number[];
        paused: boolean;
        builtIn: boolean;
        approved: string[];
        pending: Grant[];
        store: Store;
        showing: (Shown & { id: string })[];
        schedules: ScheduleEntry[];
        runs: RunRecord[];
      }
    | undefined {
    const app = this.apps.get(id);
    if (!app) return undefined;
    return structuredClone({
      manifest: app.manifest,
      version: app.version,
      versions: this.data.apps.versions(id),
      paused: app.paused,
      builtIn: app.builtin !== undefined,
      approved: [...app.approved].sort(),
      pending: this.pending(app),
      store: app.store,
      showing: [...app.showing].map(([wid, s]) => ({ id: wid, ...s })),
      schedules: this.data.schedules.list(owner(id)),
      runs: app.runs,
    });
  }

  /**
   * The release of a built-in app that is installed and runs (undefined: not installed, not
   * built in, or broken: then the installer keeps the hub's release over it, the store stays).
   */
  builtinRelease(id: string): number | undefined {
    return this.apps.get(id)?.builtin;
  }

  /** The release a broken built-in app was installed as (for the installer's log line). */
  brokenBuiltinRelease(id: string): number | undefined {
    return this.broken.get(id)?.record.builtin;
  }

  /** A built-in app's id (installed or not yet): it cannot be kept, edited or removed. */
  isBuiltin(id: string): boolean {
    return (
      this.reserved.has(id) ||
      this.apps.get(id)?.builtin !== undefined ||
      this.broken.get(id)?.record.builtin !== undefined
    );
  }

  /** Whether an app with this id is kept (broken ones included). */
  has(id: string): boolean {
    return this.apps.has(id) || this.broken.has(id);
  }

  /** The app's recent runs, newest last (what happened, errors with lines, logs). */
  runs(id: string): RunRecord[] {
    return structuredClone(this.apps.get(id)?.runs ?? []);
  }

  /** Call an app's action with params (checked against its param types); returns its result. */
  async call(
    id: string,
    action: string,
    params: unknown = {},
  ): Promise<Outcome<{ result: Json; logs: string[] }>> {
    const app = this.apps.get(id);
    if (!app) return this.broken.has(id) ? this.brokenError(id) : this.unknown(id);
    const actions = app.manifest.actions ?? {};
    const def = Object.hasOwn(actions, action) ? actions[action] : undefined;
    if (!def)
      return {
        ok: false,
        error: `The app "${id}" has no action "${action}" (it has ${Object.keys(app.manifest.actions ?? {}).join(", ") || "none"}).`,
      };
    if (app.paused) return { ok: false, error: `The app "${id}" is paused; resume it first.` };
    const pending = this.pending(app);
    if (pending.length)
      return {
        ok: false,
        error: `The app "${id}" waits for the user to approve what it may do (${pending.join(", ")}): openshrimp app approve ${id}.`,
      };
    const errors = checkParams(def.params ?? {}, params ?? {});
    if (errors.length) return { ok: false, error: `${action}: ${errors.join(" ")}` };
    const r = await this.enqueue(app, () =>
      this.invoke(app, { fn: action, params: (params ?? {}) as Json, via: "action" }),
    );
    return r.ok
      ? { ok: true, result: r.result, logs: r.logs }
      : { ok: false, error: `${action} failed: ${formatRunError(r.error)}` };
  }

  // ---------- inside ----------

  private deps() {
    return {
      scheduler: this.data.schedules,
      runner: this.runner,
      clock: this.clock,
      limits: this.limits,
      mcp: this.mcp,
      approved: (id: string): ReadonlySet<string> => this.apps.get(id)?.approved ?? new Set(),
    };
  }

  private unknown(id: string): { ok: false; error: string } {
    return { ok: false, error: `There is no app "${id}".` };
  }

  private brokenError(id: string): { ok: false; error: string } {
    const b = this.broken.get(id)!;
    return {
      ok: false,
      error: `The app "${id}" is broken and does not run: its latest version no longer passes validation (${b.errors.slice(0, 5).join("; ")}). ${this.isBuiltin(id) ? "It is built into the hub: the next hub release repairs it." : `Repair it with app_edit {"id":"${id}","patch":…} (or app_keep a whole manifest); its store and schedules are kept.`}`,
    };
  }

  /**
   * An action whose tool name another kept app's action already has (`a-b` + `c` and `a` +
   * `b_c` are both `a_b_c`): refused, so a tool name always means one action.
   */
  private toolClash(m: AppManifest): string | undefined {
    const theirs = new Map<string, string>();
    for (const app of this.apps.values())
      if (app.id !== m.id)
        for (const action of Object.keys(app.manifest.actions ?? {})) {
          const name = actionToolName(app.id, action);
          if (name) theirs.set(name, `the app "${app.id}"'s action "${action}"`);
        }
    for (const action of Object.keys(m.actions ?? {})) {
      const name = actionToolName(m.id, action);
      const other = name ? theirs.get(name) : undefined;
      if (other)
        return `/actions/${action}: its tool name would be "${name}", which ${other} already has. Rename the action, or give the app another id.`;
    }
    return undefined;
  }

  /** Grants the latest version uses that are not approved. */
  private pending(app: App): Grant[] {
    return (app.manifest.grants ?? []).filter((g) => !app.approved.has(g)) as Grant[];
  }

  /** Not paused and nothing waiting for approval: its schedules, events and loads run. */
  private running(app: App): boolean {
    return !app.paused && this.pending(app).length === 0;
  }

  /** The wave-1 rule: grants in `autoApprove` are approved when the app is kept or loaded. */
  private autoApproveGrants(app: App) {
    for (const g of app.manifest.grants ?? [])
      if (this.autoApprove.includes(g as AppGrant)) app.approved.add(g);
  }

  /** The app's store as the file holds it, when that is a JSON object. */
  private storeOnDisk(id: string): Store | undefined {
    const doc = this.data.stores.get(id);
    return typeof doc === "object" && doc !== null && !Array.isArray(doc)
      ? (doc as Store)
      : undefined;
  }

  /** The app's store: the file, or (missing or corrupt) the manifest's initial state again. */
  private loadStore(id: string, m: AppManifest): Store {
    const doc = this.data.stores.get(id);
    if (typeof doc === "object" && doc !== null && !Array.isArray(doc)) return doc as Store;
    if (doc !== undefined) this.data.stores.setAside(id, "is not a JSON object");
    const initial = structuredClone((m.state ?? {}) as Store);
    this.log(`app ${id}: no readable store; it starts again from the manifest's initial state`);
    this.data.stores.set(id, initial);
    return initial;
  }

  private enqueue<T>(app: App, fn: () => Promise<T>): Promise<T> {
    const run = app.queue.then(fn, fn);
    app.queue = run.catch(() => {});
    return run;
  }

  private env(app: App, run?: McpRun): Env {
    return {
      ...(run
        ? {
            mcp: async (c: string, t: string, args: Record<string, unknown>) => {
              // The grant must be approved now, not only named by the code (a revoke between
              // runs, any path that runs an app whose grants wait).
              if (!app.approved.has(`mcp:${c}/${t}`))
                throw new Error(
                  `${c}/${t} is not approved for this app (openshrimp app approve ${app.id})`,
                );
              return this.mcp.call(run, c, t, args, {
                problem: (conn, p) => this.setProblem(app, conn, p),
              });
            },
            mcpWallMs: this.mcp.limits.wallMs + this.mcp.limits.askMs,
          }
        : {}),
      manifest: app.manifest,
      owner: owner(app.id),
      timeZone: this.data.schedules.timeZone,
      runner: this.runner,
      limits: this.limits,
      now: () => this.clock.now(),
      showing: () => app.showing,
      schedule: (sid) => this.data.schedules.get(owner(app.id), sid),
      scheduleCount: () => this.data.schedules.list(owner(app.id)).length,
      scheduleList: () => this.data.schedules.list(owner(app.id)),
      checkSchedule: (input) => this.data.schedules.check(input),
    };
  }

  /**
   * Run a function for real (in the app's queue): on success, the store and effects are applied.
   * Never throws: a failure of the hub's own (outside the sandbox) is a failed run too, recorded
   * in the run log and logged, not lost in a queue.
   */
  private async invoke(app: App, inv: Invocation, into?: string): Promise<Report> {
    try {
      return await this.invokeUnsafe(app, inv, into);
    } catch (e) {
      const r: RunReport = {
        ok: false,
        error: {
          kind: "runtime",
          message: `the hub failed running it: ${(e as Error)?.message ?? String(e)}`,
        },
        stats: { ms: 0, cpuMs: 0, toolCalls: 0 },
        logs: [],
        effects: [],
      };
      this.record(app, inv, r);
      return r;
    }
  }

  private async invokeUnsafe(app: App, inv: Invocation, into?: string): Promise<Report> {
    const tx = new Tx(structuredClone(app.store));
    const run: McpRun = {
      app: { id: app.id, title: app.manifest.title, manifest: app.manifest },
      via: inv.via,
      started: this.clock.now(),
      waited: 0,
      calls: 0,
      ...(inv.consent ? { consent: inv.consent } : {}),
    };
    let r: Report = await execute(this.env(app, run), tx, inv);
    if (r.ok && into !== undefined) {
      try {
        tx.doc = setAt(tx.doc, into, r.result);
        const bytes = storeBytes(tx.doc);
        if (bytes > MAX_STORE_BYTES)
          throw new Error(
            `the store would be ${bytes} bytes, more than the ${MAX_STORE_BYTES} allowed`,
          );
        tx.dirty = true;
      } catch (e) {
        r = {
          ...r,
          ok: false,
          error: {
            kind: "runtime",
            message: `storing the result at ${into}: ${(e as Error).message}`,
          },
        };
      }
    }
    if (r.ok)
      try {
        this.commit(app, tx);
      } catch (e) {
        r = {
          ...r,
          ok: false,
          error: { kind: "runtime", message: `could not save: ${(e as Error).message}` },
        };
      }
    if (!r.ok && run.held) r = { ...r, held: run.held };
    this.record(app, inv, r);
    return r;
  }

  private record(app: App, inv: Invocation, r: Report) {
    const rec: RunRecord = {
      at: this.clock.now(),
      fn: inv.fn,
      via: inv.via,
      ok: r.ok,
      ms: Math.round(r.stats.ms * 10) / 10,
      ...(r.ok ? { result: r.result } : { error: r.error }),
      logs: r.logs,
      ...(r.held && (inv.via === "schedule" || inv.via === "load")
        ? { note: `${inv.fn}: ${r.held.message}; this firing is settled, not tried again` }
        : {}),
    };
    app.runs.push(rec);
    if (app.runs.length > RUNS_KEPT) app.runs.splice(0, app.runs.length - RUNS_KEPT);
    if (!r.ok) this.log(`app ${app.id}: ${inv.fn} (${inv.via}) failed: ${formatRunError(r.error)}`);
  }

  /**
   * A connection the app uses has a problem a person fixes, or it is gone (null): the app's calm
   * widgets are drawn stale while any is there, and `app_list` says so (#139).
   */
  private setProblem(app: App, connection: string, p: AppProblem | null) {
    const before = app.problems.get(connection);
    if (p === null) {
      if (!before) return;
      app.problems.delete(connection);
      this.log(`app ${app.id}: ${connection} works again`);
    } else {
      if (before && before.text === p.text && before.fix === p.fix) return;
      app.problems.set(connection, p);
      this.log(`app ${app.id}: ${connection}: ${p.text} (${p.fix}); its widgets show it`);
    }
    this.saveRecord(app);
    if (!app.paused) this.redraw(app);
  }

  /**
   * Save the run's schedule changes (one batch), then its store, then show and dismiss. When the
   * schedules cannot be saved (the schedule store is full) this throws and nothing changed: a
   * reminder is not stored without the schedule that fires it. A crash between the two writes
   * leaves a schedule whose item is missing (its function finds nothing), not an item that
   * never fires.
   */
  private commit(app: App, tx: Tx) {
    const who = owner(app.id);
    const ops: ScheduleOp[] = tx.effects.flatMap((e): ScheduleOp[] =>
      e.kind === "schedule"
        ? [{ add: e.input }]
        : e.kind === "cancel"
          ? [{ cancel: e.id, owner: who }]
          : [],
    );
    this.data.schedules.batch(ops);
    if (tx.dirty) {
      this.data.stores.set(app.id, tx.doc);
      app.store = tx.doc;
    }
    let screen = false;
    for (const e of tx.effects) screen = this.apply(app, e) || screen;
    if (screen) this.saveRecord(app);
  }

  /** Apply one screen effect (schedules went in `commit`); true when the app's widgets changed. */
  private apply(app: App, e: Effect): boolean {
    switch (e.kind) {
      case "show":
        return this.put(app, e.id, { template: e.template, key: e.key, state: e.state });
      case "dismiss": {
        let changed = false;
        for (const [id, s] of [...app.showing])
          if (s.key === e.key && (!e.template || s.template === e.template)) {
            app.showing.delete(id);
            this.hub.dismiss(id);
            changed = true;
          }
        return changed;
      }
      case "schedule":
      case "cancel":
      case "mcp":
        return false;
    }
  }

  /** Put one widget on the screen (or replace it in place); stale while a connection has a problem. */
  private put(app: App, id: string, shown: Shown): boolean {
    const built = buildWidget(app.manifest, shown.template, shown.state);
    const stale = built.ok && app.problems.size ? staleSpec(built.spec, app.problems) : null;
    const r = built.ok
      ? this.hub.show(stale ?? built.spec, {
          id,
          owner: owner(app.id),
          ...(stale ? { quiet: true } : {}),
        })
      : { ok: false as const, error: built.error };
    if (!r.ok) {
      this.log(`app ${app.id}: could not show ${id}: ${r.error}`);
      if (app.showing.delete(id)) this.hub.dismiss(id);
      return true;
    }
    app.showing.set(id, shown);
    this.drawn.set(id, specKey(stale ?? (built as { spec: WidgetSpec }).spec));
    return true;
  }

  private saveRecord(app: App) {
    try {
      this.data.runtime.set(app.id, {
        version: 1,
        paused: app.paused,
        approved: [...app.approved].sort(),
        ...(app.builtin !== undefined ? { builtin: app.builtin } : {}),
        showing: Object.fromEntries(app.showing),
        ...(app.problems.size ? { problems: Object.fromEntries(app.problems) } : {}),
      });
    } catch (e) {
      this.log(`app ${app.id}: could not save its runtime record: ${(e as Error).message}`);
    }
  }

  /** Handle its schedules, put its widgets back, run its loads once. */
  private activate(app: App) {
    app.unhandle?.();
    app.unhandle = this.data.schedules.handle(
      owner(app.id),
      (entry, fire) => this.fire(app, entry, fire),
      (n) => this.noted(app, n),
    );
    this.putBack(app);
    for (const [i, l] of (app.manifest.loads ?? []).entries())
      void this.enqueue(app, () =>
        this.invoke(
          app,
          { fn: l.run, params: {}, via: "load", ctx: { schedule: { id: loadId(i) } } },
          l.into,
        ),
      );
  }

  /** Its widgets back on the screen, as it last showed them (no code runs). */
  private putBack(app: App) {
    let changed = false;
    for (const [id, shown] of [...app.showing])
      if (!this.hub.has(id)) changed = this.put(app, id, shown) || changed;
    if (changed) this.saveRecord(app);
  }

  /** Stop its schedules and take its widgets off the screen (remembered for later). */
  private deactivate(app: App) {
    app.unhandle?.();
    app.unhandle = null;
    app.hiding = true;
    try {
      for (const id of app.showing.keys()) if (this.hub.has(id)) this.hub.dismiss(id);
    } finally {
      app.hiding = false;
    }
  }

  /** After a new version: each widget again with its (new) template; gone ones are dismissed. */
  private redraw(app: App) {
    for (const [id, shown] of [...app.showing]) this.put(app, id, shown);
    this.saveRecord(app);
  }

  /** A new version's triggers and loads replace the old ones (only when they changed), in one batch. */
  private syncSchedules(id: string, before: AppManifest | undefined, m: AppManifest) {
    const who = owner(id);
    const ops: ScheduleOp[] = [];
    const same =
      before &&
      JSON.stringify([before.triggers ?? [], before.loads ?? []]) ===
        JSON.stringify([m.triggers ?? [], m.loads ?? []]);
    const names = new Set([...Object.keys(m.functions ?? {}), ...Object.keys(m.actions ?? {})]);
    for (const e of this.data.schedules.list(who)) {
      const own = /^(trigger|load)\./.test(e.id);
      // Schedules a function made for a function the new version no longer has can never run.
      if ((own && !same) || !names.has(e.target)) ops.push({ cancel: e.id, owner: who });
    }
    if (!same) {
      for (const [i, t] of (m.triggers ?? []).entries()) ops.push({ add: triggerInput(m, i, t) });
      for (const [i, l] of (m.loads ?? []).entries()) ops.push({ add: loadInput(m, i, l) });
    }
    this.data.schedules.batch(ops);
  }

  /**
   * A schedule entry came due: run its function in the app's queue. The scheduler does not wait
   * for it to start other entries, but it removes (or moves on) the entry only once the run has
   * succeeded; a failed one is tried again (schedule.ts).
   */
  private async fire(app: App, entry: ScheduleEntry, fire: Firing): Promise<FireOutcome> {
    const load = /^load\.(\d+)$/.exec(entry.id);
    const into = load ? app.manifest.loads?.[Number(load[1])]?.into : undefined;
    const r = await this.enqueue(app, () =>
      this.invoke(
        app,
        {
          fn: entry.target,
          params: (entry.params ?? {}) as Json,
          via: load ? "load" : "schedule",
          ctx: {
            schedule: { id: entry.id, due: fire.due, late: fire.late, retry: fire.retry },
          },
        },
        into,
      ),
    );
    // Held (not allowed this time, a cap, a problem a person fixes): settled, not tried again,
    // which would ask again or hammer a server that is down. The run log says so.
    if (!r.ok && r.held) return { ok: true };
    return r.ok ? { ok: true } : { ok: false, error: formatRunError(r.error) };
  }

  /** What the scheduler did about the app's firings, for its run log and the hub's log. */
  private noted(app: App, n: ScheduleNotice) {
    if (n.kind === "retry") return; // the failed run is in the run log already; the scheduler logs the retry
    const note =
      n.kind === "missed"
        ? `${n.entry.target} (schedule ${n.entry.id}) missed its firing: it failed ${n.tries} times (last: ${n.error})${n.parked ? "; it is kept but no longer fires until the app is changed or it is scheduled again" : "; it fires again at its next time"}`
        : `more than ${MAX_RUNS_PER_MINUTE} scheduled runs within a minute: the next ones wait (none are dropped)`;
    const rec: RunRecord = {
      at: this.clock.now(),
      fn: n.kind === "missed" ? n.entry.target : "",
      via: "schedule",
      ok: n.kind !== "missed",
      ms: 0,
      ...(n.kind === "missed" ? { error: { kind: "runtime" as const, message: note } } : {}),
      logs: [],
      note,
    };
    app.runs.push(rec);
    if (app.runs.length > RUNS_KEPT) app.runs.splice(0, app.runs.length - RUNS_KEPT);
    this.log(`app ${app.id}: ${note}`);
  }

  /** Device events on an app's widgets run its `on` functions; widgets that go are forgotten. */
  private widgetEvent(e: WidgetEvent) {
    if (!e.owner.startsWith("app:")) return;
    const app = this.apps.get(e.owner.slice(4));
    if (!app || app.hiding) return;
    const shown = app.showing.get(e.id);
    if (!shown) return;
    // Put on the shelf (ADR 0017): its job runs on; an app hears nothing of it.
    if (e.kind === "hidden") return;
    if (e.kind === "gone") {
      app.showing.delete(e.id);
      this.drawn.delete(e.id);
      this.saveRecord(app);
      return;
    }
    if (e.kind === "toggle") {
      const w = this.hub.get(e.id);
      if (w) shown.state = w.state;
      this.saveRecord(app);
    }
    // A press on its own widget on a shrimp whose Yes counts for an outside action: the
    // consent for one call of a tool that asks (#139).
    // Only on the widget as the app drew it: the brain (compose) may change any widget, and must
    // not be able to turn another button into this consent.
    const live = e.kind === "choose" ? this.hub.get(e.id) : null;
    const asDrawn = live ? this.drawn.get(e.id) === specKey(live.spec) : false;
    if (e.kind === "choose" && !asDrawn)
      this.log(`app ${app.id}: a press on ${e.id}, changed since the app drew it: no consent`);
    // Only a press that names the widget's revision it answered (#100): firmware before talk
    // ownership sends none, and its press is never the consent for a connection call.
    const named = e.kind === "choose" && e.rev !== undefined;
    if (e.kind === "choose" && asDrawn && !named)
      this.log(`app ${app.id}: a press on ${e.id} names no revision (older firmware): no consent`);
    const consent =
      e.kind === "choose" &&
      asDrawn &&
      named &&
      mayApproveOutside({
        kind: "device",
        device: e.device ?? "",
        encryptedAndPaired: e.encryptedAndPaired,
      })
        ? `device ${e.device ?? "?"}`
        : undefined;
    const fn = app.manifest.on?.[`${shown.template}.${e.kind}`];
    if (!fn || !this.running(app)) return;
    const params: Json = {
      key: shown.key,
      template: shown.template,
      ...(e.kind === "choose"
        ? { answer: e.value }
        : e.kind === "toggle"
          ? { value: e.value }
          : {}),
    };
    void this.enqueue(app, () =>
      this.invoke(app, { fn, params, via: "event", ...(consent ? { consent } : {}) }),
    );
  }
}

/** A widget's spec without the state a device changes (what was drawn, to compare). */
function specKey(spec: WidgetSpec): string {
  const { state: _s, ...rest } = spec as WidgetSpec & { state?: unknown };
  return JSON.stringify(rest);
}

const approveFix = (id: string) => `openshrimp app approve ${id}`;

/**
 * A calm widget of an app whose connection has a problem a person fixes: a quiet notice (calm
 * surface) with the warning badge, its value as last shown, and "mail: fix at the hub"
 * in its Detail line (full screen). Needs-you and notice widgets are left as they are. Null when the stale form
 * would not validate (then it shows as it is).
 */
function staleSpec(spec: WidgetSpec, problems: Map<string, AppProblem>): WidgetSpec | null {
  const root = spec.elements[spec.root];
  if (!root || root.type !== "Widget" || (root.props as { status?: string }).status !== "calm")
    return null;
  // Short enough to show whole; the problem itself is in app_list and `openshrimp app list`.
  const [c] = [...problems][0]!;
  const line = `${c}: fix at the hub`;
  const text = line.length > 40 ? `${line.slice(0, 39)}…` : line;
  const elements = structuredClone(spec.elements) as Record<
    string,
    { type: string; props: Record<string, unknown>; children?: string[] }
  >;
  const r = elements[spec.root]!;
  r.props = { ...r.props, status: "notice", mark: "warning" };
  delete r.props.surface;
  const detail = Object.entries(elements).find(([, el]) => el.type === "Detail")?.[0];
  if (detail) elements[detail]!.props = { text };
  else {
    let key = "stale";
    while (elements[key]) key += "x";
    elements[key] = { type: "Detail", props: { text } };
    r.children = [...(r.children ?? []), key];
  }
  const out = { ...spec, elements } as WidgetSpec;
  return validateWidget(out).ok ? out : null;
}

const owner = (id: string) => `app:${id}`;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const issueLine = (i: { path: string; message: string }) => `${i.path || "/"}: ${i.message}`;

/**
 * The MCP tool name of an app's action, `<app id with - as _>_<action>`, or null when that is not
 * a valid tool name. Two kept apps' actions never share one (`keep` refuses the second).
 */
export function actionToolName(app: string, action: string): string | null {
  const name = `${app.replaceAll("-", "_")}_${action}`;
  return /^[A-Za-z0-9_-]{1,64}$/.test(name) ? name : null;
}
