import { linkSync, MODE, SecureLink } from "@openshrimp/link/bun";
import {
  LIFELINE_VERSION,
  PROTOCOL_VERSION,
  toBase64url,
  type HubIntro,
} from "@openshrimp/protocol";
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
 * core. After `paired` the device closes and comes back in connect mode. `/device?v=3&join`
 * (`socket.join`) asks for the **phone's enrolment window** instead (ADR 0014): a second core
 * that takes only a phone's `join` secret.
 *
 * **The owner role** (ADR 0014): on a connect-mode link the first message decides the role. An
 * `owner-hello` hands the link to the owner role (owner/service.ts), and the hub core lets go of
 * it without a word; anything else stays with the hub core as before.
 */

export const FRAME1_TIMEOUT_MS = 5000;

/** The WebSocket under a version 3 link. */
export interface SecureSocket {
  sendBinary(bytes: Uint8Array): void;
  close(code: number, reason: string): void;
  remote?: string;
  lan?: boolean;
  proxied?: boolean;
  /** It came in on the tailnet listener (tailnet.ts). */
  tailnet?: boolean;
  /**
   * It asked for `/device?v=3&join`: a pair-mode link for the phone's enrolment window (ADR
   * 0014), not a shrimp's. Only routes; proves nothing.
   */
  join?: boolean;
}

/** What the owner role (owner/session.ts) gets for a link whose first message is `owner-hello`. */
export interface OwnerLinkIo {
  /** The handshake hash `h`: the phone's signature binds to it. */
  hash: Uint8Array;
  send(text: string): void;
  close(): void;
  /** For the log. */
  where: string;
}

/** The owner role's side of one link. */
export interface OwnerHandle {
  receive(text: string): void;
  closed(): void;
}

/** Where the owner role lives (owner/service.ts). */
export interface OwnerRole {
  connect(io: OwnerLinkIo): OwnerHandle;
}

export class HubLinkSession {
  private link: SecureLink | null = null;
  private handle: DeviceHandle | null = null;
  private pairing: PairingSessionHandle | null = null;
  private owner: OwnerHandle | null = null;
  /** A text message came on the connect-mode link (it decided the role). */
  private routed = false;
  private hash: Uint8Array | null = null;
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
      /** The phone's enrolment core (`openshrimp device invite`); absent: `?join` is always refused. */
      phonePairing?: Pairing;
      /** The owner role; absent: `owner-hello` reaches the hub core, which refuses it. */
      owner?: OwnerRole;
    },
  ) {
    this.cancelTimer = opts.clock.later(FRAME1_TIMEOUT_MS, () => {
      if (!this.link) this.refuse(`no handshake within ${FRAME1_TIMEOUT_MS / 1000} s`);
    });
  }

  private where(): string {
    const s = this.opts.socket;
    return `${s.tailnet ? "tailnet" : s.lan ? "LAN" : s.proxied ? "through --allow-host" : "loopback"}, from ${s.remote ?? "?"}`;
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
      this.owner?.closed();
      this.owner = null;
      return;
    }
    if (this.pairing) {
      // Pair mode carries the pairing messages only (JSON); anything else ends the attempt.
      if (opened.kind === "text") this.pairing.receive(opened.text);
      else this.pairing.receive("");
      return;
    }
    if (this.owner) {
      if (opened.kind === "text") this.owner.receive(opened.text);
      return;
    }
    // The first message decides the role (ADR 0014): `owner-hello` is a phone's, and the link
    // goes to the owner role (the hub core lets go of it without a word); anything else stays
    // with the hub core, as before.
    if (!this.routed && opened.kind === "text") {
      this.routed = true;
      if (this.opts.owner && peekType(opened.text) === "owner-hello") {
        this.handle?.closed("owner role");
        this.handle = null;
        const s = this.opts.socket;
        const link = this.link!;
        this.owner = this.opts.owner.connect({
          hash: this.hash!,
          where: this.where(),
          send: (text) => {
            if (!this.done) s.sendBinary(link.sealText(text));
          },
          close: () => {
            if (this.done) return;
            this.done = true;
            s.close(4000, "");
          },
        });
        this.owner.receive(opened.text);
        return;
      }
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
    // `?join`: the phone's enrolment window, a core of its own; else a shrimp's window.
    const core = this.opts.socket.join ? this.opts.phonePairing : this.opts.pairing;
    const slot = accepted.mode === MODE.pair ? (core?.claim(this.where()) ?? null) : null;
    if (accepted.mode === MODE.pair && !slot) {
      accepted.free();
      return this.refuse(
        this.opts.socket.join
          ? "pair mode (a phone): no enrolment is open (openshrimp device invite), or another phone holds it"
          : "pair mode: no pairing window is open, or another shrimp holds it",
        this.opts.pairRefusal ?? this.opts.refusal,
      );
    }
    if (accepted.mode !== MODE.pair && this.opts.socket.join) {
      accepted.free();
      return this.refuse("?join asks for pair mode");
    }
    const intro: HubIntro = {
      t: "hub",
      v: PROTOCOL_VERSION,
      hubId: toBase64url(this.opts.hubId),
      name: this.opts.name,
      // This hub serves N and N−1 and keeps the lifeline for any other version, and reads
      // `hello`'s `image` and `order` (packages/protocol `lifeline.ts`).
      lifeline: LIFELINE_VERSION,
      speaker: true,
      gridPatches: true,
      rowEdits: true,
      networks: true,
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
    this.hash = hash;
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
      // The link's binary kind: firmware image chunks (ADR 0015).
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
      ...(s.tailnet ? { tailnet: true } : {}),
      secure: { hash, speaker: intro.speaker, rowEdits: intro.rowEdits, networks: intro.networks },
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
    this.owner?.closed();
    this.owner = null;
  }
}

/** The `t` of a JSON message, if it has one. */
function peekType(text: string): unknown {
  try {
    return (JSON.parse(text) as { t?: unknown } | null)?.t;
  } catch {
    return undefined;
  }
}
