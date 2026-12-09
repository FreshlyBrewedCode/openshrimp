import { MODE, SecureLink, type LinkModule } from "@openshrimp/link";
import {
  encode,
  fromBase64url,
  parseHubIntro,
  parseHubMessage,
  PLAIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  toBase64url,
  type Hello,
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
} from "./state.ts";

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
}

export interface SecureOptions {
  /** The link module (WebAssembly): `loadLink` in the browser, `linkSync` in Bun. */
  link: () => LinkModule | Promise<LinkModule>;
  /**
   * The hub's link key (32 bytes), asked before every connection. **Development path** until
   * pairing pins it (the pairing task removes this): `fetchHubKey` asks the hub that serves the
   * page. Null: the hub has none to give (an older hub): speak version 2.
   */
  hubKey: (url: string) => Promise<Uint8Array | null>;
  /** This simulator's Ed25519 seed (32 bytes): its identity, kept by the page. */
  seed: Uint8Array;
}

/** 0.5 s, 1 s, 2 s, then every 4 s: quick to find a hub that just started, calm otherwise. */
export const BACKOFF_MS = [500, 1000, 2000, 4000] as const;

export class DeviceClient {
  private state: DeviceState;
  private socket: Socket | null = null;
  private timer: unknown = null;
  private failures = 0;
  private running = false;
  private readonly listeners = new Set<() => void>();
  private readonly opts: Required<Omit<ClientOptions, "secure">> & Pick<ClientOptions, "secure">;
  /** How a text message goes out on the current socket (sealed on version 3). */
  private transmit: ((text: string) => void) | null = null;

  constructor(opts: ClientOptions) {
    this.opts = {
      device: `lab-sim-${Math.random().toString(16).slice(2, 8)}`,
      open: (url) => new WebSocket(url) as unknown as Socket,
      clock: Date.now,
      backoff: BACKOFF_MS,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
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

  /** The clock time values count from: the device's, corrected by the hub's (from `welcome`). */
  now = (): number => clockOf(this.state, this.opts.clock());

  // ---------- what the person does ----------

  press(button: "top" | "middle" | "bottom", press: "short" | "long") {
    this.send({ kind: "button", button, press });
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
  /** Answer the overlay: Yes / No to the approval on show, or dismiss it. */
  answerTalk(answer: "yes" | "no" | "dismiss", approval?: string) {
    this.send({ kind: "talk", answer, ...(approval ? { approval } : {}) });
  }

  // ---------- the link ----------

  start() {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop() {
    this.running = false;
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
    // Version 3 needs the module and the hub's key first; either missing: version 2.
    void Promise.all([secure.link(), secure.hubKey(this.opts.url)])
      .then(([link, key]) => (key ? { link, key, seed: secure.seed } : null))
      .catch(() => null)
      .then((v3) => {
        if (this.running && this.timer === null && !this.socket) this.open(v3);
      });
  }

  private open(v3: { link: LinkModule; key: Uint8Array; seed: Uint8Array } | null) {
    let socket: Socket;
    try {
      socket = this.opts.open(v3 ? withV3(this.opts.url) : this.opts.url);
    } catch {
      this.lost();
      return;
    }
    this.socket = socket;
    if (v3) this.handshake(socket, v3);
    else {
      this.transmit = (text) => socket.send(text);
      socket.onopen = () => socket.send(encode(this.hello()));
      socket.onmessage = (e) => {
        if (typeof e.data === "string") this.handle(e.data, socket);
      };
    }
    socket.onclose = () => {
      if (this.socket === socket) this.lost();
    };
    // `onclose` always follows an error; nothing to do here.
    socket.onerror = () => {};
  }

  /** Version 3: frame 1, the hub's frame 2, then a signed hello and sealed messages. */
  private handshake(socket: Socket, v3: { link: LinkModule; key: Uint8Array; seed: Uint8Array }) {
    socket.binaryType = "arraybuffer";
    const hs = v3.link.DeviceHandshake.connect(v3.key);
    let link: SecureLink | null = null;
    this.transmit = (text) => {
      if (link) socket.send(link.sealText(text));
    };
    socket.onopen = () => socket.send(hs.frame1);
    socket.onmessage = (e) => {
      // A text frame: a hub that does not speak version 3 here (a version 2 challenge).
      if (typeof e.data === "string" || !(e.data instanceof ArrayBuffer)) return socket.close();
      const frame = new Uint8Array(e.data);
      if (!link) {
        try {
          const done = hs.finish(frame);
          const intro = parseHubIntro(new TextDecoder().decode(done.payload));
          const hubId = intro.ok ? fromBase64url(intro.message.hubId, 16) : null;
          if (!hubId) throw new Error("no hub message in frame 2");
          link = new SecureLink(done.takeLink());
          const sig = v3.link.sign(v3.seed, MODE.connect, hubId, done.hash);
          const hello: Hello = {
            ...this.hello(),
            v: PROTOCOL_VERSION,
            key: toBase64url(v3.link.devicePublicKey(v3.seed)),
            sig: toBase64url(sig),
          };
          done.free();
          socket.send(link.sealText(encode(hello)));
        } catch {
          // The hub's key did not match, or frame 2 was not ours: drop the link and retry.
          socket.close();
        }
        return;
      }
      let opened: ReturnType<SecureLink["open"]>;
      try {
        opened = link.open(frame);
      } catch {
        return socket.close();
      }
      if (opened.kind === "text") this.handle(opened.text, socket, true);
    };
  }

  /** One message from the hub, on either version. */
  private handle(text: string, socket: Socket, encrypted = false) {
    if (this.socket !== socket) return;
    const r = parseHubMessage(text);
    if (!r.ok) return;
    const wasConnected = this.state.link === "connected";
    const next = receive(this.state, r.message, this.opts.clock());
    this.set(r.message.t === "welcome" ? { ...next, encrypted } : next);
    if (r.message.t === "welcome" && !wasConnected) {
      this.failures = 0;
      // After a reconnect: what the hub never acknowledged, if it is still fresh.
      for (const event of resendable(this.state, this.opts.clock())) this.transmit?.(encode(event));
    }
  }

  private lost() {
    this.socket = null;
    this.transmit = null;
    this.set(closed(this.state));
    if (!this.running || this.state.link === "refused") return;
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
