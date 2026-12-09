import { createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import {
  encode,
  fromBase64url,
  parseHubMessage,
  PROTOCOL_VERSION,
  signInPayload,
  toBase64url,
  type Challenge,
  type DeviceMessage,
  type Hello,
  type HubMessage,
} from "@openshrimp/protocol";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { fingerprint } from "./device-auth.ts";
import type { Clock, DeviceHandle, DeviceLink, Hub } from "./hub.ts";

/** Helpers shared by the hub's tests. */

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
  v: PROTOCOL_VERSION,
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
