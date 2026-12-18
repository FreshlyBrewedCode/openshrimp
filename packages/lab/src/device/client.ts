import { MODE, SecureLink, type LinkModule } from "@openshrimp/link";
import {
  encode,
  fromBase64url,
  parseHubIntro,
  parseHubMessage,
  parsePairHubMessage,
  type PairDeviceMessage,
  PLAIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  toBase64url,
  type FirmwareTrust,
  type Hello,
  type HubMessage,
  type UpdateCancel,
  type UpdateOffer,
  type UpdateState,
} from "@openshrimp/protocol";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import {
  act,
  attempting,
  clockOf,
  closed,
  expire,
  initial,
  receive,
  resendable,
  type Action,
  type DeviceState,
  type PairingView,
} from "./state.ts";
import type { Pin, PinStore } from "./secure.ts";
import {
  answerOlder,
  lapseOlder,
  helloVersion,
  olderOf,
  outgoing,
  type Outgoing,
  refusedOlder,
  SIM_BOARD,
  type OlderInput,
  type OlderView,
} from "./lifeline.ts";
import {
  accepts,
  answerKey,
  keyFingerprint,
  offerKey,
  QUESTION_YES_BY_TAP,
  type TrustBound,
  type TrustVia,
} from "./trust.ts";
import { WRONG_MS } from "../sim/splash.ts";
import { beginRows, endRows, receiveRows, setRow, turnPage, type RowPress } from "./rows.ts";
import * as ask from "./update.ts";

/** A page of "Older hub" appearing now: its guard and its 20 s both count from here. */
const appearsNow = () => {
  const t = performance.now();
  return { shown: t, since: t };
};

/**
 * The simulator as a device: a small client of `@openshrimp/protocol`. It sends `hello`, keeps
 * what the hub sends in a `DeviceState` (the rules are in `state.ts`), sends the person's
 * actions as numbered events, and reconnects with backoff when the link drops. The WebSocket is
 * injected (`open`), so tests can use a fake, and so can another transport later.
 *
 * It is also the reference for the Rust firmware: the same few steps, the same few rules.
 *
 * **The link.** With `secure` it speaks protocol version 3 (ADR 0010): `/device?v=3`, a Noise
 * `NK` handshake to the hub's link key through `@openshrimp/link` (the board's Rust, as
 * WebAssembly), then a `hello` signed over the handshake hash with the simulator's own key, and
 * every message encrypted. Without it, or when the hub has no link key to give (an older hub),
 * it speaks the clear-text version 2 with an unsigned `hello`, as before.
 */

/** The part of a WebSocket the client uses (browsers and Bun both have it). */
export interface Socket {
  send(data: string | Uint8Array): void;
  binaryType?: string;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface ClientOptions {
  url: string;
  /** Stable for this page load; the hub ignores event numbers it has seen from this id. */
  device?: string;
  open?: (url: string) => Socket;
  /** The device clock (ms since the epoch). */
  clock?: () => number;
  /** Waits before each reconnect attempt, in order; the last one repeats. */
  backoff?: readonly number[];
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  /** Speak protocol version 3 (encrypted). */
  secure?: SecureOptions;
  /**
   * The message version the simulator speaks on the encrypted link (default: this build's
   * `PROTOCOL_VERSION`). Another one pretends to be an older or newer shrimp (`?protocol=` on the
   * simulator page): a hub that does not serve it fully keeps it on the lifeline (lifeline.ts).
   */
  protocol?: number;
}

export interface SecureOptions {
  /** The link module (WebAssembly): `loadLink` in the browser, `linkSync` in Bun. */
  link: () => LinkModule | Promise<LinkModule>;
  /** This simulator's Ed25519 seed (32 bytes): its identity, kept by the page. */
  seed: Uint8Array;
  /** The hub this simulator paired with, per hub URL (secure.ts `pinStore`). */
  pins: PinStore;
  /**
   * The development path (`serve --dev` only): the hub's key without pairing (`fetchDevKey`);
   * null when the hub gives none, and then the simulator pairs. Absent: always pair.
   */
  devKey?: (url: string) => Promise<Uint8Array | null>;
  /**
   * How long "Wrong code" shows before it asks with a new one (default 2 s: design round 7,
   * ADR 0010 as amended by #147; one guess per code and three tries are the limits).
   */
  failurePauseMs?: number;
  /** How often it asks while no pairing window is open (default 2 s). */
  lookingMs?: number;
  /** How long "Paired" shows before it connects (default 1.5 s). */
  pairedMs?: number;
}

/** How a version 3 connection is meant. */
type Plan =
  | { mode: "connect"; link: LinkModule; key: Uint8Array; pin: Pin | null }
  | { mode: "pair"; link: LinkModule };

/** What a socket's close means, decided before it closes. */
interface Ending {
  /** Try again after this long (instead of the backoff). */
  retryMs?: number;
  /** Do not try again (three failed codes: a press restarts). */
  stop?: boolean;
  /** What the pairing screen shows meanwhile. */
  pairing?: PairingView;
  /** Not a lost hub: keep the link "connecting" rather than "unreachable". */
  quiet?: boolean;
  /** The hub refused this key (`not-paired`) and the simulator forgot it: not a final refusal. */
  unrefuse?: boolean;
}

/** Failed codes in a row before the simulator stops and waits for a press (ADR 0010). */
export const MAX_PAIR_FAILURES = 3;

/** 0.5 s, 1 s, 2 s, then every 4 s: quick to find a hub that just started, calm otherwise. */
export const BACKOFF_MS = [500, 1000, 2000, 4000] as const;

export class DeviceClient {
  private state: DeviceState;
  private socket: Socket | null = null;
  private timer: unknown = null;
  private rowTimer: unknown = null;
  private failures = 0;
  private running = false;
  private readonly listeners = new Set<() => void>();
  private readonly opts: Required<Omit<ClientOptions, "secure">> & Pick<ClientOptions, "secure">;
  /** How a text message goes out on the current socket (sealed on version 3). */
  private transmit: ((text: string) => void) | null = null;
  /** What the current socket's close means (set by the version 3 paths before they close). */
  private ending: Ending | null = null;
  /** Wrong codes in a row (the shrimp's side of the attempt limits). */
  private pairFailures = 0;
  /** Pair-mode tries without a window since the last session. */
  private lookingTries = 0;
  /** Answers about the hub's firmware key, until the encrypted link to the pinned hub is up. */
  private trustOutbox: FirmwareTrust[] = [];
  /** The socket the hub keeps on the lifeline (updates and the firmware key only travel). */
  private lifelineSocket: unknown = null;
  /** The screen the person said Yes on, until the hub offers or turns it down in words. */
  private askedBack: OlderView | null = null;
  /** The hub said No to this load (the simulator's boot): not asked again until a reload or a
   * pairing (`shrimp_core::update::trust`). */
  private trustDeclined: string | null = null;

  constructor(opts: ClientOptions) {
    this.opts = {
      device: `lab-sim-${Math.random().toString(16).slice(2, 8)}`,
      open: (url) => new WebSocket(url) as unknown as Socket,
      clock: Date.now,
      backoff: BACKOFF_MS,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      protocol: PROTOCOL_VERSION,
      ...opts,
    };
    this.state = initial(Math.floor(Math.random() * 2 ** 31));
  }

  get url(): string {
    return this.opts.url;
  }

  // ---------- for views (useSyncExternalStore) ----------

  getState = (): DeviceState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /** The device's own clock (what the pairing screens' pauses count on). */
  deviceNow = (): number => this.opts.clock();

  /** The clock time values count from: the device's, corrected by the hub's (from `welcome`). */
  now = (): number => clockOf(this.state, this.opts.clock());

  // ---------- what the person does ----------

  press(button: "top" | "middle" | "bottom", press: "short" | "long") {
    if (this.state.pairing?.step === "stopped") return this.retryPairing();
    this.send({ kind: "button", button, press });
  }
  /** A local page turn, including a vertical flick. At the ends the hub steps on. */
  stepRows(forward: boolean): boolean {
    const s = this.state;
    const rows =
      s.rows && s.link === "connected" && s.talk.state === "idle" && turnPage(s.rows, forward);
    if (!rows) return false;
    this.set({ ...s, rows });
    return true;
  }

  sendRow(press: RowPress) {
    const socket = this.socket;
    const transmit = this.transmit;
    if (!socket || !transmit || this.lifelineSocket === socket) return;
    const edit = setRow(this.state, press);
    if (!edit) return;
    // Consume first. Even a failed write cannot be repeated.
    this.set(edit.state);
    if (socket !== this.socket) return;
    try {
      transmit(encode(edit.event));
    } catch {
      return this.resync(socket);
    }
    this.rowTimer = this.opts.setTimer(() => {
      if (this.socket === socket && this.state.rows?.pending?.n === edit.event.n)
        this.resync(socket);
    }, 10_000);
  }

  choose(widget: string, element: string, value: string) {
    this.send({ kind: "choose", widget, element, value });
  }
  toggle(widget: string, element: string, value: boolean) {
    this.send({ kind: "toggle", widget, element, value });
  }
  dismiss(widget: string) {
    this.send({ kind: "dismiss", widget });
  }
  /** Open the shelf (#252): the ladder's second step, the hold on an even split, the edge swipe. */
  openShelf() {
    this.send({ kind: "shelf" });
  }
  /**
   * The control centre's tile "Clear" (#255): the hub puts everything away. Only while the hub's
   * scene carries `clearable` (an older hub would refuse the event).
   */
  clear() {
    if (this.state.scene?.clearable) this.send({ kind: "clear" });
  }
  /** A tap on a pane (touch, #145): the middle button on that pane. */
  tap(widget: string) {
    this.send({ kind: "tap", widget });
  }
  /** A sentence for the shrimp (the talk flow); the answer comes back as the `talk` state. */
  say(text: string) {
    this.send({ kind: "say", text });
  }
  /** The overlay opened listening (the double press; #118). */
  listenStart() {
    this.send({ kind: "listen-start" });
  }
  /** The middle button sent what was said: the typed sentence stands in for speech. */
  listenEnd(text?: string) {
    this.send({ kind: "listen-end", ...(text ? { text } : {}) });
  }
  /**
   * Answer the overlay: Yes / No to the approval on show, or dismiss it; `rev` names the hub's
   * talk state the overlay showed (#100; none from an older hub).
   */
  answerTalk(
    answer: "yes" | "no" | "dismiss" | "shown" | "hold" | "unshown",
    approval?: string,
    rev?: number,
    why?: "safe" | "update",
  ) {
    this.send({
      kind: "talk",
      answer,
      ...(approval ? { approval } : {}),
      ...(why ? { why } : {}),
      ...(rev !== undefined ? { rev } : {}),
    });
  }

  // ---------- the link ----------

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop() {
    this.running = false;
    if (this.state.rows) this.set({ ...this.state, link: "connecting", rows: null });
    if (this.timer !== null) this.opts.clearTimer(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    this.transmit = null;
    if (socket) {
      socket.onclose = socket.onmessage = socket.onerror = socket.onopen = null;
      socket.close();
    }
  }

  private set(next: DeviceState) {
    if (next === this.state) return;
    if (this.rowTimer !== null && !next.rows?.pending) {
      this.opts.clearTimer(this.rowTimer);
      this.rowTimer = null;
    }
    this.state = next;
    for (const fn of [...this.listeners]) fn();
  }

  private send(a: Action) {
    const { state, event } = act(expire(this.state, this.opts.clock()), a, this.opts.clock());
    this.set(state);
    // While the link is down the event waits as pending (and is re-sent if still fresh).
    if (this.state.link === "connected") this.transmit?.(encode(event));
  }

  private connect() {
    this.timer = null;
    this.set(attempting(this.state));
    const secure = this.opts.secure;
    if (!secure) return this.open(null);
    // Version 3: to the pinned hub (NK); else, under the hub's --dev, to the key it gives
    // (NK, unpaired); else pair (NX) and show the code.
    void (async (): Promise<Plan> => {
      const link = await secure.link();
      const pin = secure.pins.get(this.opts.url);
      if (pin) return { mode: "connect", link, key: fromBase64url(pin.key, 32)!, pin };
      const dev = secure.devKey ? await secure.devKey(this.opts.url) : null;
      if (dev) return { mode: "connect", link, key: dev, pin: null };
      return { mode: "pair", link };
    })()
      .catch(() => null)
      .then((plan) => {
        if (!this.running || this.timer !== null || this.socket) return;
        if (!plan) return this.lost();
        this.open(plan);
      });
  }

  private open(plan: Plan | null) {
    let socket: Socket;
    try {
      socket = this.opts.open(plan ? withV3(this.opts.url) : this.opts.url);
    } catch {
      this.lost();
      return;
    }
    this.socket = socket;
    this.askedBack = null;
    this.ending = null;
    if (plan?.mode === "connect") this.handshake(socket, plan);
    else if (plan?.mode === "pair") this.pair(socket, plan);
    else {
      this.transmit = (text) => socket.send(text);
      socket.onopen = () => socket.send(encode(this.hello()));
      socket.onmessage = (e) => {
        if (typeof e.data !== "string") return;
        const r = parseHubMessage(e.data);
        if (r.ok) this.handle(r.message, socket);
      };
    }
    socket.onclose = () => {
      if (this.socket === socket) this.lost();
    };
    // Disarm a negotiated drawing before another pointer event can run.
    socket.onerror = () => {
      if (this.state.rows) this.resync(socket);
    };
  }

  /** Version 3, connect mode (NK): frame 1, the hub's frame 2, a signed hello, sealed messages. */
  private handshake(socket: Socket, plan: Extract<Plan, { mode: "connect" }>) {
    const { link: mod, key, pin } = plan;
    const seed = this.opts.secure!.seed;
    socket.binaryType = "arraybuffer";
    const hs = mod.DeviceHandshake.connect(key);
    let link: SecureLink | null = null;
    let opened = false;
    // The message version said in this link's `hello` (it follows the hub's `hub` message).
    let spoken = this.opts.protocol;
    let rows = false;
    this.transmit = (text) => {
      if (link) socket.send(link.sealText(text));
    };
    socket.onopen = () => {
      opened = true;
      socket.send(hs.frame1);
      // The pinned hub answers frame 1 at once. A close without frame 2 after the socket opened
      // means it could not prove it holds the key: "Can't verify the hub" (ADR 0010). It keeps
      // retrying with the backoff and never unpins by itself.
      if (pin) this.ending = { pairing: { step: "cant-verify", hub: pin.hub } };
    };
    socket.onmessage = (e) => {
      if (this.socket !== socket) return;
      // A text frame: a hub that does not speak version 3 here (a version 2 challenge).
      if (typeof e.data === "string" || !(e.data instanceof ArrayBuffer))
        return this.resync(socket);
      const frame = new Uint8Array(e.data);
      if (!link) {
        try {
          const done = hs.finish(frame);
          const intro = parseHubIntro(new TextDecoder().decode(done.payload));
          const hubId = intro.ok ? fromBase64url(intro.message.hubId, 16) : null;
          if (!hubId) throw new Error("no hub message in frame 2");
          if (pin && intro.ok && intro.message.hubId !== pin.hubId)
            throw new Error("another hub id than the one pinned");
          link = new SecureLink(done.takeLink());
          this.ending = null;
          const sig = mod.sign(seed, MODE.connect, hubId, done.hash);
          if (intro.ok) spoken = helloVersion(intro.message.v, this.opts.protocol);
          rows =
            !!pin && intro.ok && intro.message.rowEdits === true && spoken === PROTOCOL_VERSION;
          const hello: Hello = {
            ...(rows ? { rowEdits: true } : {}),
            ...this.hello(),
            v: spoken,
            key: toBase64url(mod.devicePublicKey(seed)),
            sig: toBase64url(sig),
          };
          done.free();
          socket.send(link.sealText(encode(hello)));
        } catch {
          // The hub's key did not match, or frame 2 was not ours: drop the link and retry.
          if (pin) this.ending = { pairing: { step: "cant-verify", hub: pin.hub } };
          socket.close();
        }
        return;
      }
      let m: ReturnType<SecureLink["open"]>;
      try {
        m = link.open(frame);
      } catch {
        return this.resync(socket);
      }
      if (m.kind !== "text") return;
      // The hub removed this simulator (`device remove`): forget the hub and pair again.
      const r = parseHubMessage(m.text);
      if (rows && !r.ok) return this.resync(socket);
      if (rows && r.ok && r.message.t === "welcome") {
        // Only the first welcome belongs to the hello that earned this echo.
        if (this.state.link === "connected") return this.resync(socket);
        if (r.message.v !== PROTOCOL_VERSION) rows = false;
      }
      if (r.ok && r.message.t === "error" && r.message.code === "not-paired" && pin) {
        this.opts.secure!.pins.forget(this.opts.url);
        this.dropTrust();
        this.ending = { retryMs: 0, pairing: { step: "looking" }, unrefuse: true };
        return this.resync(socket);
      }
      // The hub keeps this simulator on the lifeline (ADR 0015, section 5): it said why in a
      // `version` error (kept as the state's error); the screen says it to the person.
      if (r.ok && r.message.t === "lifeline") {
        if (this.socket !== socket) return;
        const view = olderOf(r.message, spoken, {
          board: SIM_BOARD,
          image: null,
          release: null,
          floor: 0,
        });
        // The same screen again (its trust of the hub's key changed nothing): it stays as it is.
        const same = JSON.stringify(this.state.older?.view) === JSON.stringify(view);
        if (!same) this.set({ ...this.state, older: { view, page: "older", ...appearsNow() } });
        if (pin && this.lifelineSocket !== socket) {
          this.lifelineSocket = socket;
          this.flushTrust();
        }
        return;
      }
      // The hub turned the Yes to going back down: the screen says why, in its words.
      if (r.ok && r.message.t === "error" && r.message.code === "update") {
        if (this.socket === socket && this.askedBack) {
          const view = refusedOlder(this.askedBack, r.message.message);
          this.askedBack = null;
          this.set({ ...this.state, older: { view, page: "older", ...appearsNow() } });
        }
        return;
      }
      // An update (ADR 0015): the hub's own offer asks "Update?" (update.ts), on the encrypted
      // link to the pinned hub only; any other is ignored, as before.
      if (r.ok && (r.message.t === "update" || r.message.t === "update-cancel")) {
        if (this.socket === socket && pin) this.onUpdate(r.message);
        return;
      }
      // The hub's firmware key (ADR 0015): heard only on the NK link to the pinned hub.
      if (r.ok && r.message.t === "firmware-key") {
        if (this.socket === socket) this.offerFirmwareKey(pin ? "pinned" : "other", r.message.key);
        return;
      }
      if (r.ok) this.handle(r.message, socket, true, rows);
      // Answers about the firmware key go out on this link, to the pinned hub only.
      if (pin && r.ok && r.message.t === "welcome") this.flushTrust();
      // A question hidden by the dropped link: its hub offers it again now, or has forgotten it.
      if (pin && r.ok && r.message.t === "welcome")
        this.setAsk(ask.linkBack(this.state.updateAsk, performance.now()));
    };
    void opened;
  }

  /**
   * Version 3, pair mode (NX), the way a board pairs (ADR 0010, section 3): frame 1; frame 2
   * carries the hub's key; draw a fresh code and show it; the hub's `pake-start` (from the code
   * typed on the hub) gets the device's SPAKE2 reply and mac; the hub's `pake-confirm` is
   * checked before the device says who it is (`pair`, signed over `h`); `paired` pins the hub
   * and the device reconnects with NK. No window open: the hub closes without a word, and the
   * simulator asks again in a moment.
   */
  private pair(socket: Socket, plan: Extract<Plan, { mode: "pair" }>) {
    const { link: mod } = plan;
    const secure = this.opts.secure!;
    const seed = secure.seed;
    socket.binaryType = "arraybuffer";
    const hs = mod.DeviceHandshake.pair();
    // Quick at first (the person just ran `device pair`), calmer after a minute of no window.
    this.lookingTries++;
    const looking: Ending = {
      retryMs: (secure.lookingMs ?? 2000) * (this.lookingTries > 30 ? 3 : 1),
      pairing: { step: "looking" },
      quiet: true,
    };
    this.ending = looking;
    if (!this.state.pairing) this.set({ ...this.state, pairing: { step: "looking" } });
    let session: {
      link: SecureLink;
      hash: Uint8Array;
      hubId: Uint8Array;
      hubKey: Uint8Array;
      hub: string;
      code: string;
      /** This session's QR secret (the pairing address carries it; ADR 0010, #147). */
      secret: Uint8Array;
      pake: ReturnType<LinkModule["DevicePake"]["reply"]> | null;
    } | null = null;
    const show = (pairing: PairingView) => this.set({ ...this.state, pairing });
    const send = (m: PairDeviceMessage) =>
      session && socket.send(session.link.sealText(JSON.stringify(m)));
    socket.onopen = () => socket.send(hs.frame1);
    socket.onmessage = (e) => {
      if (typeof e.data === "string" || !(e.data instanceof ArrayBuffer)) return socket.close();
      const frame = new Uint8Array(e.data);
      try {
        if (!session) {
          const done = hs.finish(frame);
          const intro = parseHubIntro(new TextDecoder().decode(done.payload));
          const hubId = intro.ok ? fromBase64url(intro.message.hubId, 16) : null;
          if (!intro.ok || !hubId) throw new Error("no hub message in frame 2");
          const code = mod.drawCode();
          const secret = mod.drawQrSecret();
          session = {
            link: new SecureLink(done.takeLink()),
            hash: done.hash,
            hubId,
            hubKey: done.hubKey,
            hub: intro.message.name,
            code,
            secret,
            pake: null,
          };
          done.free();
          // The code lives as long as this link: a link that ends without pairing ends it.
          this.lookingTries = 0;
          this.ending = { ...looking, retryMs: 500 };
          return show({
            step: "code",
            code,
            hub: session.hub,
            address: mod.pairingAddress(mod.devicePublicKey(seed), secret),
            failures: this.pairFailures,
          });
        }
        const opened = session.link.open(frame);
        if (opened.kind !== "text") return;
        const r = parsePairHubMessage(opened.text);
        if (!r.ok) throw new Error(r.error);
        const m = r.message;
        if (m.t === "pake-start" && !session.pake) {
          // The typed code, or (the phone app's flow) the scanned QR code's secret.
          const pake = mod.DevicePake.reply(
            m.via === "qr" ? "qr" : "code",
            m.via === "qr" ? session.secret : new TextEncoder().encode(session.code),
            session.hash,
            fromBase64url(m.m)!,
          );
          session.pake = pake;
          send({ t: "pake-reply", m: toBase64url(pake.message), mac: toBase64url(pake.mac) });
          return show({ step: "checking", hub: session.hub });
        }
        if (m.t === "pake-confirm" && session.pake) {
          // Throws on a fake hub's mac: the identity is never sent.
          session.pake.confirm(fromBase64url(m.mac)!);
          session.pake = null;
          const key = mod.devicePublicKey(seed);
          const sig = mod.sign(seed, MODE.pair, session.hubId, session.hash);
          const h = this.hello();
          return send({
            t: "pair",
            v: PROTOCOL_VERSION,
            device: h.device,
            profile: h.profile,
            firmware: h.firmware,
            key: toBase64url(key),
            sig: toBase64url(sig),
          });
        }
        if (m.t === "pake-fail") return this.pairFailed(socket);
        if (m.t === "paired") {
          secure.pins.set(this.opts.url, {
            hubId: toBase64url(session.hubId),
            key: toBase64url(session.hubKey),
            hub: session.hub,
            name: m.name,
          });
          this.pairFailures = 0;
          // The hub's firmware key, inside the pairing channel after both confirmations: the
          // question waits for the person; the answer goes out over the first NK link.
          if (m.fwkey) this.offerFirmwareKey("pairing", m.fwkey);
          const pairing: PairingView = { step: "paired", hub: session.hub, name: m.name };
          this.ending = { retryMs: secure.pairedMs ?? 1500, pairing, quiet: true };
          show(pairing);
          return socket.close();
        }
        throw new Error(`${m.t} out of order`);
      } catch {
        // A frame that does not verify, a fake hub's mac, a message out of order: a failure
        // on this side (the hub sees the link drop).
        if (session?.pake || session) return this.pairFailed(socket);
        socket.close();
      }
    };
  }

  /** A wrong code (or a hub whose mac did not match): pause, then a new code; three: stop. */
  private pairFailed(socket: Socket) {
    const secure = this.opts.secure!;
    this.pairFailures++;
    if (this.pairFailures >= MAX_PAIR_FAILURES)
      this.ending = { stop: true, pairing: { step: "stopped" }, quiet: true };
    else {
      const pause = secure.failurePauseMs ?? WRONG_MS;
      this.ending = {
        retryMs: pause,
        pairing: { step: "failed", failures: this.pairFailures, until: this.opts.clock() + pause },
        quiet: true,
      };
    }
    this.set({ ...this.state, pairing: this.ending.pairing! });
    socket.close();
  }

  /** The hub this simulator paired with (version 3), if any. */
  get pinned(): Pin | null {
    return this.opts.secure?.pins.get(this.opts.url) ?? null;
  }

  /** The pinned hub, as the firmware-key question sees it. */
  private bound(): TrustBound | null {
    const p = this.pinned;
    return p ? { hubId: p.hubId, hub: p.hub, kept: p.fwkey ?? null } : null;
  }

  /** The hub offers its firmware key (`paired`'s `fwkey`, or `firmware-key` on the NK link). */
  private offerFirmwareKey(via: TrustVia, key: string) {
    const r = offerKey(
      { question: this.state.trust, declined: this.trustDeclined },
      via,
      this.bound(),
      key,
      performance.now(),
    );
    this.trustDeclined = r.declined;
    if (r.question !== this.state.trust) {
      this.set({ ...this.state, trust: r.question });
      // The fingerprint the question shows (the browser's SHA-256 is asynchronous).
      const q = r.question;
      if (q)
        void keyFingerprint(q.key).then((fingerprint) => {
          if (this.state.trust === q) this.set({ ...this.state, trust: { ...q, fingerprint } });
        });
    }
    if (r.reply) this.queueTrust(r.reply);
  }

  /**
   * The person answered "Trust firmware from <hub>?" on the simulator's buttons (or a tap): Yes
   * keeps the key with the pin. Only the page's input calls this; nothing the hub sends does.
   * `began`: when the press or the touch began (`performance.now()`'s clock); one that began
   * before the question appeared (plus the guard) does nothing. `by`: a hold or a tap; a tap
   * never says Yes (`QUESTION_YES_BY_TAP`). False when it did nothing.
   */
  /** The trust question is on screen again from `at` (it gave way to an approval and came
   * back): its guard counts from there, as on the device (`Control::ask_trust`). */
  trustSeen(at: number) {
    const q = this.state.trust;
    if (q && q.shown !== at) this.set({ ...this.state, trust: { ...q, shown: at } });
  }

  /** "Your hub is older" or "Downgrade?" is on screen again from `at` (it gave way and came
   * back): its guard counts from there, as on the device. */
  olderSeen(at: number) {
    const o = this.state.older;
    if (o && o.shown !== at) this.set({ ...this.state, older: { ...o, shown: at } });
  }

  answerTrust(yes: boolean, began: number, by: "hold" | "tap"): boolean {
    const q = this.state.trust;
    if (!q || !accepts(q, began)) return false;
    if (by === "tap" && yes && !QUESTION_YES_BY_TAP) return false;
    const r = answerKey({ question: q, declined: this.trustDeclined }, yes, this.bound());
    this.trustDeclined = r.declined;
    this.set({ ...this.state, trust: null });
    const pin = this.pinned;
    if (r.keep && pin) this.opts.secure!.pins.set(this.opts.url, { ...pin, fwkey: r.keep });
    if (r.reply) this.queueTrust(r.reply);
    return true;
  }

  /**
   * An input on "Your hub is older …" or "Downgrade to <version>?" (lifeline.ts
   * `answerOlder`): `began` on `performance.now()`'s clock. Only the right button's whole hold
   * on the question, begun a guard after it appeared, sends `update-request`. False when it did
   * nothing.
   */
  /** "Downgrade to <version>?" unanswered for 20 s: the "Older hub" card again
   * (`Control::lapse`, lifeline.ts `lapseOlder`). */
  olderLapse(now: number) {
    const next = lapseOlder(this.state.older, now);
    if (next) this.set({ ...this.state, older: next });
  }

  answerOlder(yes: boolean, began: number, by: OlderInput["by"]): boolean {
    const r = answerOlder(this.state.older, { yes, began, by }, performance.now());
    // A press that does nothing on the question still starts its 20 s again.
    if (!r.took) {
      if (r.next !== this.state.older) this.set({ ...this.state, older: r.next });
      return false;
    }
    const view = this.state.older?.view ?? null;
    this.set({ ...this.state, older: r.next });
    if (r.request) {
      this.askedBack = view;
      if (this.mayOutgo("update-request") === "send") this.transmit?.(encode(r.request));
    }
    return true;
  }

  // ---------- "Update?" (design round 10; update.ts) ----------

  private onUpdate(m: UpdateOffer | UpdateCancel) {
    const s = this.state.updateAsk;
    if (m.t === "update-cancel") return this.setAsk(ask.cancel(s, m.id).next);
    const r = ask.offered(s, m, performance.now());
    this.setAsk(r.next);
    // Said at once: Later holds. The same offer the person said Update to is held approved: the
    // tick answers it `slot` (no firmware here). Any other the simulator does not answer.
    if (r.out.kind === "answer") this.sendUpdateState(r.out.reply);
  }

  private setAsk(next: ask.UpdateAsk) {
    if (next !== this.state.updateAsk) this.set({ ...this.state, updateAsk: next });
  }

  private sendUpdateState(m: UpdateState) {
    if (this.mayOutgo("update-state") === "send") this.transmit?.(encode(m));
  }

  /** The question opens now (the page's tick decided it is its turn). */
  updateOpen(now: number) {
    // The simulator's screen is always lit: seen as it opens (the guard counts from here).
    this.setAsk(ask.seen(ask.open(this.state.updateAsk).next, now));
  }

  /** Something else took the screen: it closes unanswered. */
  updateClose(now: number) {
    this.setAsk(ask.close(this.state.updateAsk, now));
  }

  /** A hold or a tap that began at `began` answers it; false when it did nothing. */
  answerUpdate(choice: ask.Choice, began: number, by: "hold" | "tap"): boolean {
    const r = ask.answer(this.state.updateAsk, choice, began, by, performance.now());
    if (!r) return false;
    this.setAsk(r.next);
    // Later goes out at once (`refused` `approval`), as on the board.
    if (r.reply) this.sendUpdateState(r.reply);
    return true;
  }

  /** Every tick: after its check Later's card goes; a due Update says `slot` (no firmware). */
  updateTick(now: number) {
    const r = ask.simulatorTick(this.state.updateAsk, now);
    this.setAsk(r.next);
    if (r.reply) this.sendUpdateState(r.reply);
  }

  /** What the core's rule (`outgoing::gate`) says of `m` on this simulator's link now. */
  private mayOutgo(m: Outgoing) {
    const lifeline = this.lifelineSocket !== null && this.lifelineSocket === this.socket;
    const link = lifeline
      ? "lifeline"
      : this.state.link === "connected"
        ? "live"
        : this.socket
          ? "hello"
          : "down";
    const encrypted = lifeline || (this.state.link === "connected" && this.state.encrypted);
    return outgoing(link, { encrypted, pinned: this.pinned !== null }, m);
  }

  private queueTrust(m: FirmwareTrust) {
    this.trustOutbox = [...this.trustOutbox.filter((r) => r.key !== m.key), m].slice(-4);
    // On the pinned hub's encrypted link: welcomed, or kept on the lifeline (where the key's
    // answers travel too, so a Yes there brings the hub's own firmware into its list).
    this.flushTrust();
  }

  private flushTrust() {
    if (!this.transmit || this.mayOutgo("trust-answer") !== "send") return;
    for (const m of this.trustOutbox.splice(0)) this.transmit(encode(m));
  }

  /** The binding went: the question closes, the answers for that hub go. */
  private dropTrust() {
    this.trustOutbox = [];
    this.trustDeclined = null;
    if (this.state.trust) this.set({ ...this.state, trust: null });
  }

  /** Forget the pinned hub (the person's "Forget hub"): pair again. */
  forgetHub() {
    this.opts.secure?.pins.forget(this.opts.url);
    this.dropTrust();
    this.pairFailures = 0;
    this.restart({ step: "looking" });
  }

  /** After three failed codes: a press tries again (ADR 0010: "press to try again"). */
  private retryPairing() {
    this.pairFailures = 0;
    this.restart({ step: "looking" });
  }

  private restart(pairing: PairingView) {
    const socket = this.socket;
    this.socket = null;
    this.transmit = null;
    if (socket) {
      socket.onclose = socket.onmessage = socket.onerror = socket.onopen = null;
      socket.close();
    }
    if (this.timer !== null) this.opts.clearTimer(this.timer);
    this.timer = null;
    this.set({ ...this.state, link: "connecting", hub: null, pairing, rows: null });
    if (this.running) this.connect();
  }

  /** Disarm immediately, even when WebSocket.close takes time to finish. */
  private resync(socket: Socket) {
    if (this.socket !== socket) return;
    this.lost();
    socket.close();
  }

  /** One message from the hub, on either version. */
  private handle(m: HubMessage, socket: Socket, encrypted = false, negotiated = false) {
    if (this.socket !== socket) return;
    const s = this.state;
    const now = this.opts.clock();
    let next = receive(s, m, now);
    if (m.t === "welcome") {
      const rows = negotiated ? beginRows() : null;
      next = { ...next, encrypted, pairing: null, rows };
    } else if (negotiated && s.link === "connected" && s.rows) {
      const rows = receiveRows(s.rows, s, m, next, now);
      if (!rows) return this.resync(socket);
      if (m.t === "ack" && s.rows.pending?.n === m.n && !m.rowResult && !rows.page?.offer)
        return this.resync(socket);
      if (rows !== s.rows) next = { ...next, rows };
    } else if (negotiated && (m.t === "define" || m.t === "patch" || m.t === "scene")) {
      return this.resync(socket);
    }
    this.set(next);
    if (m.t === "welcome" && s.link !== "connected") {
      this.failures = 0;
      // After a reconnect: what the hub never acknowledged, if it is still fresh.
      for (const event of resendable(this.state, this.opts.clock())) this.transmit?.(encode(event));
    }
  }

  private lost() {
    this.socket = null;
    this.transmit = null;
    const end = this.ending;
    this.ending = null;
    let next = closed(end?.unrefuse ? { ...this.state, link: "connecting" } : this.state);
    if (end?.pairing !== undefined) next = { ...next, pairing: end.pairing };
    // "Update?" waits, hidden, for its offer again.
    next = { ...next, updateAsk: ask.linkLost(next.updateAsk, performance.now()) };
    // Pairing's own waits are not a lost hub: the screen says what is going on.
    if (end?.quiet && next.link === "unreachable") next = { ...next, link: "connecting" };
    this.set(endRows(next, this.opts.clock()));
    if (!this.running || end?.stop) return;
    if (end?.retryMs !== undefined) {
      this.timer = this.opts.setTimer(() => this.connect(), end.retryMs);
      return;
    }
    if (this.state.link === "refused") return;
    const { backoff } = this.opts;
    const wait = backoff[Math.min(this.failures, backoff.length - 1)]!;
    this.failures++;
    this.timer = this.opts.setTimer(() => this.connect(), wait);
  }

  private hello(): Hello {
    return {
      t: "hello",
      v: PLAIN_PROTOCOL_VERSION,
      device: this.opts.device,
      profile: "square-240",
      catalog: SCHEMA_VERSION,
      touch: true,
      audio: false,
      buttons: 3,
      firmware: "lab-sim",
    };
  }
}

/** The version 3 endpoint: the same URL with `v=3`. */
export function withV3(url: string): string {
  const u = new URL(url);
  u.searchParams.set("v", "3");
  return u.toString();
}
