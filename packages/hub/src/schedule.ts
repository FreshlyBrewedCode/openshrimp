import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Clock, Log, Owner } from "./hub.ts";
import { TooLargeError, type DocStore } from "./store.ts";
import { checkTimeZone, fromWallTime, localTimeZone, nextWallTime } from "./wallclock.ts";

/**
 * The schedule store: "run this target of this owner at this time", kept across restarts
 * (ADR 0007: an app's `triggers` and its `schedule` tool both end up here).
 *
 *   const s = new Scheduler({ docs, clock, log });
 *   s.handle("app:reminders", (entry, fire) => runtime.call("reminders", entry.target, entry.params));
 *   s.start();
 *   s.add({ owner: "app:reminders", id: "r1", target: "fire", params: { id: "r1" }, at: "19:00" });
 *   s.cancel("app:reminders", "r1");
 *
 * **When** (exactly one of `at` and `every`):
 *
 *   at: 1765130400000                 once, at this instant (epoch ms)
 *   at: "2026-12-08T19:00:00+01:00"   once, ISO 8601; without an offset it is wall-clock time
 *   at: "+30m"                        once, from now (s, m, h, d)
 *   at: "19:00"                       once, the next time the clock shows 19:00
 *   at: "19:00", repeat: "daily"      every day at 19:00 (or "weekdays": Monday to Friday)
 *   every: 300 | "5m"                 every 5 minutes from now (seconds, or s/m/h; at least 10 s)
 *
 * Wall-clock times are in the scheduler's `timeZone`: the hub's local zone unless given (tests
 * pin one). A daily entry keeps its wall time ("19:00"), so it follows DST and a changed zone;
 * over a DST change it fires once a day all the same (see wallclock.ts: a skipped 02:30 fires at
 * 03:30, a repeated one at the first). `every` is plain elapsed time, unaffected by DST.
 *
 * **Firing:** each due entry is handed to the handler registered for its owner, one at a time,
 * in order of due time. Before the handler runs, a one-off entry is removed and a repeating one
 * moves to its next time, and that is saved: an entry fires at most once per due time, even if
 * the hub dies in the handler. A handler that throws is logged; the entry stays as advanced.
 * An entry whose owner has no handler (an app not loaded yet) stays stored and fires late once
 * one is registered.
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
/** Entries per owner. */
export const MAX_ENTRIES_PER_OWNER = 500;
/** `params`, serialized. */
export const MAX_PARAMS_BYTES = 4096;

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const TARGET = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const HHMM = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;
const ISO =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const RELATIVE = /^\+(\d{1,7})([smhd])$/;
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
  owner: z.string().min(1).max(80),
  target: z.string().regex(TARGET),
  params: z.unknown().optional(),
  at: z.union([z.number(), z.string().regex(HHMM)]).optional(),
  repeat: z.enum(["daily", "weekdays"]).optional(),
  every: z.number().int().min(MIN_EVERY_S).optional(),
  /** When it fires next (epoch ms). */
  next: z.number(),
  created: z.number(),
});
export type ScheduleEntry = z.infer<typeof Entry>;

/** Passed to a handler with the entry. */
export interface Firing {
  /** When it was due (epoch ms). */
  due: number;
  /** It fires `LATE_MS` or more after `due` (typically: the hub was down). */
  late: boolean;
}

export type ScheduleHandler = (entry: ScheduleEntry, fire: Firing) => void | Promise<void>;

/** The schedule store's document (in the data dir's root store). */
export const SCHEDULES_DOC = "schedules";
const File = z.object({ version: z.literal(1), entries: z.array(z.unknown()) });

const keyOf = (owner: string, id: string) => `${owner}\u0000${id}`;

export interface SchedulerOptions {
  /** Where `schedules.json` lives. */
  docs: DocStore;
  clock: Clock;
  log?: Log;
  /** IANA zone for wall-clock times; the hub's local zone by default. */
  timeZone?: string;
}

export class Scheduler {
  readonly timeZone: string;
  private readonly docs: DocStore;
  private readonly clock: Clock;
  private readonly log: Log;
  private entries = new Map<string, ScheduleEntry>();
  private handlers = new Map<Owner, ScheduleHandler>();
  private started = false;
  private cancelTimer: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private again = false;

  constructor(opts: SchedulerOptions) {
    this.docs = opts.docs;
    this.clock = opts.clock;
    this.log = opts.log ?? (() => {});
    this.timeZone = checkTimeZone(opts.timeZone ?? localTimeZone());
    this.load();
  }

  /** Begin firing (what is already due fires now). Register the handlers you have first. */
  start(): void {
    this.started = true;
    this.kick();
  }

  /** Stop firing; resolves when a running handler is done. Entries stay stored. */
  async stop(): Promise<void> {
    this.started = false;
    this.cancelTimer?.();
    this.cancelTimer = null;
    await this.idle();
  }

  /** Resolves when no handler is running (tests: after moving the clock). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** The handler for an owner's entries (one per owner); its due entries fire now. Returns an unregister function. */
  handle(owner: Owner, handler: ScheduleHandler): () => void {
    this.handlers.set(owner, handler);
    this.kick();
    return () => {
      if (this.handlers.get(owner) === handler) this.handlers.delete(owner);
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
    this.save(next);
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
    for (const op of ops) {
      if ("cancel" in op) {
        next.delete(keyOf(op.owner, op.cancel));
        continue;
      }
      const entry = this.normalize(op.add, now);
      const key = keyOf(entry.owner, entry.id);
      if (!next.has(key) && countOf(next, entry.owner) >= MAX_ENTRIES_PER_OWNER)
        throw new Error(`${entry.owner} has ${MAX_ENTRIES_PER_OWNER} schedules, the most allowed`);
      next.set(key, entry);
    }
    this.save(next);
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
    this.save(next);
    this.entries = next;
    this.kick();
    return true;
  }

  /** Remove every entry of an owner (an app is removed); returns how many. */
  cancelAll(owner: Owner): number {
    const next = new Map([...this.entries].filter(([, e]) => e.owner !== owner));
    const n = this.entries.size - next.size;
    if (n) {
      this.save(next);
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
    if (typeof input.owner !== "string" || input.owner.length < 1 || input.owner.length > 80)
      throw new Error("a schedule needs an owner");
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
    const rel = RELATIVE.exec(at);
    if (rel) return now + Number(rel[1]) * UNIT_MS[rel[2] as keyof typeof UNIT_MS];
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
    throw new Error(`at is epoch ms, an ISO time, "+30m" or "19:00", not ${JSON.stringify(at)}`);
  }

  private load() {
    const raw = this.docs.get(SCHEDULES_DOC);
    if (raw === undefined) return;
    const file = File.safeParse(raw);
    if (!file.success) {
      this.docs.setAside(SCHEDULES_DOC, "is not a schedule file");
      return;
    }
    for (const item of file.data.entries) {
      const e = Entry.safeParse(item);
      if (e.success) this.entries.set(keyOf(e.data.owner, e.data.id), e.data);
      else this.log(`schedules: dropped an unreadable entry: ${JSON.stringify(item)}`);
    }
  }

  private save(entries: Map<string, ScheduleEntry>) {
    try {
      this.docs.set(SCHEDULES_DOC, { version: 1, entries: [...entries.values()] });
    } catch (e) {
      if (e instanceof TooLargeError) throw new Error("the schedule store is full");
      throw e;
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

  /** Run what is due, or note that it should run again when the current run is over. */
  private kick() {
    if (!this.started) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.run().finally(() => {
      this.running = null;
      this.arm();
    });
  }

  private async run() {
    do {
      this.again = false;
      const now = this.clock.now();
      const due = this.list().filter((e) => e.next <= now && this.handlers.has(e.owner));
      for (const planned of due) {
        if (!this.started) return;
        const key = keyOf(planned.owner, planned.id);
        const e = this.entries.get(key);
        // Cancelled or replaced by an earlier handler in this run.
        if (e !== planned) continue;
        const at = this.clock.now();
        const next = this.following(e, at);
        const entries = new Map(this.entries);
        if (next === undefined) entries.delete(key);
        else entries.set(key, { ...e, next });
        try {
          this.save(entries);
        } catch (err) {
          // Advance in memory all the same (no tight loop); the next save writes it.
          this.log(`schedules: could not save: ${(err as Error).message}`);
        }
        this.entries = entries;
        const fire = { due: e.next, late: at - e.next >= LATE_MS };
        const handler = this.handlers.get(e.owner);
        try {
          await handler?.(e, fire);
        } catch (err) {
          this.log(`schedules: ${e.owner} ${e.target} (${e.id}) failed: ${(err as Error).message}`);
        }
      }
    } while (this.again && this.started);
  }

  /** One timer, for the next entry that has a handler. */
  private arm() {
    this.cancelTimer?.();
    this.cancelTimer = null;
    if (!this.started) return;
    let next = Infinity;
    for (const e of this.entries.values())
      if (this.handlers.has(e.owner) && e.next < next) next = e.next;
    if (next === Infinity) return;
    const wait = Math.min(Math.max(next - this.clock.now(), 0), MAX_SLEEP_MS);
    this.cancelTimer = this.clock.later(wait, () => {
      this.cancelTimer = null;
      this.kick();
    });
  }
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
