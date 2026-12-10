import { linkSync, MODE, SecureLink } from "@openshrimp/link/bun";
import { PROTOCOL_VERSION, toBase64url, type HubIntro } from "@openshrimp/protocol";
import type { Clock, DeviceHandle, DeviceLink, Hub, Log } from "./hub.ts";
import type { LinkKey } from "./link-key.ts";
import type { Pairing, PairingSessionHandle } from "./pairing.ts";

/**
 * Protocol version 3 on the hub's side (ADR 0010; packages/protocol/README.md, "Link"): one
 * WebSocket that asked for `/device?v=3`. The device speaks first:
 *
 *   frame 1  device → hub   0x03 · mode · Noise message 1     (connect: NK; pair: NX)
 *   frame 2  hub → device   Noise message 2, payload: the JSON `hub` message
 *   then     both ways      one Noise transport message per frame: kind · body
 *
 * After frame 2 the connection is handed to the hub core like any other (`Hub.connect`), marked
 * encrypted and carrying the handshake hash, which the `hello` signs in place of a challenge's
 * nonce. The core never sees ciphertext; this class never sees a message's meaning.
 *
 * Refusals are silent (no Noise reply, the socket closes) and go to the hub's throttled
 * refusal log: no frame 1 within 5 s, another version, a frame that is not binary, a frame 1 that
 * does not verify (NK made for another hub key), and **pair mode** while no pairing window is
 * open or another shrimp holds it (ADR 0010, section 3). Any later frame that does not verify
 * (replayed, reordered, changed, truncated) closes the link.
 *
 * **Pair mode** (`NX`), with a window open: this is the pairing core's transport (pairing.ts).
 * It claims the window's slot, answers with frame 2 (the hub's static key inside), and hands the
 * core the encrypted channel; the `pake-*` and `pair` messages go to the core, never to the hub
 * core. After `paired` the device closes and comes back in connect mode.
 */

export const FRAME1_TIMEOUT_MS = 5000;

/** The WebSocket under a version 3 link. */
export interface SecureSocket {
  sendBinary(bytes: Uint8Array): void;
  close(code: number, reason: string): void;
  remote?: string;
  lan?: boolean;
  proxied?: boolean;
}

export class HubLinkSession {
  private link: SecureLink | null = null;
  private handle: DeviceHandle | null = null;
  private pairing: PairingSessionHandle | null = null;
  private done = false;
  private cancelTimer: () => void;

  constructor(
    private readonly opts: {
      hub: Hub;
      key: LinkKey;
      hubId: Uint8Array;
      name: string;
      socket: SecureSocket;
      clock: Clock;
      /** The hub's throttled refusal log. */
      refusal: Log;
      /** The pairing core; absent: pair mode is always refused. */
      pairing?: Pairing;
      /**
       * Where pair-mode refusals outside a window go (default: `refusal`). An unpaired device
       * asks every few seconds, so the hub keeps these to a line a minute.
       */
      pairRefusal?: Log;
    },
  ) {
    this.cancelTimer = opts.clock.later(FRAME1_TIMEOUT_MS, () => {
      if (!this.link) this.refuse(`no handshake within ${FRAME1_TIMEOUT_MS / 1000} s`);
    });
  }

  private where(): string {
    const s = this.opts.socket;
    return `${s.lan ? "LAN" : s.proxied ? "through --allow-host" : "loopback"}, from ${s.remote ?? "?"}`;
  }

  /** Close without a word (no Noise reply, no clear-text error): the device learns nothing. */
  private refuse(why: string, log: Log = this.opts.refusal) {
    if (this.done) return;
    this.done = true;
    this.cancelTimer();
    log(`link refused (${this.where()}): ${why}`);
    this.opts.socket.close(4000, "");
  }

  receive(message: string | Uint8Array) {
    if (this.done) return;
    if (typeof message === "string")
      return this.refuse("a text frame on a version 3 link (a version 2 device asked for ?v=3?)");
    if (!this.link) return this.handshake(message);
    let opened: ReturnType<SecureLink["open"]>;
    try {
      opened = this.link.open(message);
    } catch (e) {
      // The link is closed for good inside; the hub core sees an ordinary disconnect.
      this.opts.refusal(`link closed (${this.where()}): ${(e as Error).message}`);
      this.done = true;
      this.opts.socket.close(4000, "");
      this.handle?.closed();
      this.handle = null;
      this.pairing?.closed();
      this.pairing = null;
      return;
    }
    if (this.pairing) {
      // Pair mode carries the pairing messages only (JSON); anything else ends the attempt.
      if (opened.kind === "text") this.pairing.receive(opened.text);
      else this.pairing.receive("");
      return;
    }
    // The two kinds carry what version 2's text and binary WebSocket frames carry: a JSON
    // message, or voice's binary frame (#119). Kinds of a newer peer are ignored.
    if (opened.kind === "text") this.handle?.receive(opened.text);
    else if (opened.kind === "binary") this.handle?.receive(opened.bytes);
  }

  private handshake(frame1: Uint8Array) {
    const link = linkSync();
    let accepted;
    try {
      accepted = link.HubHandshake.accept(this.opts.key.private, frame1);
    } catch (e) {
      return this.refuse(`frame 1: ${(e as Error).message}`);
    }
    const slot =
      accepted.mode === MODE.pair ? (this.opts.pairing?.claim(this.where()) ?? null) : null;
    if (accepted.mode === MODE.pair && !slot) {
      accepted.free();
      return this.refuse(
        "pair mode: no pairing window is open, or another shrimp holds it",
        this.opts.pairRefusal ?? this.opts.refusal,
      );
    }
    const intro: HubIntro = {
      t: "hub",
      v: PROTOCOL_VERSION,
      hubId: toBase64url(this.opts.hubId),
      name: this.opts.name,
    };
    let established;
    try {
      established = accepted.respond(new TextEncoder().encode(JSON.stringify(intro)));
    } catch (e) {
      slot?.release();
      return this.refuse(`frame 2: ${(e as Error).message}`);
    }
    this.cancelTimer();
    this.link = new SecureLink(established.takeLink());
    const hash = established.hash;
    this.opts.socket.sendBinary(established.frame);
    established.free();
    const s = this.opts.socket;
    const secure = this.link;
    if (slot) {
      this.pairing = slot.start({
        hash,
        where: this.where(),
        send: (m) => {
          if (!this.done) s.sendBinary(secure.sealText(JSON.stringify(m)));
        },
        close: () => {
          if (this.done) return;
          this.done = true;
          s.close(4000, "");
        },
      });
      return;
    }
    const deviceLink: DeviceLink = {
      send: (text) => {
        if (!this.done) s.sendBinary(secure.sealText(text));
      },
      sendBinary: (bytes) => {
        if (!this.done) s.sendBinary(secure.sealBinary(bytes));
      },
      close: (code, reason) => {
        this.done = true;
        s.close(code, reason);
      },
      ...(s.remote ? { remote: s.remote } : {}),
      ...(s.lan ? { lan: true } : {}),
      ...(s.proxied ? { proxied: true } : {}),
      secure: { hash },
    };
    this.handle = this.opts.hub.connect(deviceLink);
  }

  /** The socket closed (`how`: its close code, for the log). */
  closed(how?: string) {
    this.cancelTimer();
    this.done = true;
    this.handle?.closed(how);
    this.handle = null;
    this.pairing?.closed();
    this.pairing = null;
  }
}
