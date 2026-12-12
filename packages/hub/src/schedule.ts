import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Clock, Log, Owner } from "./hub.ts";
import { DocStore } from "./store.ts";
import { checkTimeZone, fromWallTime, localTimeZone, nextWallTime } from "./wallclock.ts";

/**
 * The schedule store: "run this target of this owner at this time", kept across restarts
 * (ADR 0007: an app's `triggers` and its `schedule` tool both end up here).
 *
 *   const s = new Scheduler({ dir: dataDir, clock, log });
 *   s.handle("app:reminders", (entry, fire) => runtime.fire(...));   // resolves { ok } or { ok: false, error }
 *   s.start();
 *   s.add({ owner: "app:reminders", id: "r1", target: "fire", params: { id: "r1" }, at: "19:00" });
 *   s.cancel("app:reminders", "r1");
 *
 * **When** (exactly one of `at` and `every`):
 *
 *   at: 1765130400000                 once, at this instant (epoch ms)
 *   at: "2026-12-08T19:00:00+01:00"   once, ISO 8601; without an offset it is wall-clock time
 *   at: "+30m" | "+1h30m"             once, from now (s, m, h, d; several add up)
 *   at: "19:00"                       once, the next time the clock shows 19:00
 *   at: "19:00", repeat: "daily"      every day at 19:00 (or "weekdays": Monday to Friday)
 *   every: 300 | "5m"                 every 5 minutes from now (seconds, or s/m/h; at least 10 s)
 *
 * Wall-clock times are in the scheduler's `timeZone`: the hub's local zone unless given (tests
 * pin one). A daily entry keeps its wall time ("19:00"), so it follows DST and a changed zone;
 * over a DST change it fires once a day all the same (see wallclock.ts: a skipped 02:30 fires at
 * 03:30, a repeated one at the first). `every` is plain elapsed time, unaffected by DST.
 *
 * **Storage:** one file per owner, `<dir>/schedules/app.<id>.json`, each with its own budget
 * (`MAX_ENTRIES_PER_OWNER` entries, `MAX_OWNER_BYTES`), so one app that fills its schedules
 * cannot stop another from adding its own. A `<dir>/schedules.json` from before (every owner in
 * one file) is moved into the owner files when the scheduler opens and kept as
 * `schedules.json.migrated-<time>`.
 *
 * **Firing, at least once:** each due entry is handed to the handler registered for its owner,
 * in order of due time (the scheduler does not wait for one handler before starting the next).
 * Before the handler runs the entry is marked as firing (`attempt.firing`, saved). It is removed
 * (a one-off) or moved to its next time (a repeating one) only when the handler has settled
 * successfully. So a run cut short by a crash or a kill fires again when the hub next starts
 * (`fire.late` and `fire.retry`), and a run that fails (the handler throws or resolves
 * `{ ok: false }`) is tried again after `RETRY_MS`, `MAX_TRIES` times in all. Then a one-off is
 * **parked** (kept with `parked` and `missed`, never firing again by itself; `unpark` tries it
 * again) and a repeating entry records `missed` and goes on at its next time. Handlers must
 * therefore be idempotent. An entry the handler replaced or cancelled while it ran is left as
 * the handler left it.
 *
 * **Rate:** a one-off fires at least `MIN_ONCE_MS` after it was added (an app that schedules
 * itself for now or a past time runs once a second, not a hundred times), and one owner starts at most
 * `MAX_RUNS_PER_MINUTE` firings a minute: the rest wait (delayed, not dropped) and the owner's
 * `notice` hears it once.
 *
 * An entry whose owner has no handler (an app not loaded, paused or broken) stays stored and
 * fires late once one is registered.
 *
 * **After a restart:** what came due while the hub was down fires once, late (`fire.late`), and
 * a repeating entry continues from now: three missed days of "daily 19:00" fire once, then the
 * next 19:00.
 *
 * **Timers:** one at a time, for the next due entry (at most `MAX_SLEEP_MS` ahead, so a changed
 * system clock or a suspended laptop is noticed within a minute). Nothing runs in between.
 *
 * Ids are the owner's: unique per owner, chosen by the caller (an app names a schedule after its
 * item, so it can cancel it without storing anything) or generated. Adding an id that exists
 * replaces that entry.
 */

/** The longest the scheduler sleeps before it looks at the clock again. */
export const MAX_SLEEP_MS = 60_000;
/** A firing this much after its due time counts as late (the hub was down or busy). */
export const LATE_MS = 60_000;
/** The shortest `every`. */
export const MIN_EVERY_S = 10;
/** A one-off fires at least this long after it was added. */
export const MIN_ONCE_MS = 1000;
/** Entries per owner. */
export const MAX_ENTRIES_PER_OWNER = 500;
/** One owner's schedule file, in bytes (a file over it from a migration may only shrink). */
export const MAX_OWNER_BYTES = 256 * 1024;
/** `params`, serialized. */
export const MAX_PARAMS_BYTES = 4096;
/** Runs per due time: the first and two retries. */
export const MAX_TRIES = 3;
/** The wait before each retry (after the first failed try, after the second). */
export const RETRY_MS: readonly number[] = [30_000, 120_000];
/** Firings one owner may start in a minute; more wait. */
export const MAX_RUNS_PER_MINUTE = 60;

/** The directory of the owner files, in the data dir. */
export const SCHEDULES_DIR = "schedules";
/** The single file of every owner's entries, from before; migrated at open. */
export const LEGACY_SCHEDULES_DOC = "schedules";

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** `app:<id>`: a kind, a colon, a name (it names the owner's file, `app.<id>.json`). */
const OWNER = /^[a-z][a-z0-9]{0,15}:[a-z0-9][a-z0-9-]{0,46}$/;
const TARGET = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const HHMM = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;
const ISO =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
/**
 * From now: one or more amounts with their units, largest first and each unit once, spaces
 * between them allowed: "+30m", "+1h30m", "+1h 30m", "+2d". More than nothing, a year at most.
 */
const RELATIVE = /^\+\s*(?:(\d{1,7})d\s*)?(?:(\d{1,7})h\s*)?(?:(\d{1,7})m\s*)?(?:(\d{1,7})s)?$/;
const RELATIVE_UNITS = ["d", "h", "m", "s"] as const;
const MAX_RELATIVE_MS = 366 * UNIT_MS.d;
/** The forms of `at`, as the errors name them. */
const AT_FORMS = 'epoch ms, an ISO time, "+30m" / "+1h30m" or "19:00"';
const DURATION = /^(\d{1,7})([smh])$/;

/** What `add` takes. */
export interface ScheduleInput {
  owner: Owner;
  /** Unique per owner; generated when missing. An existing id is replaced. */
  id?: string;
  /** What to run, as the owner names it (an app's function). */
  target: string;
  /** Handed to the target as it is: JSON, ≤ 4 KiB. */
  params?: unknown;
  at?: number | string;
  repeat?: "daily" | "weekdays";
  every?: number | string;
}

/** One change in a `batch`. */
export type ScheduleOp = { add: ScheduleInput } | { cancel: string; owner: Owner };

/** A stored entry, normalized: once (`at` is epoch ms), wall-clock repeat (`at` "hh:mm"), or `every` (seconds). */
const Entry = z.object({
  id: z.string().regex(ID),
  owner: z.string().regex(OWNER),
  target: z.string().regex(TARGET),
  params: z.unknown().optional(),
  at: z.union([z.number(), z.string().regex(HHMM)]).optional(),
  repeat: z.enum(["daily", "weekdays"]).optional(),
  every: z.number().int().min(MIN_EVERY_S).optional(),
  /** When it fires next (epoch ms). */
  next: z.number(),
  created: z.number(),
  /** The firing under way or waiting for a retry: its due time and the runs started for it. */
  attempt: z
    .object({
      due: z.number(),
      /** 0: not run yet for this due time (an entry unparked keeps its first due time). */
      tries: z.number().int().min(0),
      /** A run is under way (saved before it starts); still set at open: the hub died in it. */
      firing: z.boolean().optional(),
      /** Why the last try failed. */
      error: z.string().optional(),
    })
    .optional(),
  /** The last firing that gave up after `MAX_TRIES`. */
  missed: z
    .object({ due: z.number(), at: z.number(), tries: z.number().int(), error: z.string() })
    .optional(),
  /** A one-off that gave up: kept, but it does not fire until `unpark`. */
  parked: z.literal(true).optional(),
});
export type ScheduleEntry = z.infer<typeof Entry>;

/** Passed to a handler with the entry. */
export interface Firing {
  /** When it was due (epoch ms); a retry keeps the first due time. */
  due: number;
  /** It fires `LATE_MS` or more after `due`, or again after the hub died in its run. */
  late: boolean;
  /** Not the first run for this due time: an earlier one failed or was cut short. */
  retry: boolean;
  /** Which try this is, 1 to `MAX_TRIES`. */
  tries: number;
}

/** How a handler's run ended; nothing (or a resolved promise) counts as ok. */
export type FireOutcome = { ok: true } | { ok: false; error: string };

export type ScheduleHandler = (
  entry: ScheduleEntry,
  fire: Firing,
) => void | FireOutcome | Promise<void | FireOutcome>;

/** What the scheduler tells an owner about its entries (an app's run log). */
export type ScheduleNotice =
  | { kind: "retry"; entry: ScheduleEntry; error: string; tries: number; next: number }
  | { kind: "missed"; entry: ScheduleEntry; error: string; tries: number; parked: boolean }
  | { kind: "delayed"; until: number };

const OwnerFile = z.object({
  version: z.literal(1),
  owner: z.string(),
  entries: z.array(z.unknown()),
});
const LegacyFile = z.object({ version: z.literal(1), entries: z.array(z.unknown()) });

const keyOf = (owner: string, id: string) => `${owner}\u0000${id}`;

/** The owner's file name: `app:reminders` → `app.reminders` (`schedules/app.reminders.json`). */
export const ownerFileName = (owner: Owner) => owner.replace(":", ".");

const isOnce = (e: ScheduleEntry) => e.every === undefined && typeof e.at !== "string";
const fileBytes = (doc: unknown) => Buffer.byteLength(JSON.stringify(doc, null, 2) + "\n");

export interface SchedulerOptions {
  /** The data dir: the owner files go in `schedules/`; a `schedules.json` there is migrated. */
  dir: string;
  clock: Clock;
  log?: Log;
  /** IANA zone for wall-clock times; the hub's local zone by default. */
  timeZone?: string;
}

interface Registered {
  handler: ScheduleHandler;
  notice?: (n: ScheduleNotice) => void;
}

export class Scheduler {
  readonly timeZone: string;
  private readonly dir: string;
  /** The owner files; sizes are checked here (a migrated file may be over the cap). */
  private readonly files: DocStore;
  private readonly clock: Clock;
  private readonly log: Log;
  private entries = new Map<string, ScheduleEntry>();
  /** Each owner file's size as last read or written. */
  private bytes = new Map<Owner, number>();
  private handlers = new Map<Owner, Registered>();
  /** Entries whose handler has not settled yet, by key. */
  private inflight = new Map<string, Promise<void>>();
  /** Entries found marked as firing at open: the hub died during their run. */
  private interrupted = new Set<string>();
  /** When each owner's firings in the last minute started. */
  private starts = new Map<Owner, number[]>();
  /** Owners told that their firings wait (once, until all their due entries fire again). */
  private delayed = new Set<Owner>();
  private started = false;
  private cancelTimer: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private again = false;

  constructor(opts: SchedulerOptions) {
    this.dir = opts.dir;
    this.clock = opts.clock;
    this.log = opts.log ?? (() => {});
    this.timeZone = checkTimeZone(opts.timeZone ?? localTimeZone());
    this.files = new DocStore(join(opts.dir, SCHEDULES_DIR), {
      maxBytes: Number.POSITIVE_INFINITY,
      log: this.log,
    });
    this.load();
    this.migrate();
  }

  /** Begin firing (what is already due fires now). Register the handlers you have first. */
  start(): void {
    this.started = true;
    this.kick();
  }

  /** Stop firing; resolves when running handlers are done. Entries stay stored. */
  async stop(): Promise<void> {
    this.started = false;
    this.cancelTimer?.();
    this.cancelTimer = null;
    await this.idle();
  }

  /** Resolves when no handler is running (tests: after moving the clock). */
  async idle(): Promise<void> {
    for (;;) {
      if (this.running) await this.running;
      else if (this.inflight.size) await Promise.all(this.inflight.values());
      else return;
    }
  }

  /**
   * The handler for an owner's entries (one per owner); its due entries fire now. `notice`
   * hears about retries, missed firings and firings that wait for the rate budget. Returns an
   * unregister function.
   */
  handle(owner: Owner, handler: ScheduleHandler, notice?: (n: ScheduleNotice) => void): () => void {
    const reg: Registered = { handler, ...(notice ? { notice } : {}) };
    this.handlers.set(owner, reg);
    this.kick();
    return () => {
      if (this.handlers.get(owner) === reg) this.handlers.delete(owner);
    };
  }

  /** Add (or replace by id) an entry; throws a readable error for a bad one. */
  add(input: ScheduleInput): ScheduleEntry {
    const now = this.clock.now();
    const entry = this.normalize(input, now);
    const key = keyOf(entry.owner, entry.id);
    if (!this.entries.has(key) && this.list(entry.owner).length >= MAX_ENTRIES_PER_OWNER)
      throw new Error(`${entry.owner} has ${MAX_ENTRIES_PER_OWNER} schedules, the most allowed`);
    const next = new Map(this.entries).set(key, entry);
    this.save(next, [entry.owner]);
    this.entries = next;
    this.kick();
    return entry;
  }

  /**
   * Add and cancel several entries in order, saved once: all of them or (it throws a readable
   * error) none. An app's run and a new version of an app change their schedules this way.
   */
  batch(ops: readonly ScheduleOp[]): void {
    if (ops.length === 0) return;
    const now = this.clock.now();
    const next = new Map(this.entries);
    const owners = new Set<Owner>();
    for (const op of ops) {
      if ("cancel" in op) {
        if (next.delete(keyOf(op.owner, op.cancel))) owners.add(op.owner);
        continue;
      }
      const entry = this.normalize(op.add, now);
      const key = keyOf(entry.owner, entry.id);
      if (!next.has(key) && countOf(next, entry.owner) >= MAX_ENTRIES_PER_OWNER)
        throw new Error(`${entry.owner} has ${MAX_ENTRIES_PER_OWNER} schedules, the most allowed`);
      next.set(key, entry);
      owners.add(entry.owner);
    }
    this.save(next, owners);
    this.entries = next;
    this.kick();
  }

  /** Check an entry without storing it: the normalized entry, or a readable error (thrown). */
  check(input: ScheduleInput): ScheduleEntry {
    return this.normalize(input, this.clock.now());
  }

  /** Remove one entry. */
  cancel(owner: Owner, id: string): boolean {
    const key = keyOf(owner, id);
    if (!this.entries.has(key)) return false;
    const next = new Map(this.entries);
    next.delete(key);
    this.save(next, [owner]);
    this.entries = next;
    this.kick();
    return true;
  }

  /** Remove every entry of an owner (an app is removed); returns how many. */
  cancelAll(owner: Owner): number {
    const next = new Map([...this.entries].filter(([, e]) => e.owner !== owner));
    const n = this.entries.size - next.size;
    if (n) {
      this.save(next, [owner]);
      this.entries = next;
      this.kick();
    }
    return n;
  }

  /**
   * Parked entries of an owner fire again, now, with fresh tries (a repaired app); returns how
   * many. They keep their first due time, so the run sees `late`.
   */
  unpark(owner: Owner): number {
    const now = this.clock.now();
    const next = new Map(this.entries);
    let n = 0;
    for (const [key, e] of this.entries)
      if (e.owner === owner && e.parked) {
        const { parked: _, attempt: __, ...rest } = e;
        next.set(key, { ...rest, attempt: { due: e.missed?.due ?? e.next, tries: 0 }, next: now });
        n++;
      }
    if (n) {
      this.save(next, [owner], { force: true });
      this.entries = next;
      this.kick();
    }
    return n;
  }

  get(owner: Owner, id: string): ScheduleEntry | undefined {
    return this.entries.get(keyOf(owner, id));
  }

  /** Entries (of one owner, or all), soonest first. */
  list(owner?: Owner): ScheduleEntry[] {
    return [...this.entries.values()]
      .filter((e) => owner === undefined || e.owner === owner)
      .sort((a, b) => a.next - b.next || a.created - b.created);
  }

  // --- inside ---

  private normalize(input: ScheduleInput, now: number): ScheduleEntry {
    const id = input.id ?? `s-${randomBytes(4).toString("hex")}`;
    if (!ID.test(id))
      throw new Error(`a schedule id is 1 to 64 letters, digits, ".", "_", ":" or "-"`);
    if (typeof input.owner !== "string" || !OWNER.test(input.owner))
      throw new Error(`a schedule's owner is "app:<id>", not ${JSON.stringify(input.owner)}`);
    if (typeof input.target !== "string" || !TARGET.test(input.target))
      throw new Error(`not a target name: "${String(input.target)}"`);
    if (input.params !== undefined) {
      const bytes = Buffer.byteLength(JSON.stringify(input.params) ?? "");
      if (bytes > MAX_PARAMS_BYTES)
        throw new Error(`params are ${bytes} bytes, more than ${MAX_PARAMS_BYTES}`);
    }
    const base = { id, owner: input.owner, target: input.target, created: now };
    const params = input.params === undefined ? {} : { params: input.params };
    if ((input.at === undefined) === (input.every === undefined))
      throw new Error("a schedule needs exactly one of at and every");
    if (input.repeat !== undefined && input.repeat !== "daily" && input.repeat !== "weekdays")
      throw new Error(`repeat is "daily" or "weekdays", not "${String(input.repeat)}"`);

    if (input.every !== undefined) {
      if (input.repeat !== undefined) throw new Error("repeat goes with at, not every");
      const seconds = parseEvery(input.every);
      return { ...base, ...params, every: seconds, next: now + seconds * 1000 };
    }

    const at = input.at!;
    const hhmm = typeof at === "string" ? HHMM.exec(at) : null;
    if (hhmm) {
      const next = nextWallTime(now, Number(hhmm[1]), Number(hhmm[2]), this.timeZone, input.repeat);
      return input.repeat
        ? { ...base, ...params, at, repeat: input.repeat, next }
        : { ...base, ...params, at: next, next };
    }
    if (input.repeat !== undefined)
      throw new Error(`repeat needs a wall-clock time like "19:00", not ${JSON.stringify(at)}`);
    const t = this.instant(at, now);
    return { ...base, ...params, at: t, next: t };
  }

  /** An absolute `at` as epoch ms. */
  private instant(at: number | string, now: number): number {
    if (typeof at === "number") {
      if (!Number.isFinite(at)) throw new Error("at is not a time");
      return Math.round(at);
    }
    const rel = RELATIVE.exec(at.trim());
    if (rel && rel.slice(1).some((n) => n !== undefined)) {
      let ms = 0;
      RELATIVE_UNITS.forEach((unit, i) => (ms += Number(rel[i + 1] ?? 0) * UNIT_MS[unit]));
      if (ms <= 0 || ms > MAX_RELATIVE_MS)
        throw new Error(
          `a time from now is more than 0 and at most a year, not ${JSON.stringify(at)}`,
        );
      return now + ms;
    }
    const iso = ISO.exec(at);
    if (iso) {
      if (iso[7]) {
        const t = Date.parse(at.replace(" ", "T"));
        if (Number.isFinite(t)) return t;
      } else {
        const [y, mo, d, h, mi, s] = iso.slice(1, 7).map((x) => Number(x ?? 0));
        const real = new Date(Date.UTC(y!, mo! - 1, d!));
        if (
          real.getUTCMonth() === mo! - 1 &&
          real.getUTCDate() === d &&
          h! <= 23 &&
          mi! <= 59 &&
          s! <= 59
        )
          return fromWallTime(
            { year: y!, month: mo!, day: d!, hour: h!, minute: mi!, second: s! },
            this.timeZone,
          );
      }
    }
    throw new Error(`at is ${AT_FORMS}, not ${JSON.stringify(at)}`);
  }

  /** An entry from a file, or undefined (logged) when it is not one. */
  private parse(item: unknown, owner?: Owner): ScheduleEntry | undefined {
    const e = Entry.safeParse(item);
    if (e.success && (owner === undefined || e.data.owner === owner)) return e.data;
    this.log(`schedules: dropped an unreadable entry: ${JSON.stringify(item)}`);
    return undefined;
  }

  /** Read the owner files. */
  private load() {
    for (const name of this.files.names()) {
      const raw = this.files.get(name);
      if (raw === undefined) continue;
      const file = OwnerFile.safeParse(raw);
      if (
        !file.success ||
        !OWNER.test(file.data.owner) ||
        ownerFileName(file.data.owner) !== name
      ) {
        this.files.setAside(name, "is not a schedule file");
        continue;
      }
      const owner = file.data.owner;
      for (const item of file.data.entries) {
        const e = this.parse(item, owner);
        if (!e) continue;
        const key = keyOf(owner, e.id);
        this.entries.set(key, e);
        if (e.attempt?.firing) this.interrupted.add(key);
      }
      this.bytes.set(owner, fileBytes(raw));
    }
  }

  /**
   * A `schedules.json` from before (every owner in one file, 1 MiB in all) moves into the owner
   * files; the old file is kept beside them as `schedules.json.migrated-<time>`. A file written by
   * a migration that was cut short wins over the old one for the same entry, so running it again
   * loses nothing. An owner's entries are written even when they are over its budget: they may
   * then only shrink.
   */
  private migrate() {
    const legacy = new DocStore(this.dir, { maxBytes: Number.POSITIVE_INFINITY, log: this.log });
    if (!legacy.has(LEGACY_SCHEDULES_DOC)) return;
    const raw = legacy.get(LEGACY_SCHEDULES_DOC);
    if (raw === undefined) return; // not JSON: set aside
    const file = LegacyFile.safeParse(raw);
    if (!file.success) {
      legacy.setAside(LEGACY_SCHEDULES_DOC, "is not a schedule file");
      return;
    }
    const next = new Map(this.entries);
    const owners = new Set<Owner>();
    let moved = 0;
    for (const item of file.data.entries) {
      const e = this.parse(item);
      if (!e) continue;
      const key = keyOf(e.owner, e.id);
      if (this.entries.has(key)) continue;
      next.set(key, e);
      owners.add(e.owner);
      moved++;
    }
    this.save(next, owners, { force: true });
    this.entries = next;
    const from = legacy.file(LEGACY_SCHEDULES_DOC);
    const aside = `${from}.migrated-${new Date(this.clock.now()).toISOString().replace(/[:.]/g, "-")}`;
    renameSync(from, aside);
    this.log(
      `schedules: moved ${moved} entr${moved === 1 ? "y" : "ies"} of ${owners.size} app${owners.size === 1 ? "" : "s"} from schedules.json into ${SCHEDULES_DIR}/ (one file per app); the old file is kept as ${aside}`,
    );
  }

  /**
   * Write the files of these owners from `entries`. Each owner has its own budget: a file that
   * would grow past `MAX_OWNER_BYTES` is refused (nothing is written, for any owner); one that
   * does not grow is always written. `force` (firing marks, settles, migration) skips the check:
   * what it adds is small and bounded.
   */
  private save(
    entries: Map<string, ScheduleEntry>,
    owners: Iterable<Owner>,
    opts: { force?: boolean } = {},
  ) {
    const docs: { owner: Owner; doc: object | null; bytes: number }[] = [];
    for (const owner of new Set(owners)) {
      const mine = [...entries.values()].filter((e) => e.owner === owner);
      if (mine.length === 0) {
        docs.push({ owner, doc: null, bytes: 0 });
        continue;
      }
      const doc = { version: 1, owner, entries: mine };
      const bytes = fileBytes(doc);
      if (!opts.force && bytes > MAX_OWNER_BYTES && bytes > (this.bytes.get(owner) ?? 0))
        throw new Error(
          `the schedules of ${owner} are full (${bytes} bytes, at most ${MAX_OWNER_BYTES}); cancel some first`,
        );
      docs.push({ owner, doc, bytes });
    }
    for (const { owner, doc, bytes } of docs) {
      const name = ownerFileName(owner);
      if (doc === null) {
        this.files.delete(name);
        this.bytes.delete(owner);
      } else {
        this.files.set(name, doc);
        this.bytes.set(owner, bytes);
      }
    }
  }

  /** `save` for the scheduler's own bookkeeping: a failed write is logged, memory goes on. */
  private saveQuietly(entries: Map<string, ScheduleEntry>, owners: Iterable<Owner>) {
    try {
      this.save(entries, owners, { force: true });
    } catch (err) {
      this.log(`schedules: could not save: ${(err as Error).message}`);
    }
  }

  /** Where a fired entry goes next: undefined for a one-off (removed). */
  private following(e: ScheduleEntry, now: number): number | undefined {
    if (e.every !== undefined) {
      const next = e.next + e.every * 1000;
      return next > now ? next : now + e.every * 1000;
    }
    if (typeof e.at === "string" && e.repeat) {
      const [h, m] = e.at.split(":").map(Number);
      return nextWallTime(Math.max(now, e.next), h!, m!, this.timeZone, e.repeat);
    }
    return undefined;
  }

  /** The firings this owner started in the last minute (pruned). */
  private window(owner: Owner, now: number): number[] {
    const w = (this.starts.get(owner) ?? []).filter((t) => t > now - 60_000);
    this.starts.set(owner, w);
    return w;
  }

  /** When an entry may fire: its time, a one-off's floor, and its owner's rate budget. */
  private readyAt(e: ScheduleEntry, now: number): number {
    let t = isOnce(e) ? Math.max(e.next, e.created + MIN_ONCE_MS) : e.next;
    const w = this.window(e.owner, now);
    if (w.length >= MAX_RUNS_PER_MINUTE) t = Math.max(t, w[0]! + 60_000);
    return t;
  }

  /** Whether an entry waits for anything but its time (no handler, parked, running). */
  private waiting(e: ScheduleEntry): boolean {
    return !this.handlers.has(e.owner) || !!e.parked || this.inflight.has(keyOf(e.owner, e.id));
  }

  /** Room in the owner's rate budget: take it, or say (once) that its firings wait. */
  private allow(owner: Owner, now: number): boolean {
    const w = this.window(owner, now);
    if (w.length < MAX_RUNS_PER_MINUTE) {
      w.push(now);
      return true;
    }
    if (!this.delayed.has(owner)) {
      this.delayed.add(owner);
      this.log(
        `schedules: ${owner} started ${MAX_RUNS_PER_MINUTE} firings within a minute; the next ones wait`,
      );
      this.notice(owner, { kind: "delayed", until: w[0]! + 60_000 });
    }
    return false;
  }

  private notice(owner: Owner, n: ScheduleNotice) {
    try {
      this.handlers.get(owner)?.notice?.(n);
    } catch (err) {
      this.log(`schedules: ${owner}: ${(err as Error).message}`);
    }
  }

  /** Run what is due, or note that it should run again when the current run is over. */
  private kick() {
    if (!this.started) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = Promise.resolve()
      .then(() => this.run())
      .finally(() => {
        this.running = null;
        // A kick that came after the last pass looked: look again.
        if (this.again && this.started) this.kick();
        else this.arm();
      });
  }

  private async run() {
    do {
      this.again = false;
      const now = this.clock.now();
      const due = this.list().filter((e) => !this.waiting(e) && this.readyAt(e, now) <= now);
      const next = new Map(this.entries);
      const owners = new Set<Owner>();
      const go: { e: ScheduleEntry; fire: Firing }[] = [];
      const refused = new Set<Owner>();
      for (const e of due) {
        if (!this.started) return;
        const key = keyOf(e.owner, e.id);
        const interrupted = this.interrupted.has(key);
        // Cut short MAX_TRIES times (the hub died in each run): give up as for a failure.
        if (e.attempt && e.attempt.tries >= MAX_TRIES) {
          this.interrupted.delete(key);
          this.giveUp(next, e, `the hub stopped during its run ${e.attempt.tries} times`, now);
          owners.add(e.owner);
          continue;
        }
        if (!this.allow(e.owner, now)) {
          refused.add(e.owner);
          continue;
        }
        this.interrupted.delete(key);
        const tries = (e.attempt?.tries ?? 0) + 1;
        const firstDue = e.attempt?.due ?? e.next;
        const marked: ScheduleEntry = { ...e, attempt: { due: firstDue, tries, firing: true } };
        next.set(key, marked);
        owners.add(e.owner);
        go.push({
          e: marked,
          fire: {
            due: firstDue,
            late: interrupted || now - firstDue >= LATE_MS,
            retry: tries > 1,
            tries,
          },
        });
      }
      if (owners.size) {
        // Marked as firing before any handler runs: a crash from here on fires them again.
        this.saveQuietly(next, owners);
        this.entries = next;
      }
      for (const { e, fire } of go) this.begin(e, fire);
      // An owner whose due entries all fired is told again next time it has to wait.
      for (const { e } of go) if (!refused.has(e.owner)) this.delayed.delete(e.owner);
    } while (this.again && this.started);
  }

  /** Hand an entry to its owner's handler; it settles when the handler does (not awaited here). */
  private begin(e: ScheduleEntry, fire: Firing) {
    const key = keyOf(e.owner, e.id);
    const reg = this.handlers.get(e.owner);
    // The handler runs in a microtask, once the entry counts as running: anything it adds or
    // cancels (and the run that kicks off) sees it as running, never as due again.
    const settled = Promise.resolve()
      .then(() => reg?.handler(e, fire))
      .then(
        (r): FireOutcome => (r && r.ok === false ? r : { ok: true }),
        (err): FireOutcome => ({ ok: false, error: (err as Error)?.message ?? String(err) }),
      )
      .then((outcome) => this.settle(key, e, outcome));
    this.inflight.set(key, settled);
  }

  /**
   * A handler settled. Success: a one-off goes, a repeating entry moves on. Failure: a retry
   * after `RETRY_MS`, or after `MAX_TRIES` the firing is missed. An entry the run replaced or
   * cancelled is left as it is.
   */
  private settle(key: string, marked: ScheduleEntry, outcome: FireOutcome) {
    this.inflight.delete(key);
    if (this.entries.get(key) === marked) {
      const now = this.clock.now();
      const next = new Map(this.entries);
      if (outcome.ok) {
        const { attempt: _, missed: __, ...rest } = marked;
        const t = this.following(marked, now);
        if (t === undefined) next.delete(key);
        else next.set(key, { ...rest, next: t });
      } else {
        const error = outcome.error.slice(0, 300);
        const tries = marked.attempt?.tries ?? 1;
        this.log(
          `schedules: ${marked.owner} ${marked.target} (${marked.id}) failed (try ${tries} of ${MAX_TRIES}): ${error}`,
        );
        if (tries < MAX_TRIES) {
          const at = now + RETRY_MS[tries - 1]!;
          next.set(key, {
            ...marked,
            attempt: { due: marked.attempt?.due ?? marked.next, tries, error },
            next: at,
          });
          this.notice(marked.owner, { kind: "retry", entry: marked, error, tries, next: at });
        } else this.giveUp(next, marked, error, now);
      }
      this.saveQuietly(next, [marked.owner]);
      this.entries = next;
    }
    this.kick();
  }

  /** No more tries: a one-off is parked, a repeating entry goes on; both record `missed`. */
  private giveUp(next: Map<string, ScheduleEntry>, e: ScheduleEntry, error: string, now: number) {
    const key = keyOf(e.owner, e.id);
    const tries = e.attempt?.tries ?? 1;
    const missed = { due: e.attempt?.due ?? e.next, at: now, tries, error };
    const { attempt: _, ...rest } = e;
    const t = this.following(e, now);
    const parked = t === undefined;
    const entry: ScheduleEntry = parked
      ? { ...rest, parked: true, missed }
      : { ...rest, missed, next: t };
    next.set(key, entry);
    this.log(
      `schedules: ${e.owner} ${e.target} (${e.id}) missed its firing after ${tries} tries${parked ? "; parked" : ""}: ${error}`,
    );
    this.notice(e.owner, { kind: "missed", entry, error, tries, parked });
  }

  /** One timer, for the next entry that may fire. */
  private arm() {
    this.cancelTimer?.();
    this.cancelTimer = null;
    if (!this.started) return;
    const now = this.clock.now();
    let next = Infinity;
    for (const e of this.entries.values())
      if (!this.waiting(e)) next = Math.min(next, this.readyAt(e, now));
    if (next === Infinity) return;
    const wait = Math.min(Math.max(next - now, 0), MAX_SLEEP_MS);
    this.cancelTimer = this.clock.later(wait, () => {
      this.cancelTimer = null;
      this.kick();
    });
  }
}

/**
 * The schedule entries in a data dir as the files hold them, read only (the CLI's `app list`):
 * the owner files, and the entries of a `schedules.json` not migrated yet.
 */
export function readSchedules(dir: string): ScheduleEntry[] {
  const out = new Map<string, ScheduleEntry>();
  const read = (path: string) => {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as unknown;
    } catch {
      return undefined;
    }
  };
  const take = (items: unknown, owner?: string) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const e = Entry.safeParse(item);
      if (!e.success || (owner !== undefined && e.data.owner !== owner)) continue;
      const key = keyOf(e.data.owner, e.data.id);
      if (!out.has(key)) out.set(key, e.data);
    }
  };
  const files = join(dir, SCHEDULES_DIR);
  if (existsSync(files))
    for (const f of readdirSync(files).sort()) {
      if (!f.endsWith(".json")) continue;
      const doc = read(join(files, f)) as { owner?: unknown; entries?: unknown } | undefined;
      if (typeof doc?.owner === "string" && `${ownerFileName(doc.owner)}.json` === f)
        take(doc.entries, doc.owner);
    }
  take(
    (read(join(dir, `${LEGACY_SCHEDULES_DOC}.json`)) as { entries?: unknown } | undefined)?.entries,
  );
  return [...out.values()].sort((a, b) => a.next - b.next || a.created - b.created);
}

function countOf(entries: Map<string, ScheduleEntry>, owner: Owner): number {
  let n = 0;
  for (const e of entries.values()) if (e.owner === owner) n++;
  return n;
}

/** `every` as seconds. */
function parseEvery(every: number | string): number {
  let seconds: number;
  if (typeof every === "number") seconds = every;
  else {
    const m = DURATION.exec(every);
    if (!m) throw new Error(`every is seconds or "90s", "5m", "2h", not ${JSON.stringify(every)}`);
    seconds = (Number(m[1]) * UNIT_MS[m[2] as "s" | "m" | "h"]) / 1000;
  }
  if (!Number.isInteger(seconds) || seconds < MIN_EVERY_S || seconds > 366 * 86_400)
    throw new Error(`every is ${MIN_EVERY_S} seconds to a year, in whole seconds`);
  return seconds;
}
