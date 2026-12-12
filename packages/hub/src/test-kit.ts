import { createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import { linkSync, MODE, SecureLink } from "@openshrimp/link/bun";
import {
  encode,
  fromBase64url,
  parseHubIntro,
  parseHubMessage,
  PLAIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  signInPayload,
  toBase64url,
  type Challenge,
  type DeviceMessage,
  type Hello,
  type HubIntro,
  type HubMessage,
} from "@openshrimp/protocol";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { fingerprint } from "./device-auth.ts";
import type { Clock, DeviceHandle, DeviceLink, Hub } from "./hub.ts";

/** Helpers shared by the hub's tests. */

/**
 * A time zone in which it is about noon now ("Etc/GMT-5", local time 12:00 to 13:00), for a hub
 * whose manual clock starts at the real time and then moves on by minutes: the hub's local day
 * (the brain's daily rotation) stays the same for the whole test, also when it runs at midnight.
 */
export function middayZone(now = Date.now()): string {
  // Local time is UTC plus `offset` hours; the Etc/GMT names have the sign the other way round.
  const offset = 12 - new Date(now).getUTCHours();
  return offset === 0 ? "Etc/GMT" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
}

/**
 * Wait until `what` holds (polled every 5 ms), or fail naming `label` after `ms`. For something
 * that happens on another task (a socket's close, a worker's exit): never wait a fixed time for
 * it, a loaded machine (a CI runner) takes longer than any guess.
 */
export async function waitFor(what: () => unknown, label: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

/** A clock the test moves by hand; timers fire in order as it advances. */
export class ManualClock implements Clock {
  private timers: { at: number; seq: number; fn: () => void }[] = [];
  private seq = 0;
  constructor(public t = Date.UTC(2026, 11, 4, 9, 0)) {}
  now = () => this.t;
  later = (ms: number, fn: () => void) => {
    const timer = { at: this.t + ms, seq: this.seq++, fn };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((x) => x !== timer);
    };
  };
  /** When the next timer fires, if any. */
  nextTimer(): number | undefined {
    return this.timers.length ? Math.min(...this.timers.map((x) => x.at)) : undefined;
  }
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const next = this.timers
        .filter((x) => x.at <= end)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
}

export const hello = (extra: Partial<Hello> = {}): Hello => ({
  t: "hello",
  v: PLAIN_PROTOCOL_VERSION,
  device: "test-device",
  profile: "square-240",
  catalog: SCHEMA_VERSION,
  touch: true,
  audio: false,
  buttons: 3,
  firmware: "test",
  ...extra,
});

// ---------- the reference device sign-in ----------

/**
 * A device key pair, the way the firmware keeps one: a 32-byte Ed25519 seed. `key` is the public
 * key as it goes into `hello.key` and `openshrimp device add`.
 */
export interface DeviceKey {
  seed: Uint8Array;
  key: string;
  fingerprint: string;
  sign(payload: Uint8Array): Uint8Array;
}

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

export function deviceKey(seed: Uint8Array = new Uint8Array(randomBytes(32))): DeviceKey {
  const priv = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, seed]),
    format: "der",
    type: "pkcs8",
  });
  const raw = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12);
  return {
    seed,
    key: toBase64url(raw),
    fingerprint: fingerprint(raw),
    sign: (payload) => new Uint8Array(sign(null, payload, priv)),
  };
}

/**
 * The firmware's sign-in, step by step (packages/protocol/README.md, "Sign-in"): take the
 * connection's `challenge`, build the payload from the protocol version, the hub id, the nonce
 * and the device's own public key, sign it, and send `hello` with `key` and `sig`.
 */
export function signedHello(k: DeviceKey, c: Challenge, extra: Partial<Hello> = {}): Hello {
  const base = hello(extra);
  const payload = signInPayload({
    v: base.v,
    hubId: fromBase64url(c.hubId)!,
    nonce: fromBase64url(c.nonce)!,
    key: fromBase64url(k.key)!,
  });
  return { ...base, key: k.key, sig: toBase64url(k.sign(payload)) };
}

/**
 * A device on an in-memory link: every message the hub sends is parsed and kept. The hub's
 * opening `challenge` is kept apart (`challenge`), so `received` starts with the answer to hello.
 */
export class FakeDevice {
  received: HubMessage[] = [];
  /** Each widget's `rev` from its last `define` (what an answer names, #100). */
  readonly revs = new Map<string, number>();
  closed: { code: number; reason: string } | null = null;
  challenge: Challenge | null = null;
  handle: DeviceHandle;
  constructor(hub: Hub, link: Partial<DeviceLink> = {}) {
    this.handle = hub.connect({
      send: (text) => {
        const r = parseHubMessage(text);
        if (!r.ok) throw new Error(`hub sent an invalid message: ${r.error}\n${text}`);
        if (r.message.t === "challenge" && !this.challenge) this.challenge = r.message;
        else this.received.push(r.message);
        if (r.message.t === "define") this.revs.set(r.message.id, r.message.rev);
      },
      close: (code, reason) => {
        this.closed = { code, reason };
      },
      remote: "test",
      ...link,
    });
  }
  /** Sign in with `k` (the reference sign-in), answering this connection's challenge. */
  signIn(k: DeviceKey, extra: Partial<Hello> = {}) {
    if (!this.challenge) throw new Error("no challenge from the hub");
    this.send(signedHello(k, this.challenge, extra));
  }
  send(m: DeviceMessage) {
    this.handle.receive(encode(m));
  }
  /** A binary frame (audio, packages/protocol `audio.ts`). */
  sendBinary(bytes: Uint8Array) {
    this.handle.receive(bytes);
  }
  /** Messages since the last call. */
  take(): HubMessage[] {
    return this.received.splice(0);
  }
  of<T extends HubMessage["t"]>(t: T): Extract<HubMessage, { t: T }>[] {
    return this.received.filter((m) => m.t === t) as Extract<HubMessage, { t: T }>[];
  }
}

/** An agent widget: a byline (the shrimp, the name) and a headline. */
export const agentSpec = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: SCHEMA_VERSION,
  root: "widget",
  elements: {
    widget: {
      type: "Widget",
      props: { status: "working", kind: "agent" },
      children: ["state", "name", "detail"],
    },
    state: { type: "Headline", props: { text: "Fixing the login redirect" } },
    name: { type: "Label", props: { text: "fix-auth" } },
    detail: {
      type: "Detail",
      props: { text: ["npm test", { $elapsed: "2026-12-04T09:00:00Z" }] },
    },
  },
  ...extra,
});

/** A widget with a `$state`-bound value. */
export const cpuSpec = (cpu = 10) => ({
  schemaVersion: SCHEMA_VERSION,
  root: "widget",
  elements: {
    widget: { type: "Widget", props: { status: "calm" }, children: ["value", "label"] },
    value: { type: "Value", props: { text: { $state: "/cpu" } } },
    label: { type: "Label", props: { text: "CPU" } },
  },
  state: { cpu },
});

/**
 * The reference device client over a real WebSocket, signing in the way the firmware will:
 * open the socket, wait for the hub's `challenge`, answer with a (signed, if it has a key)
 * `hello`, then read the hub's verdict: `welcome` (in) or a fatal `error` (out, then closed).
 */
export class ReferenceDevice {
  readonly messages: HubMessage[] = [];
  closed = false;
  private waiting: (() => void)[] = [];

  private constructor(readonly ws: WebSocket) {
    ws.onmessage = (e) => {
      const r = parseHubMessage(String(e.data));
      if (!r.ok) throw new Error(`invalid hub message: ${r.error}`);
      this.messages.push(r.message);
      this.wake();
    };
    ws.onclose = () => {
      this.closed = true;
      this.wake();
    };
  }

  private wake() {
    for (const fn of this.waiting.splice(0)) fn();
  }

  /** The first message matching `pred`, waiting up to `ms`; null when the link closed first. */
  async until(pred: (m: HubMessage) => boolean, ms = 3000): Promise<HubMessage | null> {
    const deadline = Date.now() + ms;
    for (;;) {
      const m = this.messages.find(pred);
      if (m) return m;
      if (this.closed) return null;
      if (Date.now() > deadline) throw new Error(`nothing matching within ${ms} ms`);
      await new Promise<void>((r) => {
        this.waiting.push(r);
        setTimeout(r, 25);
      });
    }
  }

  /** Close the link and wait until it is closed. */
  async close() {
    this.ws.close();
    await this.until(() => false, 2000).catch(() => null);
  }

  /**
   * Connect to `url` (`ws://…/device`) and sign in with `key` (null: an unsigned hello, as the
   * simulator sends). `tamper` changes the hello before it goes out (for tests of refusals).
   */
  static async connect(
    url: string,
    key: DeviceKey | null,
    opts: {
      extra?: Partial<Hello>;
      tamper?: (h: Hello) => Hello;
      headers?: Record<string, string>;
    } = {},
  ): Promise<{ device: ReferenceDevice; verdict: HubMessage | null }> {
    const ws = new WebSocket(url, { headers: opts.headers ?? {} } as never);
    const device = new ReferenceDevice(ws);
    const challenge = (await device.until((m) => m.t === "challenge")) as Challenge | null;
    if (!challenge) return { device, verdict: null };
    const h = key ? signedHello(key, challenge, opts.extra) : hello(opts.extra);
    ws.send(encode(opts.tamper ? opts.tamper(h) : h));
    const verdict = await device.until((m) => m.t === "welcome" || m.t === "error");
    return { device, verdict };
  }
}

// ---------- protocol version 3: the encrypted link ----------

/**
 * The firmware's version 3 sign-in: the same `hello`, signed over the handshake hash instead of
 * a challenge's nonce (README, "The signed payload, version 3"). Built here from the protocol
 * package and `node:crypto`, independently of the link crate's own signing.
 */
export function signedHelloV3(
  k: DeviceKey,
  hubId: Uint8Array,
  hash: Uint8Array,
  extra: Partial<Hello> = {},
): Hello {
  const base = hello({ v: PROTOCOL_VERSION, ...extra });
  const payload = signInPayload({ v: base.v, hubId, nonce: hash, key: fromBase64url(k.key)! });
  return { ...base, key: k.key, sig: toBase64url(k.sign(payload)) };
}

/**
 * The reference device client of version 3 over a real WebSocket: `/device?v=3`, frame 1 (NK
 * to `hubKey`, or NX), the hub's frame 2 with its `hub` message, then a signed `hello` inside the
 * channel and the hub's verdict. Everything it sends is kept (`sent`), for replay tests.
 */
export class SecureDevice {
  readonly messages: HubMessage[] = [];
  readonly sent: Uint8Array[] = [];
  /** The hub's binary frames inside the link (image chunks), as they come. */
  onBinary: ((bytes: Uint8Array) => void) | null = null;
  closed = false;
  closeCode: number | null = null;
  /** Clear text frames (a version 2 hub's challenge), and frames that did not verify. */
  readonly oddities: string[] = [];
  intro: HubIntro | null = null;
  hash: Uint8Array | null = null;
  link: SecureLink | null = null;
  private waiting: (() => void)[] = [];
  private pending: ((frame: Uint8Array) => void) | null = null;

  private constructor(readonly ws: WebSocket) {
    ws.binaryType = "arraybuffer";
    ws.onmessage = (e) => {
      if (typeof e.data === "string") this.oddities.push(`text: ${e.data}`);
      else {
        const frame = new Uint8Array(e.data as ArrayBuffer);
        if (this.pending) {
          const fn = this.pending;
          this.pending = null;
          fn(frame);
        } else if (this.link) {
          try {
            const m = this.link.open(frame);
            if (m.kind === "text") {
              const r = parseHubMessage(m.text);
              if (!r.ok) throw new Error(`invalid hub message: ${r.error}`);
              this.messages.push(r.message);
            }
            // The binary kind from the hub: firmware image chunks (spike #155).
            else if (m.kind === "binary") this.onBinary?.(m.bytes);
          } catch (err) {
            this.oddities.push(`frame: ${(err as Error).message}`);
          }
        }
      }
      this.wake();
    };
    ws.onclose = (e) => {
      this.closed = true;
      this.closeCode = e.code;
      this.wake();
    };
  }

  private wake() {
    for (const fn of this.waiting.splice(0)) fn();
  }

  async until(pred: (m: HubMessage) => boolean, ms = 3000): Promise<HubMessage | null> {
    const deadline = Date.now() + ms;
    for (;;) {
      const m = this.messages.find(pred);
      if (m) return m;
      if (this.closed) return null;
      if (Date.now() > deadline) throw new Error(`nothing matching within ${ms} ms`);
      await new Promise<void>((r) => {
        this.waiting.push(r);
        setTimeout(r, 25);
      });
    }
  }

  /** Wait until the hub closed the link (true) or `ms` passed (false). */
  async untilClosed(ms = 3000): Promise<boolean> {
    return (await this.until(() => false, ms).catch(() => "open")) === null;
  }

  /** One message inside the channel. */
  send(m: DeviceMessage) {
    this.sendFrame(this.link!.sealText(encode(m)));
  }

  sendFrame(frame: Uint8Array) {
    this.sent.push(frame);
    this.ws.send(frame as Uint8Array<ArrayBuffer>);
  }

  async close() {
    this.ws.close();
    await this.until(() => false, 2000).catch(() => null);
  }

  /** Open the socket and do the handshake; resolves after frame 2 (or when the hub closed). */
  static async open(
    url: string,
    opts: {
      hubKey?: Uint8Array;
      mode?: "connect" | "pair";
      /** Change frame 1 before it goes out. */
      frame1?: (f: Uint8Array) => Uint8Array;
    },
  ): Promise<SecureDevice> {
    const link = linkSync();
    const ws = new WebSocket(`${url}?v=3`);
    const device = new SecureDevice(ws);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("could not open the socket"));
    });
    const hs =
      opts.mode === "pair"
        ? link.DeviceHandshake.pair()
        : link.DeviceHandshake.connect(opts.hubKey!);
    const frame2 = new Promise<Uint8Array | null>((resolve) => {
      device.pending = resolve;
      device.waiting.push(() => device.closed && resolve(null));
    });
    const f1 = hs.frame1;
    device.sendFrame(opts.frame1 ? opts.frame1(f1) : f1);
    const f2 = await Promise.race([
      frame2,
      new Promise<null>((r) => setTimeout(() => r(null), 3000)),
    ]);
    if (!f2) return device;
    const done = hs.finish(f2);
    device.hash = done.hash;
    const intro = parseHubIntro(new TextDecoder().decode(done.payload));
    if (!intro.ok) throw new Error(`invalid hub message in frame 2: ${intro.error}`);
    device.intro = intro.message;
    device.link = new SecureLink(done.takeLink());
    return device;
  }

  /**
   * Open, shake hands with `hubKey` (NK) and sign in with `key` (null: an unsigned hello, which
   * version 3 refuses). Resolves with the hub's verdict: `welcome` or a fatal `error`.
   */
  static async connect(
    url: string,
    hubKey: Uint8Array,
    key: DeviceKey | null,
    opts: { extra?: Partial<Hello>; tamper?: (h: Hello) => Hello } = {},
  ): Promise<{ device: SecureDevice; verdict: HubMessage | null }> {
    const device = await SecureDevice.open(url, { hubKey });
    if (!device.link) return { device, verdict: null };
    const hubId = fromBase64url(device.intro!.hubId)!;
    const h = key
      ? signedHelloV3(key, hubId, device.hash!, opts.extra)
      : hello({ v: PROTOCOL_VERSION, ...opts.extra });
    device.send(opts.tamper ? opts.tamper(h) : h);
    const verdict = await device.until((m) => m.t === "welcome" || m.t === "error");
    return { device, verdict };
  }
}

export { MODE };

/**
 * What the brain got, each sentence without the line the hub adds after it (talk.ts
 * `contextLine`: spoken or typed, the local time, the apps).
 */
export const sentences = (brain: { sent: readonly string[] } | null | undefined): string[] =>
  (brain?.sent ?? []).map((s) => s.split("\n")[0]!);
