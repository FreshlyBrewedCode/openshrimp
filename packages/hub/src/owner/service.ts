import { randomUUID } from "node:crypto";
import {
  fromBase64url,
  KEY_BYTES,
  isPageOp,
  isLivePageOp,
  offersPageRow,
  type PageView,
  OWNER_OPS,
  OWNER_TOPICS,
  OWNER_VERSION,
  parseOwnerMessage,
  PROTOCOL_VERSION,
  SIGNATURE_BYTES,
  signInPayload,
  toBase64url,
  type OwnerError,
  type OwnerErrorCode,
  type OwnerEvent,
  type OwnerHello,
  type OwnerHubMessage,
  type OwnerRequest,
  type PageOpenResult,
  type PageUpdateResult,
  type PlaybackState,
  type Topic,
  type UpdatesState,
} from "@openshrimp/protocol";
import type { AppRuntime } from "../apps/runtime.ts";
import type { Brains } from "../brain/index.ts";
import { ConnectionsError } from "../connections/store.ts";
import type { Connections } from "../connections/proxy.ts";
import { LoginError } from "../connections/oauth/flow.ts";
import { fingerprint, verifyEd25519, type DeviceDirectory } from "../device-auth.ts";
import { isPhone, type DeviceStore } from "../devices.ts";
import type { Clock, Hub, Log } from "../hub.ts";
import { InboxError, type PageInbox } from "../pages.ts";
import { ResourceError } from "../resource-store.ts";
import type { Pairing } from "../pairing.ts";
import type { PushService } from "../push/service.ts";
import type { SecretStore } from "../secrets/index.ts";
import type { OwnerHandle, OwnerLinkIo, OwnerRole } from "../secure-link.ts";
import type { TalkFlow } from "../talk.ts";
import { SettingsError, type ReleaseChecks } from "../update/checks.ts";
import type { SystemUpdate } from "../update/system.ts";
import { OwnerAsks } from "./asks.ts";
import { askNetworks } from "./networks.ts";
import { OwnerPairFlow } from "./pair-flow.ts";
import { setHeadlines } from "./headlines.ts";
import { setRole } from "./roles.ts";
import { OwnerState } from "./state.ts";

/**
 * The owner role on the hub (ADR 0014, section 4): one `OwnerSession` per phone link, made by
 * the link session (secure-link.ts) when a link's first message is `owner-hello`. The vocabulary
 * is in `packages/protocol` (owner.ts); this file decides who may speak it and what each request
 * does.
 *
 * - **Who:** a key whose record in `devices.json` is of kind `phone` (`openshrimp device invite`), its
 *   signature over this link's handshake hash; a shrimp's or a simulator's key gets
 *   `owner-error not-a-phone`, an unknown one `not-paired` (after the same short delay as a
 *   device's failed sign-in). A phone removed while connected (`device remove`) is closed with
 *   `not-paired`.
 * - **State:** pushed per topic while subscribed, as a snapshot and then changes, looked at every
 *   `OWNER_TICK_MS` (and at once after a request); unchanged state sends nothing.
 * - **Requests:** each answered once; every one logged with the phone's name. Not here, by
 *   design: adding a stdio connection, enrolling a phone, tokens, reading a secret.
 */

/** How often the state is looked at for changes while a phone listens. */
export const OWNER_TICK_MS = 250;
/** A link must say `owner-hello` within this (the link session routes on the first message). */
export const OWNER_HELLO_MS = 5000;
/**
 * The limits on one phone (or whatever holds its key), so it cannot wear the hub down: the
 * topics a link listens to (the six and a few shrimps' screens: every one is looked at every
 * `OWNER_TICK_MS`), the requests it may have open at once, its request rate (a bucket of
 * `OWNER_BURST`, refilled at `OWNER_RATE` a second), and the links one phone holds at once (a
 * newer one closes the oldest: a phone that reconnects never piles up links).
 */
export const MAX_OWNER_TOPICS = 16;
export const MAX_OWNER_INFLIGHT = 8;
export const OWNER_BURST = 40;
export const OWNER_RATE = 10;
export const MAX_PHONE_LINKS = 3;

/** One line for the log: what a phone sent can't start a line of its own. */
const oneLine = (line: string) => line.replace(/\p{Cc}|[\u2028\u2029]/gu, "?");

export interface OwnerServiceOptions {
  hub: Hub;
  hubName: string;
  directory: DeviceDirectory;
  /** The device store (the hub writes it for pairing from the phone, and forgetting a shrimp). */
  devices: DeviceStore | null;
  apps: AppRuntime | null;
  pages: PageInbox | null;
  connections: Connections;
  brains: Brains;
  secrets: SecretStore | null;
  talk: TalkFlow | null;
  /** The shrimps' pairing core: the phone opens its window (ADR 0010's PWA flows). */
  pairing: Pairing;
  configDir: string;
  /** `http://127.0.0.1:<port>`: where a sign-in's redirect lands (the hub's loopback callback). */
  redirectBase: () => string;
  /** The release check (the `updates` topic and requests); null: this hub does not check. */
  updates?: ReleaseChecks | null;
  /** The system update (#237: `updates-start`, `-later`, `-cancel`); null: none here. */
  system?: () => SystemUpdate | null;
  /** Web Push for questions (#292); null: this hub doesn't offer it. */
  push?: () => PushService | null;
  /** How much of its image a shrimp being updated has (percent), for the phone's "Updating". */
  progress?: (shrimp: string) => number | null;
  /** The hub's tailnet listener as `address:port` while it is ready (tailnet.ts); else null. */
  tailnetEndpoint?: () => string | null;
  /** Spoken replies; absent: this hub has none (no `settings.playback`, no `set-playback`). */
  playback?: {
    state(): PlaybackState;
    /** Keeps and applies the choice at once; throws when it can't (a voice not installed). */
    set(value: Omit<PlaybackState, "ready">): PlaybackState;
  };
  clock: Clock;
  log: Log;
  /** How long a failed sign-in waits before its answer (the hub's `signInFailDelayMs`). */
  failDelayMs?: number;
}

export class OwnerService implements OwnerRole {
  readonly asks: OwnerAsks;
  readonly state: OwnerState;
  readonly o: OwnerServiceOptions;
  private readonly sessions = new Set<OwnerSession>();
  private cancelTick: (() => void) | null = null;

  constructor(opts: OwnerServiceOptions) {
    const o = { ...opts, log: (line: string) => opts.log(oneLine(line)) };
    this.o = o;
    const shrimps = () => this.state.onlineShrimps();
    this.asks = new OwnerAsks({
      hub: o.hub,
      talk: o.talk,
      appTitle: (id) => o.apps?.list().find((a) => a.id === id)?.title,
      shrimps,
      clock: o.clock,
      log: o.log,
    });
    this.state = new OwnerState({
      hub: o.hub,
      hubId: toBase64url(o.hub.hubId),
      hubName: o.hubName,
      devices: o.devices,
      apps: o.apps,
      connections: o.connections,
      brains: o.brains,
      secrets: o.secrets,
      asks: this.asks,
    });
  }

  connect(io: OwnerLinkIo): OwnerHandle {
    const s = new OwnerSession(this, io);
    this.sessions.add(s);
    return {
      receive: (text) => s.receive(text),
      closed: () => {
        s.end();
        this.sessions.delete(s);
      },
    };
  }

  /** @internal A session wants its topics looked at soon. */
  arm() {
    if (this.cancelTick) return;
    this.cancelTick = this.o.clock.later(OWNER_TICK_MS, () => {
      this.cancelTick = null;
      let any = false;
      for (const s of this.sessions) if (s.push()) any = true;
      if (any) this.arm();
    });
  }

  /** An event for every signed-in phone (the system update's, #237). */
  broadcast(e: OwnerEvent) {
    for (const s of this.sessions) s.notify(e);
    this.arm();
  }

  /** `devices.json` changed: phones no longer paired are closed (`not-paired`). */
  recheck() {
    for (const s of [...this.sessions]) s.recheck();
  }

  /** @internal */
  forget(s: OwnerSession) {
    this.sessions.delete(s);
  }

  /** @internal A phone signed in on `s`: its oldest links go beyond `MAX_PHONE_LINKS`. */
  signedIn(s: OwnerSession, key: string) {
    const same = [...this.sessions].filter((x) => x !== s && x.key === key);
    for (const old of same.slice(0, Math.max(0, same.length - (MAX_PHONE_LINKS - 1))))
      old.close("a newer link of the same phone");
  }

  /** Close every phone's link (they reconnect by themselves). */
  disconnectAll(why = "the hub closed it") {
    for (const s of [...this.sessions]) s.close(why);
    this.sessions.clear();
  }

  close() {
    this.cancelTick?.();
    this.cancelTick = null;
    this.disconnectAll("the hub stops");
    this.asks.close();
    this.state.close();
  }
}

interface Phone {
  name: string;
  key: string;
  fingerprint: string;
}

type Res =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; code: OwnerErrorCode; message: string; fix: string };

const fail = (code: OwnerErrorCode, message: string, fix: string): Res => ({
  ok: false,
  code,
  message,
  fix,
});

class OwnerSession {
  private phone: Phone | null = null;
  private ended = false;
  private refusing = false;
  private cancelHello: (() => void) | null;
  /** What each subscribed topic last sent: per list item its JSON and the order; else the JSON. */
  private readonly sent = new Map<
    string,
    { items: Map<string, string>; order: string[] } | { json: string }
  >();
  /** The only projection this link may act on. Never shared with another phone or tab. */
  private watch: PageView | null = null;
  private watchRequest = -1;
  private matchesWatch(pageId: string, watchId: string | { requestId: number }) {
    return (
      this.watch?.pageId === pageId &&
      (typeof watchId === "string"
        ? this.watch.watchId === watchId
        : this.watchRequest === watchId.requestId)
    );
  }
  private readonly flows = new Map<string, OwnerPairFlow>();
  /** Requests running now, and the rate bucket (`OWNER_BURST`, `OWNER_RATE`). */
  private inflight = 0;
  private tokens = OWNER_BURST;
  private filled: number;
  /** Whether this phone's record trusts it (read at each request: `device trust` applies at once). */
  private trusted = true;

  constructor(
    private readonly svc: OwnerService,
    private readonly io: OwnerLinkIo,
  ) {
    this.filled = svc.o.clock.now();
    this.cancelHello = svc.o.clock.later(OWNER_HELLO_MS, () => {
      if (!this.phone) this.close(`no owner-hello within ${OWNER_HELLO_MS / 1000} s`);
    });
  }

  private get o() {
    return this.svc.o;
  }

  /** The phone's key once signed in. */
  get key(): string | null {
    return this.phone?.key ?? null;
  }

  private send(m: OwnerHubMessage) {
    // A delivery or expiry can race the devices.json watch without a phone request.
    if (
      !this.ended &&
      (m.t === "page-view" || ((m.t === "snapshot" || m.t === "change") && m.topic === "pages"))
    )
      this.recheck();
    if (!this.ended) this.io.send(JSON.stringify(m));
  }

  close(why: string) {
    if (this.ended) return;
    this.o.log(`owner: ${this.phone ? `phone ${this.phone.name}` : "a link"} closed: ${why}`);
    this.end();
    this.io.close();
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    this.watch = null;
    this.cancelHello?.();
    for (const f of this.flows.values()) if (!f.closed) this.o.pairing.close("ended");
    this.flows.clear();
    if (this.phone) {
      this.o.directory.seen?.(this.phone.key, this.o.clock.now());
      this.o.log(`owner: phone ${this.phone.name} (${this.phone.fingerprint}) disconnected`);
    }
    this.svc.forget(this);
  }

  /** A refusal for good: `owner-error`, then the link closes (after a delay for a failed sign-in). */
  private refuse(code: OwnerError["code"], message: string, log: string, delay = 0) {
    this.refusing = true;
    this.cancelHello?.();
    this.o.log(`owner: refused (${this.io.where}): ${log}`);
    const go = () => {
      this.send({ t: "owner-error", code, message });
      this.end();
      this.io.close();
    };
    if (delay > 0) this.o.clock.later(delay, go);
    else go();
  }

  recheck() {
    if (!this.phone) return;
    const rec = this.o.directory.lookup(this.phone.key);
    if (!rec || !rec.phone) {
      this.o.log(`owner: phone ${this.phone.name} was removed: closing its link`);
      this.send({
        t: "owner-error",
        code: "not-paired",
        message: "this phone is not paired any more",
      });
      this.end();
      this.io.close();
    }
  }

  receive(text: string) {
    if (this.ended || this.refusing) return;
    const r = parseOwnerMessage(text);
    if (!r.ok) {
      if (!this.phone) return this.refuse("invalid", r.error, `not an owner-hello: ${r.error}`);
      // A request we could not read: answered when it has an id, else dropped.
      const id = peekId(text);
      const op = peekOp(text);
      if (id !== null)
        this.send({
          t: "res",
          id,
          ok: false,
          error: {
            code: op && !OWNER_OPS.includes(op as never) ? "unknown" : "invalid",
            message: op && (isPageOp(op) || isLivePageOp(op)) ? "invalid page request" : r.error,
            fix: "The app and the hub don't match. Reload the app.",
          },
        });
      return;
    }
    const m = r.message;
    if (m.t === "owner-hello") return this.hello(m);
    if (!this.phone)
      return this.refuse("invalid", "say owner-hello first", "a request before owner-hello");
    // A replacement ends the previous watch even if the new request hits the rate limit.
    if (m.op === "page-watch" || m.op === "page-open") this.watch = null;
    // The limits (`MAX_OWNER_INFLIGHT`, `OWNER_BURST`/`OWNER_RATE`): refused, not queued.
    const now = this.o.clock.now();
    this.tokens = Math.min(OWNER_BURST, this.tokens + ((now - this.filled) / 1000) * OWNER_RATE);
    this.filled = now;
    if (this.inflight >= MAX_OWNER_INFLIGHT || this.tokens < 1) {
      if (m.op === "page-unwatch" && this.matchesWatch(m.pageId, m.watchId)) this.watch = null;
      this.o.log(`owner: phone ${this.phone.name}: ${m.op} refused (too many requests)`);
      this.send({
        t: "res",
        id: m.id,
        ok: false,
        error: {
          code: "unavailable",
          message: "too many requests",
          fix: "The hub is busy with this phone's requests. Try again in a moment.",
        },
      });
      return;
    }
    this.tokens -= 1;
    void this.request(m);
  }

  private hello(m: OwnerHello) {
    if (this.phone) return; // a second hello changes nothing
    if (m.v !== PROTOCOL_VERSION)
      return this.refuse(
        "version",
        `this link speaks version ${PROTOCOL_VERSION}`,
        `version ${m.v}`,
      );
    const key = fromBase64url(m.key, KEY_BYTES);
    const sig = fromBase64url(m.sig, SIGNATURE_BYTES);
    const delay = this.o.failDelayMs ?? 1000;
    const payload =
      key && signInPayload({ v: m.v, hubId: this.o.hub.hubId, nonce: this.io.hash, key });
    if (!key || !sig || !payload || !verifyEd25519(payload, key, sig))
      return this.refuse("sign-in", "bad signature", "bad signature", delay);
    const fp = fingerprint(key);
    const rec = this.o.directory.lookup(m.key);
    if (!rec)
      return this.refuse("not-paired", `not paired: key ${fp}`, `key ${fp} is not paired`, delay);
    if (!rec.phone)
      return this.refuse(
        "not-a-phone",
        `${rec.name} is paired as a device, not as a phone`,
        `${rec.name} (${fp}) is not a phone: the owner role is for phones (openshrimp device invite)`,
        delay,
      );
    this.cancelHello?.();
    this.cancelHello = null;
    this.phone = { name: rec.name, key: rec.key, fingerprint: rec.fingerprint };
    this.o.directory.seen?.(rec.key, this.o.clock.now());
    this.o.log(
      `owner: phone ${rec.name} (${rec.fingerprint}) connected (${this.io.where}, ${JSON.stringify(m.app)}, owner ${m.owner})`,
    );
    this.svc.signedIn(this, rec.key);
    this.send({
      t: "owner-welcome",
      owner: OWNER_VERSION,
      hub: { id: toBase64url(this.o.hub.hubId), name: this.o.hubName, version: this.o.hub.version },
      phone: { name: rec.name, fingerprint: rec.fingerprint },
      now: this.o.clock.now(),
      ops: OWNER_OPS.filter(
        (op) =>
          (this.o.pages !== null || !(isPageOp(op) || isLivePageOp(op))) &&
          (this.o.playback !== undefined || op !== "set-playback"),
      ),
    });
  }

  // ---------- state ----------

  private data(topic: string): unknown {
    const st = this.svc.state;
    switch (topic) {
      case "hub": {
        const push = this.o.push?.();
        return {
          ...st.hub(this.phone!.name),
          ...(push?.available
            ? { push: { ...push.state(this.phone!.key), rev: push.revision(this.phone!.key) } }
            : {}),
        };
      }
      case "shrimps":
        return st.shrimps();
      case "apps":
        return st.apps();
      case "connections":
        return st.connections();
      case "asks":
        return this.svc.asks.list();
      case "pages":
        try {
          return this.o.pages?.list() ?? { unavailable: true };
        } catch {
          // A storage failure must neither leak details nor interrupt asks or the owner tick.
          return { unavailable: true };
        }
      case "settings":
        return {
          ...st.settings(),
          ...(this.o.playback ? { playback: this.o.playback.state() } : {}),
        };
      case "updates":
        return withProgress(
          this.o.updates?.state() ?? noUpdates(this.o.hub.version),
          this.o.progress,
        );
      default:
        return st.screen(topic.slice("screen:".length));
    }
  }

  private snapshot(topic: string, data = this.data(topic)) {
    if (Array.isArray(data)) {
      const items = data as { id: string }[];
      this.sent.set(topic, {
        items: new Map(items.map((i) => [i.id, JSON.stringify(i)])),
        order: items.map((i) => i.id),
      });
    } else this.sent.set(topic, { json: JSON.stringify(data) });
    this.send({ t: "snapshot", topic: topic as Topic, data });
  }

  private projection(pageId: string, watchId: string): PageView {
    try {
      if (this.o.pages) return { pageId, watchId, state: this.o.pages.view(pageId) };
    } catch {
      // A store failure clears all offers. Keep watching for recovery.
    }
    return { pageId, watchId, state: { kind: "unavailable" } };
  }

  /** Send what changed in every subscribed topic. True while it listens to anything. */
  push(): boolean {
    if (this.ended || !this.phone) return false;
    for (const [topic, last] of this.sent) {
      const data = this.data(topic);
      // Switch between summaries and an unavailable inbox with a fresh baseline.
      if (topic === "pages" && Array.isArray(data) !== "items" in last) {
        this.snapshot(topic, data);
        continue;
      }
      if ("json" in last) {
        const json = JSON.stringify(data);
        if (json === last.json) continue;
        last.json = json;
        this.send({ t: "change", topic: topic as Topic, data });
        continue;
      }
      const items = (data as { id: string }[]) ?? [];
      const set: { id: string }[] = [];
      const now = new Map<string, string>();
      for (const i of items) {
        const json = JSON.stringify(i);
        now.set(i.id, json);
        if (last.items.get(i.id) !== json) set.push(i);
      }
      const del = [...last.items.keys()].filter((id) => !now.has(id));
      const order = items.map((i) => i.id);
      const moved = order.join("\0") !== last.order.join("\0");
      if (!set.length && !del.length && !moved) continue;
      last.items = now;
      last.order = order;
      this.send({
        t: "change",
        topic: topic as Topic,
        ...(set.length ? { set } : {}),
        ...(del.length ? { del } : {}),
        ...(moved ? { order } : {}),
      });
    }
    if (this.watch && !this.ended) {
      const next = this.projection(this.watch.pageId, this.watch.watchId);
      if (JSON.stringify(next.state) !== JSON.stringify(this.watch.state)) {
        this.watch = next.state.kind === "gone" ? null : next;
        this.send({ t: "page-view", view: next });
      }
    }
    return !this.ended && (this.sent.size > 0 || this.watch !== null);
  }

  // ---------- requests ----------

  private async request(m: OwnerRequest) {
    // Still a phone? `device remove` closes the link when the hub sees the file change; this
    // check holds in between, and reads the trust (`device trust <name> off`) for this request.
    const rec = this.o.directory.lookup(this.phone!.key);
    if (!rec?.phone) return this.recheck();
    this.trusted = rec.trusted !== false;
    this.inflight++;
    let r: Res;
    try {
      // Send the initial projection in this turn. An older request finishing at an
      // await must never push a change before the phone knows the new watch ID.
      if (m.op === "page-watch" && !this.o.pages) {
        r = fail("unknown", "no page inbox", "Pages aren't available on this hub.");
      } else if (m.op === "page-watch") {
        this.say(m.op);
        const view = this.projection(m.pageId, randomUUID());
        this.watch = view.state.kind === "gone" ? null : view;
        this.watchRequest = m.id;
        r = { ok: true, result: view };
      } else r = await this.handle(m);
    } catch (e) {
      r = fail(
        "unavailable",
        // Never an exception's words where they could quote a page or a password.
        isLivePageOp(m.op)
          ? "page unavailable"
          : m.op === "networks"
            ? "networks unavailable"
            : (e as Error).message,
        "Something went wrong at the hub. Try again.",
      );
    } finally {
      this.inflight--;
    }
    if (!this.ended && (isPageOp(m.op) || isLivePageOp(m.op) || m.op === "networks"))
      this.recheck();
    if (this.ended) return;
    if (!r.ok)
      this.o.log(`owner: phone ${this.phone!.name}: ${m.op} refused (${r.code}: ${r.message})`);
    this.send(
      r.ok
        ? { t: "res", id: m.id, ok: true, result: r.result }
        : {
            t: "res",
            id: m.id,
            ok: false,
            error: { code: r.code, message: r.message, fix: r.fix },
          },
    );
    this.push();
    this.svc.arm();
  }

  private say(line: string) {
    this.o.log(`owner: phone ${this.phone!.name}: ${line}`);
  }

  private event(e: OwnerEvent) {
    this.send({ t: "event", event: e });
  }

  /** @internal An event from the hub (`OwnerService.broadcast`): only once signed in. */
  notify(e: OwnerEvent) {
    if (this.ended || !this.phone) return;
    this.event(e);
  }

  private async handle(m: Exclude<OwnerRequest, { op: "page-watch" }>): Promise<Res> {
    const o = this.o;
    const phone = this.phone!;
    const ok = (result: Record<string, unknown> = {}): Res => ({ ok: true, result });
    switch (m.op) {
      case "subscribe": {
        if (m.topics.includes("pages") && !o.pages)
          return fail("unknown", "no page inbox", "Pages aren't available on this hub.");
        const fresh = new Set(m.topics.filter((t) => !this.sent.has(t)));
        if (this.sent.size + fresh.size > MAX_OWNER_TOPICS)
          return fail(
            "conflict",
            `at most ${MAX_OWNER_TOPICS} topics at once`,
            "Too many screens are open at once. Close one and try again.",
          );
        for (const t of m.topics) {
          if (!(OWNER_TOPICS as readonly string[]).includes(t) && !t.startsWith("screen:"))
            return fail("invalid", `no topic ${t}`, "The app and the hub don't match.");
          this.snapshot(t);
        }
        this.svc.arm();
        return ok();
      }
      case "unsubscribe":
        for (const t of m.topics) this.sent.delete(t);
        return ok();
      case "page-unwatch":
      case "page-set-row": {
        if (!o.pages)
          return fail("unknown", "no page inbox", "Pages aren't available on this hub.");
        this.say(m.op);
        const { pageId, watchId } = m;
        if (!this.matchesWatch(pageId, watchId))
          return fail("conflict", "watch ended", "Reopen this page.");
        if (m.op === "page-unwatch") {
          this.watch = null;
          return ok({ pageId, watchId });
        }
        // Check the offer actually sent on this link, then resolve it again and commit
        // synchronously. A guessed newer revision must never take a stale tap's place.
        if (offersPageRow(this.watch, m)) {
          const { partId, revision, rowId, done } = m;
          try {
            o.pages.setRow({ pageId, partId, revision, rowId, done });
            return ok({ pageId, watchId, partId, revision: revision + 1, rowId, done });
          } catch (e) {
            if (
              !(e instanceof ResourceError || e instanceof InboxError) ||
              e.code === "unavailable"
            )
              return fail("unavailable", "page storage unavailable", "Try again later.");
          }
        }
        return fail("conflict", "row not offered", "Check the latest list and try again.");
      }
      case "page-open":
      case "page-read":
      case "page-keep": {
        if (!o.pages)
          return fail("unknown", "no page inbox", "Pages aren't available on this hub.");
        this.say(m.op);
        try {
          if (m.op === "page-open") {
            const opened = o.pages.open(m.pageId);
            const result: PageOpenResult = opened ? { gone: false, ...opened } : { gone: true };
            return ok(result);
          }
          const summary =
            m.op === "page-read" ? o.pages.markRead(m.pageId) : o.pages.setKept(m.pageId, m.kept);
          const result: PageUpdateResult = summary ? { gone: false, summary } : { gone: true };
          return ok(result);
        } catch {
          return fail(
            "unavailable",
            "page inbox unavailable",
            "The page inbox is unavailable. Try again later.",
          );
        }
      }
      case "answer": {
        const r = this.svc.asks.answer(
          m.ask,
          m.value,
          { name: phone.name, fingerprint: phone.fingerprint, trusted: this.trusted },
          m.rev,
        );
        if (!r.ok) return fail(r.code, r.message, r.fix);
        this.say(
          `answered ${m.ask} with ${m.value}${r.result.counted ? "" : ` (late: ${r.result.by} answered first)`}`,
        );
        return ok(r.result);
      }
      case "set-approval": {
        // A phone set to not trusted (`device trust <name> off`) can't confirm the agent's
        // request to loosen, so it can't loosen by itself either; tightening stays open to it.
        if (m.mode === "runs" && !this.trusted)
          return fail(
            "refused",
            `${phone.name} is not trusted for loosening`,
            `This phone is set to not trusted for loosening (openshrimp device trust ${phone.name} on).`,
          );
        try {
          const r = await o.connections.setByOwner(
            m.connection,
            m.tool,
            m.mode,
            `phone ${phone.name}`,
          );
          return ok(r);
        } catch (e) {
          if (e instanceof ConnectionsError)
            return fail("not-found", e.message, "That connection or tool is not there any more.");
          throw e;
        }
      }
      case "set-app": {
        const apps = o.apps;
        if (!apps?.list().some((a) => a.id === m.app))
          return fail("not-found", `no app ${m.app}`, "That app is not there any more.");
        const r = m.on ? await apps.resume(m.app) : await apps.pause(m.app);
        if (!r.ok) return fail("conflict", r.error, r.error);
        this.say(`${m.on ? "resumed" : "paused"} the app ${m.app}`);
        return ok({ on: m.on });
      }
      case "forget-shrimp": {
        const store = o.devices;
        if (!store) return fail("unavailable", "no device store", "This hub keeps no devices.");
        const rec = store.list().find((d) => d.name === m.shrimp);
        if (!rec || isPhone(rec))
          return fail("not-found", `no shrimp ${m.shrimp}`, "That shrimp is not paired any more.");
        store.remove(rec.name);
        this.say(`forgot the shrimp ${rec.name} (${rec.fingerprint})`);
        o.hub.recheckDevices();
        return ok();
      }
      case "networks": {
        const r = await askNetworks(
          { hub: o.hub, endpoint: o.tailnetEndpoint?.() ?? null },
          m.shrimp,
          m.action,
          this.trusted,
        );
        if (!r.ok) return fail(r.code, r.message, r.fix);
        // The kind and the shrimp only: a network's name says where someone lives.
        if (m.action.kind !== "list") this.say(`networks: ${m.action.kind} on ${m.shrimp}`);
        return ok({ ...r.state, remoteAvailable: (o.tailnetEndpoint?.() ?? null) !== null });
      }
      case "pair-open": {
        const store = o.devices;
        if (!store) return fail("unavailable", "no device store", "This hub keeps no devices.");
        if (o.pairing.isOpen)
          return fail(
            "conflict",
            "a pairing window is open already",
            "Pairing is open already (at the hub's computer or on another phone).",
          );
        const flow: OwnerPairFlow = new OwnerPairFlow({
          store,
          clock: o.clock,
          event: (e) => {
            const base = { kind: "pairing" as const, session: flow.id };
            if (e.kind === "asking") this.event({ ...base, step: "asking" });
            else if (e.kind === "checking") this.event({ ...base, step: "checking" });
            else if (e.kind === "wrong-code")
              this.event({ ...base, step: "wrong-code", triesLeft: e.left });
            else if (e.kind === "dropped") this.event({ ...base, step: "dropped" });
            else if (e.kind === "paired") {
              this.say(`paired the shrimp ${e.name} (${e.fingerprint})`);
              this.event({ ...base, step: "paired", shrimp: e.name });
            } else if (e.kind === "closed") {
              this.flows.delete(flow.id);
              this.event({ ...base, step: "closed", reason: e.reason });
            }
          },
        });
        this.flows.set(flow.id, flow);
        const r = o.pairing.open(flow);
        if (!r.ok) {
          this.flows.delete(flow.id);
          return fail("conflict", r.error, "Pairing is open already.");
        }
        this.say("opened pairing for a shrimp");
        return ok({ session: flow.id, until: r.until });
      }
      case "pair-submit": {
        const flow = this.flows.get(m.session);
        if (!flow) return ok({ ok: false, reason: "closed" });
        this.say(`gave the shrimp's ${m.proof.kind === "qr" ? "QR code" : "code"}`);
        return ok(await flow.submit(m.proof));
      }
      case "pair-close": {
        const flow = this.flows.get(m.session);
        if (flow && !flow.closed) o.pairing.close("ended");
        return ok();
      }
      case "hand-over": {
        if (!this.svc.state.onlineShrimps().includes(m.shrimp))
          return fail("not-found", `${m.shrimp} is not connected`, "That shrimp is not online.");
        this.say(`handed over to ${m.shrimp}`);
        return ok();
      }
      case "sign-in-start": {
        const conn = o.connections.get(m.connection);
        try {
          const started = await o.connections.signIns.start(m.connection, conn, o.redirectBase());
          const pending = o.connections.signIns.logins.find(started.id);
          pending?.waiters.push((p) => {
            const text = p.outcome?.text ?? "ended";
            if (p.outcome?.ok) void o.connections.tools(m.connection, true).catch(() => {});
            this.event({
              kind: "sign-in",
              attempt: p.id,
              connection: p.name,
              ok: p.outcome?.ok === true,
              text,
            });
          });
          this.say(`started signing in to ${m.connection}`);
          return ok({
            attempt: started.id,
            url: started.authorizationUrl,
            site: hostOf(started.authorizationUrl),
            scopes: started.scopes.map((s) => ({ scope: s.scope, words: s.words })),
            expiresAt: started.expiresAt,
            redirect: started.redirect,
          });
        } catch (e) {
          if (e instanceof LoginError)
            return fail("refused", e.message, `Signing in can't start: ${e.message}`);
          throw e;
        }
      }
      case "sign-in-finish": {
        const r = await o.connections.signIns.finishPasted(m.attempt, m.address);
        this.say(`finished signing in (${r.ok ? "signed in" : "failed"})`);
        return ok(r);
      }
      case "sign-in-cancel": {
        const p = o.connections.signIns.logins.take(m.attempt);
        if (p) o.connections.signIns.logins.end(p, false, "given up on the phone");
        return ok();
      }
      case "updates-check": {
        const u = o.updates;
        if (!u)
          return fail("unavailable", "no update check", "This hub does not check for updates.");
        this.say("asked to check for updates");
        return ok({ ...(await u.check(`phone ${phone.name}`)) });
      }
      case "updates-settings": {
        const u = o.updates;
        if (!u)
          return fail("unavailable", "no update check", "This hub does not check for updates.");
        const { op: _op, t: _t, id: _id, ...patch } = m;
        // ADR 0014: a phone set to not trusted may tighten, not loosen. Following pre-release
        // builds and installing without asking loosen; the stable channel, automatic off, and
        // the daily check's switch and time do not.
        if (!this.trusted && (patch.channel === "prerelease" || patch.automatic === true))
          return fail(
            "refused",
            `${phone.name} is not trusted for loosening`,
            `This phone is set to not trusted for loosening, so it cannot switch to pre-release or turn on automatic updates (openshrimp device trust ${phone.name} on).`,
          );
        try {
          const r = u.change(patch, `phone ${phone.name}`);
          return ok({ settings: u.state().settings, said: r.said });
        } catch (e) {
          if (e instanceof SettingsError) return fail("unavailable", e.message, e.message);
          throw e;
        }
      }
      case "updates-start": {
        const sys = o.system?.() ?? null;
        if (!sys)
          return fail("unavailable", "no system update", "This hub does not update itself.");
        // Installing is loosening (ADR 0014): a phone set to not trusted may not say Yes.
        if (!this.trusted)
          return fail(
            "refused",
            `${phone.name} is not trusted for loosening`,
            `This phone is set to not trusted for loosening, so it cannot start an update (openshrimp device trust ${phone.name} on).`,
          );
        const st = sys.state();
        const q = st.question;
        // A run under way answers for itself (refused, in words); else the Yes must be for what
        // the phone showed: the question, or the one held until tomorrow by Later (an install
        // stays possible at any time).
        // ... or exactly the hub's own version, when the last run left shrimps behind on it
        // (firmware only).
        const shown =
          q?.version === m.version ||
          st.later?.version === m.version ||
          st.rest?.version === m.version;
        if (!sys.busy() && !shown)
          return fail(
            "conflict",
            `not on offer: ${m.version}`,
            q
              ? `The update on offer is ${q.version}, not ${m.version}: look again.`
              : "No update is on offer now.",
          );
        const r = await sys.approve({
          version: m.version,
          by: "owner",
          who: `phone ${phone.name}`,
        });
        if (!r.ok) return fail(r.code, r.text, r.text);
        this.say(`said Yes to the update to ${m.version}`);
        return ok({ run: r.run ?? "", text: r.text });
      }
      case "updates-later": {
        const sys = o.system?.() ?? null;
        if (!sys)
          return fail("unavailable", "no system update", "This hub does not update itself.");
        const r = sys.later({ version: m.version, who: `phone ${phone.name}` });
        if (!r.ok) return fail(r.code, r.text, r.text);
        this.say(`said Later to the update to ${m.version}`);
        return ok({ until: r.until ?? 0, text: r.text });
      }
      case "updates-cancel": {
        const sys = o.system?.() ?? null;
        if (!sys)
          return fail("unavailable", "no system update", "This hub does not update itself.");
        const r = sys.cancel(`phone ${phone.name}`);
        if (!r.ok) return fail(r.code, r.text, r.text);
        this.say("cancelled the update");
        return ok({ text: r.text });
      }
      case "push-key":
      case "push-subscribe":
      case "push-reduce":
      case "push-unsubscribe":
      case "push-test": {
        const push = o.push?.() ?? null;
        if (!push?.available)
          return fail(
            "unavailable",
            "no push here",
            "This hub can't send notifications: it runs without a data folder or secret store.",
          );
        const who = { key: phone.key, name: phone.name };
        if (m.op === "push-key") return ok({ key: await push.publicKey() });
        if (m.op === "push-unsubscribe") {
          const r = push.unsubscribe(who, m.rev);
          return r.ok ? ok({ on: false }) : fail(r.code, r.message, r.fix);
        }
        if (m.op === "push-reduce") {
          const r = push.reduce(who, m);
          return r.ok
            ? ok({ preview: m.preview, rev: push.revision(who.key) })
            : fail(r.code, r.message, r.fix);
        }
        if (m.op === "push-test") {
          this.say("asked for a test notification");
          return ok(await push.test(who));
        }
        const r = await push.subscribe(who, m);
        if (!r.ok) return fail(r.code, r.message, r.fix);
        return ok({ on: true, preview: m.preview });
      }
      case "set-headlines": {
        const r = await setHeadlines(o.configDir, o.brains, m, {
          name: phone.name,
          trusted: this.trusted,
        });
        if (!r.ok) return fail(r.code, r.message, r.fix);
        // Never the style's words in the log: the source and its size only.
        this.say(
          `set the headlines to ${r.source}${r.style ? `, a style of ${r.style.length} characters` : ", no style"}${r.applies === "restart" ? " (at the next start)" : ""}`,
        );
        return ok({ source: r.source, style: r.style, applies: r.applies });
      }
      case "set-playback": {
        if (!o.playback)
          return fail("unknown", "no spoken replies", "This hub can't speak replies.");
        const { enabled, language, voice } = m;
        // Speaking replies aloud is loosening (ADR 0014): a phone set to not trusted may turn it
        // off, not on. With it on already, the voice is neither.
        if (enabled && !this.trusted && !o.playback.state().enabled)
          return fail(
            "refused",
            `${phone.name} is not trusted for loosening`,
            `This phone is set to not trusted for loosening, so it can turn spoken replies off, not on (openshrimp device trust ${phone.name} on).`,
          );
        try {
          const r = o.playback.set({ enabled, language, voice });
          this.say(`set spoken replies ${enabled ? "on" : "off"} (${language}, ${voice})`);
          return ok({ ...r });
        } catch (e) {
          // The reason may name a file on the hub: it goes to the log, not to the phone.
          this.say(`spoken replies: ${(e as Error).message}`);
          return fail(
            "unavailable",
            "spoken replies not changed",
            "Your hub couldn't change spoken replies. If the voice is not installed, run openshrimp voice playback-setup on its computer; else see the hub's log.",
          );
        }
      }
      case "set-role": {
        const r = await setRole(o.configDir, o.brains, m.role, m.provider, m.model, {
          name: phone.name,
          trusted: this.trusted,
        });
        if (!r.ok) return fail(r.code, r.message, r.fix);
        this.say(`set the ${m.role} to ${m.provider} ${m.model}`);
        return ok({ provider: r.provider, model: r.model });
      }
    }
  }
}

/** The run's shrimps with how far the one being updated is (the phone's "Updating", #270). */
export function withProgress(
  st: UpdatesState,
  progress: ((shrimp: string) => number | null) | undefined,
): UpdatesState {
  const run = st.system?.run;
  if (!progress || !run || run.ended !== null) return st;
  const shrimps = run.shrimps.map((x) => {
    if (x.step !== "updating") return x;
    const p = progress(x.name);
    return p === null ? x : { ...x, percent: p };
  });
  return { ...st, system: { ...st.system!, run: { ...run, shrimps } } };
}

/** The `updates` topic of a hub that does not check (started without a data dir, or tests). */
function noUpdates(version: string): UpdatesState {
  return {
    current: { version, kind: "unknown" },
    installs: false,
    settings: { check: false, at: "", atDefault: true, channel: "stable", automatic: false },
    channels: [],
    next: null,
    checking: false,
    last: null,
    available: null,
    summary: "This hub does not check for updates.",
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function peekId(text: string): number | null {
  try {
    const id = (JSON.parse(text) as { id?: unknown } | null)?.id;
    return typeof id === "number" && Number.isInteger(id) && id >= 0 ? id : null;
  } catch {
    return null;
  }
}

function peekOp(text: string): string | null {
  try {
    const op = (JSON.parse(text) as { op?: unknown } | null)?.op;
    return typeof op === "string" ? op : null;
  } catch {
    return null;
  }
}
