import {
  checkManifest,
  type AppEvent,
  type AppManifest,
  type Issue,
  type WidgetSpec,
} from "@openshrimp/schema";
import { getPointer } from "../compile.ts";
import { MAX_MANIFEST_BYTES, MAX_STORE_BYTES } from "../data.ts";
import type { Clock } from "../hub.ts";
import type { ScheduleEntry, ScheduleInput, Scheduler } from "../schedule.ts";
import {
  execute,
  storeBytes,
  Tx,
  type Effect,
  type Env,
  type Shown,
  type Store,
  type Via,
} from "./run.ts";
import { formatRunError, type Json, type Limits, type RunError, type Runner } from "./sandbox.ts";

/**
 * Validation at save (ADR 0007): everything a model needs to fix an app before it is kept.
 *
 * 1. The static check (`checkManifest` in @openshrimp/schema): shapes, every template with
 *    `validateWidget()`, the wiring (functions, templates, events, state paths), action params,
 *    grants derived from the code.
 * 2. Sizes (the manifest, the initial store) and the trigger and load times.
 * 3. Every function parsed (~1 ms each).
 * 4. Test runs on a draft (a copy of the store, a fake screen and schedule): each action with its
 *    `sample`, then what those runs lead to: a scheduled function with the params it was given,
 *    a widget's `on` function with each answer its Choice offers, then every function not yet run
 *    (its `sample`, a trigger's params, or `{}`). Nothing real is touched.
 */

/** Test runs per validation. */
export const MAX_TEST_RUNS = 40;

export interface TestRun {
  fn: string;
  params: Json;
  via: Via;
  ok: boolean;
  result?: Json;
  error?: RunError;
  logs: string[];
  effects: Effect[];
}

export interface Validation {
  ok: boolean;
  /** One line each, `<path>: <what to change>`, for a model. */
  errors: string[];
  warnings: string[];
  /** The manifest as it will be kept (`grants` derived), when `ok`. */
  manifest?: AppManifest;
  testRuns: TestRun[];
}

export interface Deps {
  scheduler: Scheduler;
  runner: Runner;
  clock: Clock;
  limits?: Partial<Limits>;
}

/** A pretend world for test runs: the store, screen and schedules live in here. */
export class Draft implements Env {
  readonly owner: string;
  readonly timeZone: string;
  readonly runner: Runner;
  readonly limits?: Partial<Limits>;
  screen: Map<string, Shown>;
  schedules: Map<string, ScheduleInput & { id: string }>;

  constructor(
    readonly manifest: AppManifest,
    private readonly deps: Deps,
    public doc: Store,
    from: { screen?: ReadonlyMap<string, Shown>; schedules?: ScheduleEntry[] } = {},
  ) {
    this.owner = `app:${manifest.id}`;
    this.timeZone = deps.scheduler.timeZone;
    this.runner = deps.runner;
    this.limits = deps.limits;
    this.screen = new Map(from.screen);
    this.schedules = new Map((from.schedules ?? []).map((e) => [e.id, entryInput(e)]));
  }

  now = () => this.deps.clock.now();
  showing = () => this.screen;
  schedule = (id: string) => {
    const s = this.schedules.get(id);
    return s ? this.deps.scheduler.check(s) : undefined;
  };
  scheduleCount = () => this.schedules.size;
  scheduleList = () => [...this.schedules.values()].map((s) => this.deps.scheduler.check(s));
  checkSchedule = (input: ScheduleInput) => this.deps.scheduler.check(input);

  /** Run a function here; a successful run's store and effects stay in the draft. */
  async run(fn: string, params: Json, via: Via = "test"): Promise<TestRun> {
    const tx = new Tx(structuredClone(this.doc));
    const r = await execute(this, tx, { fn, params, via });
    if (r.ok) {
      this.doc = tx.doc;
      for (const e of r.effects) this.apply(e);
    }
    return r.ok
      ? { fn, params, via, ok: true, result: r.result, logs: r.logs, effects: r.effects }
      : { fn, params, via, ok: false, error: r.error, logs: r.logs, effects: [] };
  }

  private apply(e: Effect) {
    if (e.kind === "show")
      this.screen.set(e.id, { template: e.template, key: e.key, state: e.state });
    else if (e.kind === "dismiss") {
      for (const [id, s] of this.screen)
        if (s.key === e.key && (!e.template || s.template === e.template)) this.screen.delete(id);
    } else if (e.kind === "schedule") this.schedules.set(e.input.id, e.input);
    else this.schedules.delete(e.id);
  }
}

function entryInput(e: ScheduleEntry): ScheduleInput & { id: string } {
  return {
    owner: e.owner,
    id: e.id,
    target: e.target,
    ...(e.params === undefined ? {} : { params: e.params }),
    ...(e.every !== undefined
      ? { every: e.every }
      : { at: e.at ?? e.next, ...(e.repeat ? { repeat: e.repeat } : {}) }),
  };
}

const line = (i: Issue) => `${i.path || "/"}: ${i.message}`;
const where = (m: AppManifest, fn: string) =>
  m.actions?.[fn] ? `actions.${fn}` : `functions.${fn}`;

/** Validate a manifest, test runs included. `store`: the kept app's current store, if any. */
export async function validate(input: unknown, deps: Deps, store?: Store): Promise<Validation> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fail = (): Validation => ({ ok: false, errors, warnings, testRuns: [] });

  const bytes = Buffer.byteLength(JSON.stringify(input) ?? "");
  if (bytes > MAX_MANIFEST_BYTES) {
    errors.push(`/: the manifest is ${bytes} bytes; the limit is ${MAX_MANIFEST_BYTES}.`);
    return fail();
  }
  const checked = checkManifest(input);
  for (const i of checked.issues) (i.severity === "error" ? errors : warnings).push(line(i));
  if (!checked.ok || !checked.manifest) return fail();
  const m = checked.manifest;

  const initial = (m.state ?? {}) as Store;
  if (storeBytes(initial) > MAX_STORE_BYTES)
    errors.push(
      `/state: the initial store is ${storeBytes(initial)} bytes; the limit is ${MAX_STORE_BYTES}.`,
    );
  for (const [i, t] of (m.triggers ?? []).entries())
    try {
      deps.scheduler.check(triggerInput(m, i, t));
    } catch (e) {
      errors.push(`/triggers/${i}: ${(e as Error).message}.`);
    }
  for (const [i, l] of (m.loads ?? []).entries())
    try {
      deps.scheduler.check(loadInput(m, i, l));
    } catch (e) {
      errors.push(`/loads/${i}: ${(e as Error).message}.`);
    }
  for (const [kind, defs] of [
    ["functions", m.functions ?? {}],
    ["actions", m.actions ?? {}],
  ] as const)
    for (const [name, def] of Object.entries(defs)) {
      const c = await deps.runner.check(def.code);
      if (!c.ok) errors.push(`/${kind}/${name}/code: ${formatRunError(c.error)}.`);
    }
  if (errors.length) return fail();

  const testRuns = await simulate(
    m,
    deps,
    store ? mergeMissing(store, initial) : structuredClone(initial),
  );
  for (const r of testRuns)
    if (!r.ok)
      errors.push(
        `/${where(m, r.fn).replace(".", "/")}: the test run with params ${JSON.stringify(r.params)} failed: ${formatRunError(r.error!)}. Fix the code, or give it a "sample" with params it can take.`,
      );
  return errors.length
    ? { ok: false, errors, warnings, testRuns }
    : { ok: true, errors, warnings, manifest: m, testRuns };
}

/** The store of a kept app with the top-level keys a new version's state adds. */
export function mergeMissing(store: Store, initial: Store): Store {
  const out = structuredClone(store);
  for (const [k, v] of Object.entries(initial))
    if (!Object.hasOwn(out, k)) out[k] = structuredClone(v);
  return out;
}

export const triggerId = (i: number) => `trigger.${i}`;
export const loadId = (i: number) => `load.${i}`;

export function triggerInput(
  m: AppManifest,
  i: number,
  t: NonNullable<AppManifest["triggers"]>[number],
): ScheduleInput & { id: string } {
  return {
    owner: `app:${m.id}`,
    id: triggerId(i),
    target: t.run,
    ...(t.params ? { params: t.params } : {}),
    ...(t.every !== undefined
      ? { every: t.every }
      : { at: t.at, ...(t.repeat ? { repeat: t.repeat } : {}) }),
  };
}

export function loadInput(
  m: AppManifest,
  i: number,
  l: NonNullable<AppManifest["loads"]>[number],
): ScheduleInput & { id: string } {
  return { owner: `app:${m.id}`, id: loadId(i), target: l.run, every: l.every };
}

/** The test runs: actions, then what they lead to, then the rest. */
async function simulate(m: AppManifest, deps: Deps, doc: Store): Promise<TestRun[]> {
  const draft = new Draft(m, deps, doc);
  const runs: TestRun[] = [];
  const tested = new Set<string>();
  const queue: { fn: string; params: Json; via: Via }[] = [];

  // What a run leads to is tried next (depth first), while the draft still holds its data.
  const follow = (r: TestRun) => {
    const next: typeof queue = [];
    for (const e of r.effects) {
      if (e.kind === "schedule" && !tested.has(e.input.target)) {
        tested.add(e.input.target);
        next.push({ fn: e.input.target, params: (e.input.params ?? {}) as Json, via: "schedule" });
      }
      if (e.kind === "show")
        for (const ev of eventRuns(m, e)) if (!tested.has(ev.fn)) next.push(ev);
    }
    queue.unshift(...next);
  };
  const drain = async () => {
    while (queue.length && runs.length < MAX_TEST_RUNS) {
      const next = queue.shift()!;
      tested.add(next.fn);
      const r = await draft.run(next.fn, next.params, next.via);
      runs.push(r);
      // Event functions are tried with every answer; the others once.
      queue.splice(0, queue.length, ...queue.filter((q) => q.fn !== next.fn || q.via === "event"));
      follow(r);
    }
  };

  for (const [name, a] of Object.entries(m.actions ?? {})) {
    tested.add(name);
    queue.push({ fn: name, params: (a.sample ?? {}) as Json, via: "action" });
  }
  await drain();
  for (const [name, f] of Object.entries(m.functions ?? {})) {
    if (tested.has(name)) continue;
    tested.add(name);
    const trigger = (m.triggers ?? []).find((t) => t.run === name);
    const event = Object.entries(m.on ?? {}).find(([, fn]) => fn === name);
    if (f.sample) queue.push({ fn: name, params: f.sample as Json, via: "test" });
    else if (trigger)
      queue.push({ fn: name, params: (trigger.params ?? {}) as Json, via: "schedule" });
    else if (event) {
      const template = event[0].split(".")[0]!;
      const seed = (m.widgets?.[template]?.state ?? {}) as Record<string, unknown>;
      queue.push(
        ...eventRuns(m, { template, key: "sample", state: seed }).filter((q) => q.fn === name),
      );
    } else queue.push({ fn: name, params: {}, via: "test" });
    await drain();
  }
  return runs;
}

/** The `on` runs a shown widget can lead to: each answer of its Choice, a toggle, a dismiss. */
function eventRuns(m: AppManifest, shown: Shown): { fn: string; params: Json; via: Via }[] {
  const spec = m.widgets?.[shown.template];
  if (!spec) return [];
  const out: { fn: string; params: Json; via: Via }[] = [];
  const base = { key: shown.key, template: shown.template };
  for (const event of ["choose", "toggle", "dismiss"] as AppEvent[]) {
    const fn = m.on?.[`${shown.template}.${event}`];
    if (!fn) continue;
    if (event === "choose")
      for (const value of optionValues(spec, { ...spec.state, ...shown.state }))
        out.push({ fn, params: { ...base, answer: value }, via: "event" });
    else if (event === "toggle") out.push({ fn, params: { ...base, value: true }, via: "event" });
    else out.push({ fn, params: base, via: "event" });
  }
  return out;
}

function optionValues(spec: WidgetSpec, state: unknown): string[] {
  for (const el of Object.values(spec.elements))
    if (el.type === "Choice" || el.type === "PhoneOption") {
      let options = (el.props as { options: unknown }).options;
      if (typeof options === "object" && options !== null && "$state" in options)
        options = getPointer(state, (options as { $state: string }).$state).value;
      if (Array.isArray(options))
        return options.flatMap((o) => (typeof o?.value === "string" ? [o.value] : []));
    }
  return [];
}
