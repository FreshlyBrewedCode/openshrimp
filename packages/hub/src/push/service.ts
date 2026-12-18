import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  fromBase64url,
  toBase64url,
  type AskItem,
  type PageSummary,
  type PushMessage,
} from "@openshrimp/protocol";
import { z } from "zod";
import type { Clock, Log } from "../hub.ts";
import type { SecretStore } from "../secrets/store.ts";
import { withLockFile } from "../update/firmware-key.ts";
import { checkEndpoint, sendPush, type SendResult } from "./sender.ts";
import {
  AUTH_SECRET_BYTES,
  isP256Public,
  P256_PUBLIC_BYTES,
  p256PairFrom,
  type P256Pair,
} from "./webpush.ts";

/**
 * Web Push for questions and pages (#292, #337; ADR 0014, open question 8 as amended): a phone that turned it
 * on gets a notification when an agent, an app or the assistant asks something, while the app
 * is closed. Off by default; with no phone subscribed the hub makes no outbound call for it (no
 * timer even runs).
 *
 * - **The hub's VAPID key** (RFC 8292, a P-256 key) is kept where the hub keeps its other keys,
 *   in the secret store (ADR 0013) as `hub/push-vapid-key` (its 32-byte private scalar,
 *   base64url), made the first time a phone asks for it (`push-key`), under a lock file.
 * - **Subscriptions** belong to a phone (its key): at most one each, in `<data dir>/push.json`
 *   (mode 0600, written atomically). A phone that is removed (`device remove`), or whose push
 *   service answers 404 or 410, is dropped from it.
 * - **Pages:** a separate opt-in. The inbox tells us once, after committing a new page.
 *   No polling, replay or retry. Only the title can be previewed.
 * - **When:** a question is pushed once, `PUSH_DELAY_MS` after it appeared and only if it is
 *   still open then (answered on the shrimp at once: no push); to one phone at most one push
 *   every `PUSH_GAP_MS`, the questions that came meanwhile folded into the next one ("2 more").
 *   Questions open before push was on (or when the hub started) are not pushed.
 * - **What it says** (`messageFor`): by default who asks in general words, never the question
 *   (a locked phone shows it to whoever picks it up); with `preview` on, the asker's name and the
 *   question's headline, cut short. The push service sees neither: the payload is encrypted for
 *   the phone and padded to `PAD_TO` bytes, so even its length says nothing.
 * - **Nothing is pushed when a question is answered or withdrawn:** iOS shows every push (a
 *   silent one is punished), so the next push carries the ids still open and the phone's service
 *   worker closes the others; opening the app does the same.
 */

export const VAPID_SECRET = "hub/push-vapid-key";
/** The lock file's name, in the state dir (two first uses at once make one key). */
export const VAPID_LOCK = "push-key.lock";
/** The VAPID contact (`sub`) every hub sends: the project's page, never the owner's address. */
export const VAPID_SUB = "https://github.com/FreshlyBrewedCode/openshrimp";
export const PUSH_FILE = "push.json";

/** A question still open this long after it appeared is pushed. */
export const PUSH_DELAY_MS = 5_000;
/** One phone gets at most one push this often; what came meanwhile is folded into the next. */
export const PUSH_GAP_MS = 30_000;
/** A test push at most this often per phone. */
export const TEST_GAP_MS = 10_000;
/** How often the questions are looked at while a phone is subscribed. */
export const PUSH_LOOK_MS = 1_000;
/** Every payload is padded to this length (bytes of JSON). */
export const PAD_TO = 1024;
/** The open ids a push carries (for closing answered notifications); more: none are sent. */
export const MAX_OPEN_IDS = 20;

const Address = z.object({
  endpoint: z.string(),
  p256dh: z.string(),
  auth: z.string(),
  preview: z.boolean().default(false),
  since: z.string(),
});
const Questions = Address.extend({ channels: z.enum(["questions", "both"]).default("questions") });
const PagesOnly = Address.extend({ channels: z.literal("pages") });
type Sub = z.infer<typeof Questions> | z.infer<typeof PagesOnly>;

// A rollback treats every entry in phones as permission for questions. Keep pages-only
// subscriptions out of that map. An older writer can drop page opt-ins but never grant one.
const PushDoc = z.object({
  v: z.literal(1),
  phones: z.record(z.string(), Questions),
  pagesOnly: z.record(z.string(), PagesOnly).optional(),
});

export interface PushPhones {
  /** The paired record for a key, or null; only `phone: true` records may hold a subscription. */
  lookup(key: string): { name: string; phone?: boolean } | null;
  /**
   * The paired devices could be read just now. `lookup` fails closed (an unreadable
   * `devices.json` pairs nobody), which must not count as "every phone was removed": while this
   * says false, nothing is dropped. Absent: always readable.
   */
  readable?(): boolean;
  /**
   * The keys of every paired phone, from one read of the paired devices, or null when they can't
   * be read just now. `prune` decides from this one read when it is there (a `device remove` or
   * a broken file between two reads can't drop a phone that is still paired, nor keep one that
   * is not). Absent: `readable` and `lookup` per key, as before.
   */
  phoneKeys?(): Set<string> | null;
}

export interface PushServiceOptions {
  /** `<data dir>/push.json`; null: no data dir, push is not offered. */
  file: string | null;
  secrets: SecretStore | null;
  /** The lock file for making the VAPID key. */
  lock: string;
  phones: PushPhones;
  clock: Clock;
  log: Log;
  /** Tests: the fake push service. Default: the real `fetch`. */
  fetch?: typeof fetch;
  /** Tests: `PUSH_DELAY_MS`. */
  delayMs?: number;
  /**
   * A monotonic clock (ms) for the delay and the gaps, so a change of the wall clock neither
   * holds pushes back nor lets a burst through. Default `performance.now`. The wall clock
   * (`clock.now`) is used only for VAPID's `exp` and a subscription's `since`.
   */
  mono?: () => number;
}

export type PushError = {
  code: "invalid" | "unavailable" | "refused" | "conflict";
  message: string;
  fix: string;
};

type Phone = { key: string; name: string };
type Change = { ok: true } | ({ ok: false } & PushError);

const stale: Change = {
  ok: false,
  code: "conflict",
  message: "notification preferences changed",
  fix: "Your notification settings changed. Check them and try again.",
};
const unsaved: Change = {
  ok: false,
  code: "unavailable",
  message: "could not save notifications",
  fix: "Your hub couldn't save your notification settings. Check the hub's storage and try again.",
};

export class PushService {
  /** Per phone, including while off. A restart invalidates all pending browser work. */
  private readonly revisions = new Map<string, string>();
  private subs = new Map<string, Sub>();
  private vapid: P256Pair | null = null;
  private cancelLook: (() => void) | null = null;
  /** Open questions and when they were first seen; `null` until the first look (the baseline). */
  private seen: Map<string, number> | null = null;
  /** Per phone: the questions pushed (or folded into a push) while they stay open. */
  private readonly pushed = new Map<string, Set<string>>();
  private readonly lastSent = new Map<string, number>();
  private readonly lastTest = new Map<string, number>();
  private readonly sending = new Set<string>();
  private closed = false;
  /** The subscriptions' file; null: none (no data dir, or one in a newer format). */
  private file: string | null;

  /** The asks as the phone sees them (`OwnerAsks.list`); none until `start`. */
  private asks: (() => AskItem[]) | null = null;

  private readonly mono: () => number;

  constructor(private readonly o: PushServiceOptions) {
    this.file = o.file;
    this.mono = o.mono ?? (() => performance.now());
    this.load();
    this.prune();
  }

  /** Start looking at the questions (while a phone is subscribed). */
  start(asks: () => AskItem[]) {
    this.asks = asks;
    this.arm();
  }

  /** Push can be offered at all: a data dir for the subscriptions and a secret store for the key. */
  get available(): boolean {
    return this.file !== null && this.o.secrets !== null;
  }

  revision(key: string): string {
    const current = this.revisions.get(key);
    if (current) return current;
    const rev = crypto.randomUUID();
    this.revisions.set(key, rev);
    return rev;
  }

  /** What the phone's `hub` topic says about it. */
  state(phoneKey: string) {
    const s = this.subs.get(phoneKey);
    return {
      on: !!s && s.channels !== "pages",
      pages: !!s && s.channels !== "questions",
      preview: s?.preview ?? false,
    };
  }

  /** The VAPID public key (base64url, 65 bytes), made the first time. */
  async publicKey(): Promise<string> {
    return toBase64url((await this.key(true))!.pub);
  }

  private async key(create: boolean): Promise<P256Pair | null> {
    if (this.vapid) return this.vapid;
    const store = this.o.secrets;
    if (!store) return null;
    const kept = async () => {
      const v = await store.get(VAPID_SECRET);
      if (v === null) return null;
      const d = fromBase64url(v, 32);
      if (!d) throw new Error(`the secret ${VAPID_SECRET} is not a 32-byte key`);
      return p256PairFrom(d);
    };
    let k = await kept();
    if (!k && create)
      k = await withLockFile(this.o.lock, async () => {
        const now = await kept();
        if (now) return now;
        // A scalar below the curve's order: 32 random bytes are, but for a 2^-32 chance. Only
        // that is drawn again; a store that refuses the key fails the request (`unavailable`).
        const [d, pair] = drawP256();
        await store.set(VAPID_SECRET, toBase64url(d));
        this.o.log("push: made this hub's push key (VAPID)");
        return pair;
      });
    this.vapid = k;
    return k;
  }

  /** A phone turns push on (or changes `preview`): its subscription replaces the one it had. */
  async subscribe(
    phone: Phone,
    s: Omit<z.infer<typeof Address>, "since"> & {
      channels?: Sub["channels"] | undefined;
      rev?: string | undefined;
    },
  ): Promise<Change> {
    if (!this.available)
      return {
        ok: false,
        code: "unavailable",
        message: "no data dir or secret store",
        fix: "This hub can't send notifications: it runs without a data folder or secret store.",
      };
    const e = checkEndpoint(s.endpoint);
    if (!e.ok)
      return {
        ok: false,
        code: "refused",
        message: `endpoint refused: ${e.why}`,
        fix: "Your hub only sends notifications through Apple's, Google's, Mozilla's or Microsoft's push service, and this browser named another.",
      };
    const p256dh = fromBase64url(s.p256dh, P256_PUBLIC_BYTES);
    const auth = fromBase64url(s.auth, AUTH_SECRET_BYTES);
    if (!p256dh || !auth || !(await isP256Public(p256dh)))
      return {
        ok: false,
        code: "invalid",
        message: "p256dh or auth is not a key",
        fix: "This browser's subscription can't be used. Turn notifications off and on again.",
      };
    // Check pairing after the last await so a removal wins over a pending subscription.
    await this.key(true);
    if (!this.o.phones.lookup(phone.key)?.phone)
      return {
        ok: false,
        code: "refused",
        message: "not a phone",
        fix: "This phone is not paired.",
      };
    const had = this.subs.get(phone.key);
    // Check here, after the last await. Even Off followed by On is a new subscription.
    if (s.rev !== undefined && s.rev !== this.revision(phone.key)) return stale;
    // A questions-only app cannot give consent to show page titles on the lock screen.
    if (!s.channels && had && had.channels !== "questions" && !had.preview && s.preview)
      return {
        ok: false,
        code: "conflict",
        message: "previews also affect pages",
        fix: "Update the app to change previews for questions and sent pages together.",
      };
    const channels = s.channels ?? (had && had.channels !== "questions" ? "both" : "questions");
    // The app sends its subscription again at each start: the same one changes nothing.
    if (
      had?.endpoint === e.url.href &&
      had.p256dh === s.p256dh &&
      had.auth === s.auth &&
      had.channels === channels &&
      had.preview === s.preview
    )
      return { ok: true };
    return this.commit(
      phone,
      {
        endpoint: e.url.href,
        p256dh: s.p256dh,
        auth: s.auth,
        preview: s.preview,
        channels,
        since:
          had?.endpoint === e.url.href ? had.since : new Date(this.o.clock.now()).toISOString(),
      },
      e.url.host,
    );
  }

  /** Only remove channels or hide text. No browser subscription travels with this request. */
  reduce(phone: Phone, prefs: Pick<Sub, "channels" | "preview"> & { rev: string }): Change {
    const had = this.subs.get(phone.key);
    if (
      !had ||
      prefs.rev !== this.revision(phone.key) ||
      (had.channels !== "both" && prefs.channels !== had.channels) ||
      (!had.preview && prefs.preview)
    )
      return stale;
    return this.commit(phone, { ...had, channels: prefs.channels, preview: prefs.preview });
  }

  private commit(phone: Phone, sub: Sub, host?: string): Change {
    const had = this.subs.get(phone.key);
    const next = new Map(this.subs);
    next.set(phone.key, sub);
    if (!this.save(next)) return unsaved;
    this.subs = next;
    this.revisions.delete(phone.key);
    if (sub.channels === "pages") this.pushed.delete(phone.key);
    else if (!had || had.channels === "pages") {
      // Another phone may already be polling. Ignore questions open before this opt-in.
      this.pushed.set(
        phone.key,
        new Set(
          this.asks?.()
            .filter((a) => !a.answered)
            .map((a) => a.id),
        ),
      );
    }
    this.disarmIfIdle();
    const action = had ? "changed its notifications" : "turned notifications on";
    const detail = host ? ` (${host}${sub.preview ? ", with previews" : ""})` : "";
    this.o.log(`push: ${phone.name} ${action}${detail}`);
    this.arm();
    return { ok: true };
  }

  unsubscribe(phone: Phone, rev?: string): Change {
    if (rev !== undefined && rev !== this.revision(phone.key)) return stale;
    // Even an absent phone may still be on disk after a failed automatic removal.
    const next = new Map(this.subs);
    next.delete(phone.key);
    if (!this.save(next)) return unsaved;
    if (this.drop(phone.key)) this.o.log(`push: ${phone.name} turned notifications off`);
    return { ok: true };
  }

  private drop(key: string) {
    if (!this.subs.delete(key)) return false;
    this.revisions.delete(key);
    this.pushed.delete(key);
    this.lastSent.delete(key);
    this.disarmIfIdle();
    return true;
  }

  /** Drop the subscriptions of keys that are no longer paired phones (`device remove`). */
  prune() {
    if (this.subs.size === 0) return;
    const keys = this.o.phones.phoneKeys ? this.o.phones.phoneKeys() : undefined;
    if (
      keys === null ||
      (keys === undefined && this.o.phones.readable && !this.o.phones.readable())
    ) {
      this.o.log("push: the paired devices can't be read just now; no notifications dropped");
      return;
    }
    const paired = (key: string) => (keys ? keys.has(key) : !!this.o.phones.lookup(key)?.phone);
    let any = false;
    for (const key of [...this.subs.keys()])
      if (!paired(key)) {
        this.drop(key);
        any = true;
        this.o.log("push: dropped the notifications of a phone that was removed");
      }
    if (any) this.save(this.subs);
  }

  /** No Topic header: two distinct pages must never replace one another in transit. */
  page({ id, title, sender }: Pick<PageSummary, "id" | "title" | "sender">) {
    if (this.closed || !this.available) return;
    for (const [key, sub] of this.subs) {
      if (sub.channels === "questions") continue;
      const assistant = sender === "Your assistant";
      const msg: PushMessage = {
        v: 1,
        kind: "page",
        pageId: id,
        title: sub.preview && assistant ? "Your assistant" : "OpenShrimp",
        body: sub.preview
          ? title
          : assistant
            ? "Your assistant sent you something."
            : "A page was sent to you.",
      };
      this.send(key, sub, msg).catch(() => this.o.log("push: page notification failed"));
    }
  }

  /** "Send a test": one push now, to this phone. */
  async test(phone: { key: string; name: string }): Promise<{ ok: boolean; text: string }> {
    const sub = this.subs.get(phone.key);
    if (!sub) return { ok: false, text: "Notifications are off for this phone." };
    const now = this.mono();
    if (now - (this.lastTest.get(phone.key) ?? -Infinity) < TEST_GAP_MS)
      return {
        ok: false,
        text: "A test went out a moment ago. Wait a few seconds.",
      };
    this.lastTest.set(phone.key, now);
    const r = await this.send(
      phone.key,
      sub,
      {
        v: 1,
        kind: "test",
        title: "OpenShrimp",
        body:
          sub.channels === "pages"
            ? "Notifications work."
            : "Notifications work. A question will look like this.",
      },
      "test",
    );
    if (r.kind === "sent") return { ok: true, text: "Sent. It should show in a moment." };
    if (r.kind === "gone")
      return {
        ok: false,
        text: "The push service says this phone's subscription is gone. Turn notifications on again.",
      };
    return { ok: false, text: `It did not go out: ${r.why}.` };
  }

  close() {
    this.closed = true;
    this.cancelLook?.();
    this.cancelLook = null;
  }

  // ---------- the look at the questions ----------

  private hasQuestions() {
    return [...this.subs.values()].some((s) => s.channels !== "pages");
  }

  private arm() {
    if (this.closed || !this.available || this.cancelLook || !this.hasQuestions() || !this.asks)
      return;
    // The baseline is what is open when the look starts (push turned on, or the hub started).
    if (this.seen === null) this.look();
    this.cancelLook = this.o.clock.later(PUSH_LOOK_MS, () => {
      this.cancelLook = null;
      if (!this.hasQuestions()) {
        this.seen = null;
        return;
      }
      this.look();
      this.arm();
    });
  }

  private disarmIfIdle() {
    if (this.hasQuestions()) return;
    this.cancelLook?.();
    this.cancelLook = null;
    this.seen = null;
  }

  /** @internal (tests call it through the clock): one look at the questions. */
  look() {
    const now = this.mono();
    const open = (this.asks?.() ?? []).filter((a) => !a.answered);
    const ids = new Set(open.map((a) => a.id));
    if (this.seen === null) {
      // The first look: what is open now was open before push was on. Never pushed.
      this.seen = new Map(open.map((a) => [a.id, -Infinity]));
      return;
    }
    for (const id of [...this.seen.keys()]) if (!ids.has(id)) this.seen.delete(id);
    for (const a of open) if (!this.seen.has(a.id)) this.seen.set(a.id, now);
    for (const set of this.pushed.values())
      for (const id of [...set]) if (!ids.has(id)) set.delete(id);
    const due = open
      .filter((a) => {
        const at = this.seen!.get(a.id)!;
        return at !== -Infinity && now - at >= (this.o.delayMs ?? PUSH_DELAY_MS);
      })
      .sort((a, b) => b.at - a.at);
    if (due.length === 0) return;
    // Who is paired can't be read just now: wait (the questions stay due), drop nothing.
    if (this.o.phones.readable && !this.o.phones.readable()) return;
    const openIds = open.length <= MAX_OPEN_IDS ? open.map((a) => a.id) : undefined;
    for (const [key, sub] of this.subs) {
      if (sub.channels === "pages" || this.sending.has(key)) continue;
      const done = this.pushed.get(key) ?? new Set<string>();
      const fresh = due.filter((a) => !done.has(a.id));
      if (fresh.length === 0) continue;
      if (now - (this.lastSent.get(key) ?? -Infinity) < PUSH_GAP_MS) continue;
      for (const a of fresh) done.add(a.id);
      this.pushed.set(key, done);
      this.lastSent.set(key, now);
      const msg = messageFor(fresh[0]!, fresh.length - 1, sub.preview, openIds);
      this.send(key, sub, msg, "asks").catch((e: unknown) =>
        this.o.log(`push: not sent (${(e as Error).message})`),
      );
    }
  }

  private async send(key: string, sub: Sub, msg: PushMessage, topic?: string): Promise<SendResult> {
    const name = this.o.phones.lookup(key)?.name ?? "a phone";
    if (!this.o.phones.lookup(key)?.phone) {
      if (this.o.phones.readable && !this.o.phones.readable())
        return { kind: "failed", why: "the paired devices can't be read just now" };
      this.prune();
      return { kind: "gone", status: 0 };
    }
    const vapid = await this.key(false).catch(() => null);
    if (!vapid) {
      this.o.log("push: the push key is not readable; nothing sent");
      return { kind: "failed", why: "the hub's push key is not readable" };
    }
    if (msg.kind === "ask") this.sending.add(key);
    try {
      const r = await sendPush(
        {
          endpoint: sub.endpoint,
          p256dh: fromBase64url(sub.p256dh, P256_PUBLIC_BYTES)!,
          auth: fromBase64url(sub.auth, AUTH_SECRET_BYTES)!,
        },
        fitted(msg),
        {
          vapid,
          sub: VAPID_SUB,
          nowS: Math.floor(this.o.clock.now() / 1000),
          ...(topic ? { topic } : {}),
          // Encryption and the key lookup both yield. Check again at the actual POST.
          current: () =>
            !this.closed && this.subs.get(key) === sub && !!this.o.phones.lookup(key)?.phone,
          urgency: msg.kind === "ask" ? "high" : "normal",
          padTo: PAD_TO,
          ...(this.o.fetch ? { fetch: this.o.fetch } : {}),
        },
      );
      if (r.kind === "gone" && this.subs.get(key)?.endpoint === sub.endpoint) {
        this.drop(key);
        this.save(this.subs);
        this.o.log(
          `push: ${name} lost its subscription (the push service answered ${r.status}): dropped`,
        );
      } else if (r.kind === "failed") this.o.log(`push: to ${name}: not sent (${r.why})`);
      else if (r.kind === "sent")
        this.o.log(
          `push: to ${name}: ${msg.kind === "ask" ? "a question" : msg.kind === "page" ? "a page" : "a test"}`,
        );
      return r;
    } finally {
      if (msg.kind === "ask") this.sending.delete(key);
    }
  }

  // ---------- the file ----------

  private load() {
    const file = this.file;
    if (!file || !existsSync(file)) return;
    try {
      const doc = PushDoc.parse(JSON.parse(readFileSync(file, "utf8")));
      this.subs = new Map<string, Sub>([
        ...Object.entries(doc.phones),
        ...Object.entries(doc.pagesOnly ?? {}),
      ]);
    } catch {
      const v = (() => {
        try {
          return (JSON.parse(readFileSync(file, "utf8")) as { v?: unknown }).v;
        } catch {
          return undefined;
        }
      })();
      // A newer format is left as it is (an older hub after a rollback); anything else is set aside.
      if (typeof v === "number" && v > 1) {
        this.o.log(
          `push: ${file} is in format ${v}; this hub reads format 1: notifications are off for this run`,
        );
        this.file = null;
        return;
      }
      const aside = `${file}.corrupt-${this.o.clock.now()}`;
      try {
        renameSync(file, aside);
      } catch {
        /* left where it is */
      }
      // Never the parser's words: they quote the file, and it holds the push addresses.
      this.o.log(
        `push: ${file} is not readable or not in the expected shape: set aside as ${aside}`,
      );
    }
  }

  /**
   * Owner edits publish only after rename. Automatic removal (prune, 404/410) takes effect
   * immediately even on a full disk. Nothing is written after `close`.
   */
  private save(subs: Map<string, Sub>): boolean {
    const file = this.file;
    if (!file || this.closed) return false;
    const phones: Record<string, Sub> = {};
    const pagesOnly: Record<string, Sub> = {};
    for (const [key, s] of subs) {
      if (s.channels === "pages") pagesOnly[key] = s;
      else phones[key] = s;
    }
    const doc = { v: 1, phones, pagesOnly };
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const fd = openSync(tmp, "w", 0o600);
      try {
        writeFileSync(fd, `${JSON.stringify(doc, null, 2)}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, file);
      return true;
    } catch (e) {
      this.o.log(
        `push: ${file} could not be written (${(e as NodeJS.ErrnoException).code ?? "error"})`,
      );
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* nothing left to clean */
      }
      return false;
    }
  }
}

/** A P-256 key from random bytes; a scalar out of range (a 2^-32 chance) is drawn again. */
function drawP256(): [Uint8Array, P256Pair] {
  for (;;) {
    const d = new Uint8Array(randomBytes(32));
    try {
      return [d, p256PairFrom(d)];
    } catch {
      /* out of range: draw again */
    }
  }
}

const bytes = (m: unknown) => new TextEncoder().encode(JSON.stringify(m)).length;

/**
 * The message as it fits in `PAD_TO` bytes, so every push is padded to the same length and its
 * length says nothing, however long the question: past it the open ids go first, then the
 * question's words (general text instead). Only an absurdly long question id (they are short
 * names, not words) is left longer, and then the length tells that id's length, nothing more.
 */
export function fitted(m: PushMessage): PushMessage {
  if (bytes(m) <= PAD_TO || m.kind !== "ask") return m;
  const { open: _open, ...noOpen } = m;
  if (bytes(noOpen) <= PAD_TO) return noOpen;
  return {
    ...noOpen,
    title: "OpenShrimp",
    body: "Something is asking you. Open OpenShrimp to answer.",
  };
}

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** Who asks, in general words: what a locked phone may show anyone. */
const WHO: Record<AskItem["source"], string> = {
  talk: "Your assistant",
  agent: "An agent",
  app: "An app",
};

/**
 * The notification for a question (and `more` that came with it). Without `preview` it names
 * the kind of asker only; with it, the asker and the question's headline, cut short. Text only.
 */
export function messageFor(
  a: AskItem,
  more: number,
  preview: boolean,
  open?: string[],
): PushMessage {
  const also =
    more > 0
      ? ` ${more === 1 ? "One more question is" : `${more} more questions are`} waiting.`
      : "";
  return {
    v: 1,
    kind: "ask",
    ask: a.id,
    title: preview ? cut(oneLine(a.from), 40) : `${WHO[a.source]} asks you something`,
    body: preview
      ? cut(oneLine(a.headline ?? a.question), 140) + also
      : `Open OpenShrimp to answer.${also}`,
    ...(open ? { open } : {}),
  };
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
