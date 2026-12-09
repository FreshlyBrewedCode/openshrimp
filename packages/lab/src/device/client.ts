import { encode, parseHubMessage, PROTOCOL_VERSION, type Hello } from "@openshrimp/protocol";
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
 */

/** The part of a WebSocket the client uses (browsers and Bun both have it). */
export interface Socket {
  send(text: string): void;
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
  private readonly opts: Required<ClientOptions>;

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
    if (this.state.link === "connected") this.socket?.send(encode(event));
  }

  private connect() {
    this.timer = null;
    this.set(attempting(this.state));
    let socket: Socket;
    try {
      socket = this.opts.open(this.opts.url);
    } catch {
      this.lost();
      return;
    }
    this.socket = socket;
    socket.onopen = () => socket.send(encode(this.hello()));
    socket.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      const r = parseHubMessage(e.data);
      if (!r.ok) return;
      const wasConnected = this.state.link === "connected";
      this.set(receive(this.state, r.message, this.opts.clock()));
      if (r.message.t === "welcome" && !wasConnected) {
        this.failures = 0;
        // After a reconnect: what the hub never acknowledged, if it is still fresh.
        for (const event of resendable(this.state, this.opts.clock())) socket.send(encode(event));
      }
    };
    socket.onclose = () => {
      if (this.socket === socket) this.lost();
    };
    // `onclose` always follows an error; nothing to do here.
    socket.onerror = () => {};
  }

  private lost() {
    this.socket = null;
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
      v: PROTOCOL_VERSION,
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
