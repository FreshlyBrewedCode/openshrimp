import { linkSync } from "@openshrimp/link/bun";
import {
  fromBase64url,
  KEY_BYTES,
  PAIRING_CONTEXT,
  parsePairDeviceMessage,
  PROTOCOL_VERSION,
  signInPayload,
  SIGNATURE_BYTES,
  toBase64url,
  type PairHubMessage,
} from "@openshrimp/protocol";
import { fingerprint, verifyEd25519 } from "./device-auth.ts";
import type { Clock, Log } from "./hub.ts";
import { keyFingerprint } from "./update/trust.ts";

/**
 * The pairing core (ADR 0010, section 2; #125): everything that decides whether a new device is
 * let in, the same for every way of pairing. It owns
 *
 * - **the window**: opened on purpose (`openshrimp device pair`), five minutes, for one shrimp
 *   (`keepOpen`: for the next one too). Outside it a pair-mode connection is refused silently by
 *   the transport (`claim` gives no slot);
 * - **the session**: one at a time (the first pair-mode link in a window holds the slot, others
 *   are refused silently until it ends), the PAKE over `pake-*` inside the `NX` link, both
 *   confirmations, the device's identity only after the hub's confirmation, the `pair`
 *   signature over `h` with the pairing separator;
 * - **the limits**: one attempt per code (a code the user typed runs one PAKE, whatever its
 *   outcome), at most three failed attempts per window (then it closes), and a fresh code per
 *   attempt on the shrimp's side (its code dies with the link);
 * - **the stored keys**, through the flow: the core checks that the device is in the device
 *   store under the name the flow reports before it tells the device `paired`.
 *
 * Two seams, so later ways of pairing plug in without touching this file:
 *
 * - a **flow** (`PairingFlow`) is how the secret and the name get from the person to the core:
 *   the CLI's typed code now (`pair-api.ts`, over loopback), the PWA's QR scan later. It never
 *   sees a key or runs any cryptography.
 * - a **transport** is how the shrimp reaches the hub: it runs the `NX` handshake through
 *   `shrimp-link` and hands the core an encrypted `PairingChannel` (the WebSocket on the LAN and
 *   loopback listeners now, `secure-link.ts`; Web Bluetooth or a native app later).
 *
 * The typed code is never logged and never kept past its one attempt.
 */

/** How long a window stays open. */
export const WINDOW_MS = 5 * 60_000;
/** Failed attempts (wrong codes) a window takes before it closes. */
export const MAX_FAILURES = 3;
/** How long the device has to answer `pake-start` or `pake-confirm`. */
export const STEP_TIMEOUT_MS = 15_000;
/** After `paired` the device closes and reconnects; the hub closes the link itself after this. */
export const PAIRED_LINGER_MS = 3_000;

/**
 * What the user brought from the shrimp, or (a phone's enrolment, ADR 0014) the secret the hub
 * drew for `openshrimp device invite`, which the phone brings.
 */
export type PairingSecret =
  | { via: "code"; digits: string }
  | { via: "qr"; secret: Uint8Array; deviceKey: Uint8Array }
  | { via: "join"; secret: Uint8Array };

/** How a secret came, by kind. */
export type PairingVia = PairingSecret["via"];

/** A shrimp holds the window's slot and waits for its secret. */
export interface PendingPairing {
  /** The attempt in this window (1, 2, 3). */
  attempt: number;
  /** Where it connects from, for the person ("LAN, from 192.0.2.7"). */
  where: string;
}

/** The device that proved it knew the code, and signed its identity. */
export interface NewDevice {
  /** Its Ed25519 public key (base64url) and its fingerprint. */
  key: string;
  fingerprint: string;
  /** What it says about itself in `pair`. */
  device: string;
  profile: string;
  firmware: string;
  via: PairingVia;
}

export type PairingEvent =
  | { kind: "open"; until: number; keepOpen: boolean }
  | ({ kind: "asking" } & PendingPairing)
  | { kind: "checking" }
  | { kind: "wrong-code"; failures: number; left: number }
  /** The shrimp went away (or stopped answering) before the pairing finished; not counted. */
  | { kind: "dropped" }
  | { kind: "matched"; device: NewDevice }
  /** `firmwareKey`: the fingerprint of this hub's firmware key, sent in `paired` (the shrimp's
   * question shows the same, `update/trust.ts` `keyFingerprint`); absent when there is none. */
  | { kind: "paired"; name: string; fingerprint: string; firmwareKey?: string }
  | { kind: "closed"; reason: "time" | "failures" | "done" | "ended" };

/** How the secret and the name get from the person to the core (the CLI now, the PWA later). */
export interface PairingFlow {
  /** The secret for this session; rejected (or never settled) when the session ends first. */
  secret(pending: PendingPairing, signal: AbortSignal): Promise<PairingSecret>;
  /**
   * The name the device is stored under. The flow stores it first (the CLI flow writes
   * `devices.json`; the phone's flow, owner/pair-flow.ts, has the hub write it, under its lock);
   * the core then checks the store and tells the device.
   */
  name(device: NewDevice, signal: AbortSignal): Promise<string>;
  /** Progress and the result, for the person. */
  report(event: PairingEvent): void;
}

/** What a transport hands the core: an established pair-mode (`NX`) link. */
export interface PairingChannel {
  /** The handshake hash `h`. */
  hash: Uint8Array;
  send(message: PairHubMessage): void;
  /** Close the link (no word: the device learns what it needs from the messages). */
  close(): void;
  /** For the person and the log. */
  where: string;
}

/** What the transport calls for a session it started. */
export interface PairingSessionHandle {
  /** A JSON message from the device (inside the channel). */
  receive(text: string): void;
  /** The link closed. */
  closed(): void;
}

/** A slot in the open window, held from `claim` until the session ends or `release`. */
export interface PairingSlot {
  start(channel: PairingChannel): PairingSessionHandle;
  /** The handshake failed before `start`: give the slot back. */
  release(): void;
}

type Result = { ok: true; until: number } | { ok: false; error: string };

interface Window {
  flow: PairingFlow;
  keepOpen: boolean;
  until: number;
  failures: number;
  attempts: number;
  cancelTimer: () => void;
  /** The session holding the slot (or the slot claimed for a handshake), if any. */
  busy: Session | "claimed" | null;
}

export class Pairing {
  private window: Window | null = null;

  constructor(
    private readonly opts: {
      hubId: Uint8Array;
      /** The device store's view: the paired name of a key, or null. */
      lookup: (key: string) => { name: string } | null;
      clock: Clock;
      log: Log;
      /**
       * A window opened or closed (#132): the hub tells its version 2 devices, so a board
       * paired the old way asks to pair (hub.ts `pairingWindow`).
       */
      onWindow?: (open: boolean) => void;
      /**
       * The secrets this core takes (default: a shrimp's, `code` and `qr`). The phone's core takes
       * `join` alone (ADR 0014): a phone's window and a shrimp's are two cores, so a shrimp asking
       * to pair never takes the phone's slot or costs it an attempt, and the reverse.
       */
      accepts?: readonly PairingVia[];
      /** The log's word for this core (default "pairing"; the phone's: "phone"). */
      label?: string;
      /**
       * This hub's firmware key (ADR 0015, section 2), sent in `paired` (`fwkey`) so the shrimp
       * asks "Trust firmware from <hub>?" (epic #174's task 4); null: none (no secret store).
       */
      firmwareKey?: () => Uint8Array | null;
      /**
       * `paired` went out to the shrimp with this device key, carrying this hub's firmware key
       * (`key`) or none (null): either way what the shrimp said about a key before is gone (its
       * new pin dropped the key it kept; update/trust.ts).
       */
      onFirmwareKey?: (deviceKey: string, name: string, key: Uint8Array | null) => void;
    },
  ) {}

  /** @internal */
  accepts(via: PairingVia): boolean {
    return (this.opts.accepts ?? ["code", "qr"]).includes(via);
  }

  private say(line: string) {
    this.opts.log(`${this.opts.label ?? "pairing"}: ${line}`);
  }

  /** Is a window open? */
  get isOpen(): boolean {
    return this.window !== null;
  }

  /** Open the window for `flow`. One window at a time. */
  open(flow: PairingFlow, o: { keepOpen?: boolean; ms?: number } = {}): Result {
    if (this.window) return { ok: false, error: "a pairing window is open already" };
    const ms = o.ms ?? WINDOW_MS;
    const until = this.opts.clock.now() + ms;
    const w: Window = {
      flow,
      keepOpen: o.keepOpen ?? false,
      until,
      failures: 0,
      attempts: 0,
      busy: null,
      cancelTimer: () => {},
    };
    this.window = w;
    w.cancelTimer = this.opts.clock.later(ms, () => this.close("time", w));
    this.say(
      `window open for ${Math.round(ms / 60_000)} min${w.keepOpen ? " (kept open after a pairing)" : ""}`,
    );
    flow.report({ kind: "open", until, keepOpen: w.keepOpen });
    this.opts.onWindow?.(true);
    return { ok: true, until };
  }

  /** Close the window (and end its session). `w`: only if it is still that window. */
  close(reason: "time" | "failures" | "done" | "ended", w: Window | null = this.window) {
    if (!w || w !== this.window) return;
    this.window = null;
    w.cancelTimer();
    if (w.busy instanceof Session) w.busy.end();
    w.busy = null;
    this.say(`window closed (${reason})`);
    w.flow.report({ kind: "closed", reason });
    this.opts.onWindow?.(false);
  }

  /**
   * A pair-mode connection asks for the window's slot. Null: no window, or another shrimp holds
   * it; the transport then refuses it silently (ADR 0010: no reply, the device keeps looking).
   */
  claim(where: string): PairingSlot | null {
    const w = this.window;
    if (!w || w.busy) return null;
    w.busy = "claimed";
    return {
      start: (channel) => {
        if (this.window !== w || w.busy !== "claimed") {
          channel.close();
          return { receive() {}, closed() {} };
        }
        w.attempts++;
        const s = new Session(this, w, channel, { attempt: w.attempts, where });
        w.busy = s;
        s.run();
        return s;
      },
      release: () => {
        if (this.window === w && w.busy === "claimed") w.busy = null;
      },
    };
  }

  // ---------- for the session ----------

  /** @internal */
  sessionEnded(w: Window, s: Session) {
    if (w.busy === s) w.busy = null;
  }

  /** @internal A wrong code: count it; three close the window. */
  failed(w: Window) {
    w.failures++;
    const left = MAX_FAILURES - w.failures;
    this.say(`the code did not match (${w.failures} of ${MAX_FAILURES})`);
    w.flow.report({ kind: "wrong-code", failures: w.failures, left: Math.max(0, left) });
    if (left <= 0) this.close("failures", w);
  }

  /** @internal Paired: the window closes unless kept open. */
  paired(w: Window, name: string, fp: string, firmwareKey?: string) {
    this.say(`paired ${name} (${fp})`);
    w.flow.report({
      kind: "paired",
      name,
      fingerprint: fp,
      ...(firmwareKey ? { firmwareKey } : {}),
    });
    if (!w.keepOpen) this.close("done", w);
  }

  /** @internal */
  get hubId() {
    return this.opts.hubId;
  }
  /** @internal */
  get clock() {
    return this.opts.clock;
  }
  /** @internal */
  log(line: string) {
    this.say(line);
  }
  /** @internal The firmware key `paired` carries, if any; the hub hears that `paired` went out,
   * with the key or without one. */
  firmwareKeyFor(
    deviceKey: string,
    name: string,
  ): { fwkey: string; fingerprint: string } | undefined {
    const key = this.opts.firmwareKey?.() ?? null;
    this.opts.onFirmwareKey?.(deviceKey, name, key);
    if (!key) return undefined;
    return { fwkey: toBase64url(key), fingerprint: keyFingerprint(key) };
  }

  /** @internal */
  lookup(key: string) {
    return this.opts.lookup(key);
  }
}

type Step = "secret" | "pake" | "pair" | "name" | "done";

/** One pairing attempt: one shrimp, one code. */
class Session implements PairingSessionHandle {
  private step: Step = "secret";
  private readonly abort = new AbortController();
  /** The crate's `HubPake` (side A); `finish` consumes it. */
  private pake: {
    readonly message: Uint8Array;
    finish(m: Uint8Array, mac: Uint8Array): Uint8Array;
    free(): void;
  } | null = null;
  private secret: PairingSecret | null = null;
  private cancelStep: () => void = () => {};

  constructor(
    private readonly core: Pairing,
    private readonly w: Window,
    private readonly channel: PairingChannel,
    private readonly pending: PendingPairing,
  ) {}

  run() {
    this.core.log(
      `a ${this.core.accepts("join") ? "phone" : "shrimp"} asks to pair (${this.channel.where})`,
    );
    this.w.flow.report({ kind: "asking", ...this.pending });
    this.w.flow.secret(this.pending, this.abort.signal).then(
      (secret) => this.start(secret),
      () => {},
    );
  }

  /** The person's secret arrived: SPAKE2 side A (the crate's `HubPake`), `pake-start`. */
  private start(secret: PairingSecret) {
    if (this.step !== "secret") return;
    // A secret of the other kind of window (a phone's in a shrimp's, a shrimp's in a phone's).
    if (!this.core.accepts(secret.via)) return this.drop(`a ${secret.via} secret in this window`);
    let bytes: Uint8Array;
    if (secret.via === "code") {
      if (!/^\d{6}$/.test(secret.digits)) return this.drop("not six digits");
      bytes = new TextEncoder().encode(secret.digits);
    } else bytes = secret.secret;
    this.secret = secret;
    try {
      this.pake = linkSync().HubPake.start(secret.via, bytes, this.channel.hash);
    } catch (e) {
      return this.drop(`the PAKE did not start: ${(e as Error).message}`);
    }
    const m = this.pake.message;
    this.step = "pake";
    this.w.flow.report({ kind: "checking" });
    this.channel.send({ t: "pake-start", via: secret.via, m: toBase64url(m) });
    this.timeout();
  }

  private timeout() {
    this.cancelStep();
    this.cancelStep = this.core.clock.later(STEP_TIMEOUT_MS, () =>
      this.drop(`no answer within ${STEP_TIMEOUT_MS / 1000} s`),
    );
  }

  receive(text: string) {
    if (this.step === "done") return;
    const r = parsePairDeviceMessage(text);
    if (!r.ok) return this.drop(`not a pairing message: ${r.error}`);
    const m = r.message;
    if (m.t === "pake-reply" && this.step === "pake") return this.reply(m.m, m.mac);
    if (m.t === "pair" && this.step === "pair") return this.identity(m);
    // Out of order (a `pair` before `pake-confirm`, a second reply): fatal (ADR 0010, section 5).
    this.drop(`${m.t} out of order`);
  }

  /** `pake-reply`: check the device's mac; a mismatch is a wrong code (one attempt gone). */
  private reply(m: string, mac: string) {
    this.cancelStep();
    // `finish` consumes the PAKE (the code's one attempt), whatever its outcome.
    const pake = this.pake!;
    this.pake = null;
    let hubMac: Uint8Array;
    try {
      hubMac = pake.finish(fromBase64url(m)!, fromBase64url(mac)!);
    } catch {
      // A wrong code (or someone else answering): tell the device, close, count it.
      this.channel.send({ t: "pake-fail" });
      this.finish();
      this.core.failed(this.w);
      return;
    }
    this.step = "pair";
    this.channel.send({ t: "pake-confirm", mac: toBase64url(hubMac) });
    this.timeout();
  }

  /** `pair`: the device's identity, signed over `h` with the pairing separator. */
  private identity(m: {
    v: number;
    device: string;
    profile: string;
    firmware: string;
    key: string;
    sig: string;
  }) {
    this.cancelStep();
    const key = fromBase64url(m.key, KEY_BYTES);
    const sig = fromBase64url(m.sig, SIGNATURE_BYTES);
    const payload =
      key &&
      m.v === PROTOCOL_VERSION &&
      signInPayload({
        v: m.v,
        hubId: this.core.hubId,
        nonce: this.channel.hash,
        key,
        context: PAIRING_CONTEXT,
      });
    const qrKey = this.secret?.via === "qr" ? this.secret.deviceKey : null;
    const sameAsQr = !qrKey || (key !== null && toBase64url(qrKey) === m.key);
    if (!key || !sig || !payload || !verifyEd25519(payload, key, sig) || !sameAsQr) {
      // The code matched but the identity does not hold: a failed attempt as well.
      this.channel.send({ t: "pake-fail" });
      this.finish();
      this.core.failed(this.w);
      return;
    }
    const device: NewDevice = {
      key: m.key,
      fingerprint: fingerprint(key),
      device: m.device,
      profile: m.profile,
      firmware: m.firmware,
      via: this.secret!.via,
    };
    this.step = "name";
    this.w.flow.report({ kind: "matched", device });
    this.w.flow.name(device, this.abort.signal).then(
      (name) => this.named(name, device),
      () => {},
    );
  }

  /** The flow stored the device: check the store, then tell the device. */
  private named(name: string, device: NewDevice) {
    if (this.step !== "name") return;
    const stored = this.core.lookup(device.key);
    if (!stored || stored.name !== name) return this.drop("the device is not in the device store");
    // The hub's firmware key rides along (ADR 0015): inside this channel, after both
    // confirmations, so it comes from the hub the person paired with; the shrimp asks before it
    // keeps it.
    const fw = this.core.firmwareKeyFor(device.key, name);
    this.channel.send({ t: "paired", name, ...(fw ? { fwkey: fw.fwkey } : {}) });
    this.step = "done";
    this.cancelStep = this.core.clock.later(PAIRED_LINGER_MS, () => this.channel.close());
    this.abort.abort();
    this.core.sessionEnded(this.w, this);
    this.core.paired(this.w, name, device.fingerprint, fw?.fingerprint);
  }

  /** Ended without a pairing and without a wrong code (dropped, timed out, out of order). */
  private drop(why: string) {
    if (this.step === "done") return;
    this.core.log(`the attempt ended (${why})`);
    this.finish();
    this.w.flow.report({ kind: "dropped" });
  }

  private finish() {
    this.step = "done";
    this.cancelStep();
    this.abort.abort();
    this.pake?.free();
    this.pake = null;
    this.secret = null;
    this.channel.close();
    this.core.sessionEnded(this.w, this);
  }

  /** The window closed under it. */
  end() {
    if (this.step === "done") return;
    this.finish();
  }

  closed() {
    if (this.step === "done") return;
    this.drop("the link closed");
  }
}
