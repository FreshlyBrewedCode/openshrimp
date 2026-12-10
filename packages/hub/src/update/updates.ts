import {
  compareFirmware,
  encodeImageChunk,
  IMAGE_CHUNK_BYTES,
  toBase64url,
  type UpdateCancel,
  type UpdateOffer,
  type UpdateReason,
  type UpdateState,
} from "@openshrimp/protocol";
import type { Clock, Log } from "../hub.ts";
import type { FirmwareImage } from "./image.ts";

/**
 * Firmware updates over the air, the hub's side (spike #155, ADR 0015, proposed): one update per
 * device at a time, offered over the device's encrypted link, its image sent as binary chunks
 * when the device pulls them, resumed when the device comes back, and followed through the
 * restart until the device says the new image proved itself, or that it rolled back.
 *
 * Transport-free: the hub core hands it a [`UpdatePeer`] per signed-in connection on the
 * encrypted link, and every `update-state` the device sends. The CLI (`openshrimp device update`)
 * starts one through the loopback API (update-api.ts) and follows its events.
 *
 * The owner's rules (the hub's half; the device checks again):
 * - only a paired device on the encrypted link (version 3), and only while it is connected;
 * - only an image that checks out (image.ts), and not the version it runs already;
 * - an older version only with `allowDowngrade` (the offer then says `downgrade: true`).
 */

/** What the hub core gives for one connected device (protocol version 3, signed in, paired). */
export interface UpdatePeer {
  connection: number;
  /** The device's public key: who it is across connections. */
  key: string;
  name: string;
  /** What its `hello` said. */
  firmware: string;
  send(message: UpdateOffer | UpdateCancel): void;
  /** One binary frame inside the link (its binary kind). */
  sendBinary(bytes: Uint8Array): void;
}

export type UpdatePhase =
  | "offered"
  | "sending"
  | "verifying"
  | "restarting"
  | "proven"
  | "rolled-back"
  | "refused"
  | "failed"
  | "cancelled";

export type UpdateEvent =
  | { kind: "offered"; firmware: string; size: number; attempt: number }
  | { kind: "progress"; sent: number; size: number; percent: number }
  | { kind: "away"; at: number }
  | { kind: "resumed"; offset: number }
  | { kind: "verifying" }
  | { kind: "restarting"; seconds: number }
  | { kind: "back"; firmware: string }
  | { kind: "proven"; firmware: string; seconds: number }
  | { kind: "rolled-back"; firmware: string; reason?: UpdateReason }
  | { kind: "refused"; reason: UpdateReason | "no-answer"; message: string }
  | { kind: "failed"; reason: UpdateReason | "no-answer" | "gone"; message: string }
  | { kind: "cancelled" };

export type NumberedUpdateEvent = UpdateEvent & { n: number };

/** No `update-state` for an offer within this long: the firmware does not know updates. */
export const ANSWER_MS = 20_000;
/** A device away during a transfer this long: the update fails (it may be off). */
export const AWAY_MS = 10 * 60_000;
/** After `done`, the device must be back and say `proven` or `rolled-back` within this long. */
export const PROOF_MS = 4 * 60_000;
/** A transfer that starts again from byte 0 (the device restarted) at most this often. */
export const MAX_ATTEMPTS = 3;
/** Progress events every this many percent. */
const PROGRESS_STEP = 5;

const REASONS: Partial<Record<UpdateReason | "no-answer" | "gone", string>> = {
  busy: "the device is busy with another update",
  pending: "the device's own image has not proven itself yet (it restarted moments ago?)",
  version: "the device refuses an older version (use --allow-downgrade, if you mean it)",
  same: "the device runs this version already",
  size: "the image does not fit the device's free slot",
  battery: "the battery is too low to start (plug the device in)",
  slot: "the device has no second app slot: it needs the one-time USB flash with the new partition table",
  header: "the device does not accept this image's header (another chip, or not ShrimpOS)",
  manifest: "the device could not read the manifest",
  signature:
    "the device does not trust the key that signed it (add the owner key over USB: firmware-key add), or the signature does not verify",
  unsigned:
    "the image is unsigned and the device is not in developer mode (sign it: openshrimp firmware sign, or device update signs it with the owner key)",
  board: "the image is for another board or chip",
  layout: "the image expects another partition layout (a USB flash first)",
  epoch: "the image is below the device's security floor: it will never take it",
  replaces: "the image cannot replace the version the device runs (it needs a newer one first)",
  approval: "the image needs a yes on the device's panel (not built yet)",
  write: "writing the flash failed",
  hash: "the image arrived damaged (its SHA-256 did not match)",
  image: "ESP-IDF did not accept the image",
  cancelled: "cancelled",
  link: "the link dropped and the device gave up",
  timeout: "it did not reach the hub within its time",
  reset: "it restarted before it proved itself",
  "no-answer":
    "the device did not answer the offer: its firmware may be older than updates over the air (flash it once by USB)",
  gone: "the device did not come back",
};
export const reasonText = (r: string): string => REASONS[r as UpdateReason] ?? r;

class Session {
  phase: UpdatePhase = "offered";
  readonly events: NumberedUpdateEvent[] = [];
  private waiters: (() => void)[] = [];
  peer: UpdatePeer | null;
  /** Bytes sent on the current connection (a chunk goes at most once per connection). */
  sentTo = 0;
  /** The highest offset the device has asked from: what it has. */
  have = 0;
  attempt = 1;
  lastPercent = -PROGRESS_STEP;
  startedAt: number;
  doneAt = 0;
  cancelTimer: () => void = () => {};

  constructor(
    readonly id: number,
    readonly key: string,
    readonly name: string,
    readonly image: FirmwareImage,
    readonly from: string,
    readonly downgrade: boolean,
    /** The image's signed manifest (256 bytes): it goes with every offer. */
    readonly manifest: Uint8Array,
    peer: UpdatePeer,
    now: number,
  ) {
    this.peer = peer;
    this.startedAt = now;
  }

  get over(): boolean {
    return ["proven", "rolled-back", "refused", "failed", "cancelled"].includes(this.phase);
  }

  report(e: UpdateEvent) {
    this.events.push({ ...e, n: this.events.length + 1 });
    for (const w of this.waiters.splice(0)) w();
  }

  async since(after: number, waitMs: number): Promise<NumberedUpdateEvent[]> {
    const ready = () => this.events.filter((e) => e.n > after);
    if (ready().length || this.over || waitMs <= 0) return ready();
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, waitMs);
      this.waiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
    return ready();
  }

  offer(): UpdateOffer {
    return {
      t: "update",
      id: this.id,
      manifest: toBase64url(this.manifest),
      chunk: IMAGE_CHUNK_BYTES,
      origin: "owner",
      ...(this.downgrade ? { downgrade: true as const } : {}),
    };
  }
}

export type StartResult = { ok: true; id: number } | { ok: false; error: string; status: number };

export class Updates {
  private peers = new Map<number, UpdatePeer>();
  private byKey = new Map<string, Session>();
  private byId = new Map<number, Session>();
  private nextId: number;

  constructor(
    private readonly clock: Clock,
    private readonly log: Log,
    /** The first offer's id (tests fix it; the hub starts somewhere random). */
    firstId = 1 + Math.floor(Math.random() * 0x7fff_ffff),
  ) {
    this.nextId = firstId;
  }

  /** Connected devices that can take an update, by name. */
  peerByName(name: string): UpdatePeer | null {
    for (const p of this.peers.values()) if (p.name === name) return p;
    return null;
  }

  session(id: number): Session | undefined {
    return this.byId.get(id);
  }

  /** Start an update of the device named `name` (the CLI). */
  start(
    name: string,
    image: FirmwareImage,
    manifest: Uint8Array,
    o: { allowDowngrade?: boolean } = {},
  ): StartResult {
    const peer = this.peerByName(name);
    if (!peer)
      return {
        ok: false,
        status: 409,
        error: `${name} is not connected on the encrypted link (protocol version 3); updates go to a paired, connected device only`,
      };
    const running = this.byKey.get(peer.key);
    if (running && !running.over)
      return {
        ok: false,
        status: 409,
        error: `${name} is being updated already (${running.phase})`,
      };
    if (image.version === peer.firmware)
      return { ok: false, status: 409, error: `${name} runs ${image.version} already` };
    const cmp = compareFirmware(image.version, peer.firmware);
    if (cmp === null && !o.allowDowngrade)
      return {
        ok: false,
        status: 409,
        error: `${name} says it runs "${peer.firmware}", which is not a version to compare with; --allow-downgrade sends it anyway`,
      };
    if (cmp === -1 && !o.allowDowngrade)
      return {
        ok: false,
        status: 409,
        error: `${image.version} is older than ${peer.firmware} on ${name}; --allow-downgrade if you mean it`,
      };
    const id = this.nextId++ >>> 0 || 1;
    const s = new Session(
      id,
      peer.key,
      name,
      image,
      peer.firmware,
      o.allowDowngrade === true && cmp !== 1,
      manifest,
      peer,
      this.clock.now(),
    );
    this.byKey.set(peer.key, s);
    this.byId.set(id, s);
    this.log(
      `update #${id}: offering ${image.version} (${image.size} bytes) to ${name}, which runs ${peer.firmware}`,
    );
    this.offer(s);
    return { ok: true, id };
  }

  cancel(id: number): boolean {
    const s = this.byId.get(id);
    if (!s || s.over) return false;
    if (s.phase === "restarting") return false; // too late: the slot is chosen
    s.peer?.send({ t: "update-cancel", id });
    this.end(s, "cancelled", { kind: "cancelled" });
    return true;
  }

  // ---------- the hub core's side ----------

  /** A device signed in on the encrypted link. */
  connected(peer: UpdatePeer) {
    this.peers.set(peer.connection, peer);
    const s = this.byKey.get(peer.key);
    if (!s || s.over) return;
    s.peer = peer;
    s.sentTo = 0;
    s.cancelTimer();
    if (s.phase === "restarting") {
      s.report({ kind: "back", firmware: peer.firmware });
      // It reports `proven` or `rolled-back` itself; the proof timer runs on.
      this.waitProof(s);
      return;
    }
    // Back during the transfer: offer again with the same id; the device resumes from what it
    // has (the same boot), or starts at 0 (it restarted).
    this.log(`update #${s.id}: ${s.name} is back (firmware ${peer.firmware}): offering again`);
    this.offer(s);
  }

  disconnected(connection: number) {
    const peer = this.peers.get(connection);
    this.peers.delete(connection);
    if (!peer) return;
    const s = this.byKey.get(peer.key);
    if (!s || s.over || s.peer !== peer) return;
    s.peer = null;
    if (s.phase === "restarting") return;
    s.cancelTimer();
    s.report({ kind: "away", at: s.have });
    s.cancelTimer = this.clock.later(AWAY_MS, () =>
      this.end(s, "failed", { kind: "failed", reason: "gone", message: reasonText("gone") }),
    );
  }

  /** An `update-state` from a connected device. */
  state(connection: number, m: UpdateState) {
    const peer = this.peers.get(connection);
    if (!peer) return;
    const s = this.byKey.get(peer.key);
    if (m.state === "proven" || m.state === "rolled-back") {
      // A new boot reports what became of the last update (also with no session: logged).
      if (!s || s.over) {
        this.log(
          `device ${peer.name}: ${m.state === "proven" ? `runs ${m.firmware ?? peer.firmware}, proven` : `rolled back from ${m.firmware ?? "?"}`} (no update of this hub's waits for it)`,
        );
        return;
      }
      const seconds = Math.round((this.clock.now() - s.doneAt) / 1000);
      if (m.state === "proven" && (m.firmware ?? peer.firmware) === s.image.version)
        return this.end(s, "proven", { kind: "proven", firmware: s.image.version, seconds });
      return this.end(s, "rolled-back", {
        kind: "rolled-back",
        firmware: m.firmware ?? s.image.version,
        ...(m.reason ? { reason: m.reason } : {}),
      });
    }
    if (!s || s.over || m.id !== s.id || s.peer !== peer) return;
    s.cancelTimer();
    switch (m.state) {
      case "pull":
        return this.pull(s, m.offset ?? 0, m.credit ?? 1);
      case "verifying":
        s.phase = "verifying";
        s.report({ kind: "verifying" });
        return;
      case "done": {
        s.phase = "restarting";
        s.doneAt = this.clock.now();
        s.report({
          kind: "restarting",
          seconds: Math.round((s.doneAt - s.startedAt) / 1000),
        });
        this.log(
          `update #${s.id}: ${s.name} has the image (${s.image.size} bytes in ${Math.round((s.doneAt - s.startedAt) / 1000)} s); it restarts into ${s.image.version}`,
        );
        this.waitProof(s);
        return;
      }
      case "refused":
        return this.end(s, "refused", {
          kind: "refused",
          reason: m.reason ?? "busy",
          message: reasonText(m.reason ?? "busy"),
        });
      case "failed":
        return this.end(s, "failed", {
          kind: "failed",
          reason: m.reason ?? "write",
          message: reasonText(m.reason ?? "write"),
        });
    }
  }

  // ---------- inside ----------

  private offer(s: Session) {
    s.phase = "offered";
    s.report({
      kind: "offered",
      firmware: s.image.version,
      size: s.image.size,
      attempt: s.attempt,
    });
    s.peer?.send(s.offer());
    s.cancelTimer = this.clock.later(ANSWER_MS, () => {
      if (s.phase === "offered")
        this.end(s, "failed", {
          kind: "failed",
          reason: "no-answer",
          message: reasonText("no-answer"),
        });
    });
  }

  private pull(s: Session, offset: number, credit: number) {
    if (!s.peer) return;
    const size = s.image.size;
    if (offset > size) return;
    if (s.phase === "offered") {
      // The first pull of this offer on this connection: from 0 is a fresh start (the device
      // restarted since: another attempt), from further on is a resume.
      if (offset === 0 && s.have > 0) {
        s.attempt++;
        if (s.attempt > MAX_ATTEMPTS) {
          s.peer.send({ t: "update-cancel", id: s.id });
          return this.end(s, "failed", {
            kind: "failed",
            reason: "link",
            message: `the transfer started over ${MAX_ATTEMPTS} times; giving up`,
          });
        }
        s.lastPercent = -PROGRESS_STEP;
      } else if (offset > 0) s.report({ kind: "resumed", offset });
      s.phase = "sending";
    }
    s.have = offset;
    const chunk = IMAGE_CHUNK_BYTES;
    const end = Math.min(size, offset + credit * chunk);
    let at = Math.max(offset, s.sentTo);
    while (at < end) {
      const n = Math.min(chunk, size - at);
      s.peer.sendBinary(encodeImageChunk(s.id, at, s.image.bytes.subarray(at, at + n)));
      at += n;
    }
    s.sentTo = Math.max(s.sentTo, at);
    const percent = Math.floor((offset / size) * 100);
    if (percent >= s.lastPercent + PROGRESS_STEP) {
      s.lastPercent = percent - (percent % PROGRESS_STEP);
      s.report({ kind: "progress", sent: offset, size, percent });
    }
    // Silence after a pull while connected: the device stalled.
    s.cancelTimer = this.clock.later(ANSWER_MS * 3, () => {
      if (s.phase === "sending" && s.peer)
        this.end(s, "failed", {
          kind: "failed",
          reason: "link",
          message: "the device stopped asking for the image",
        });
    });
  }

  private waitProof(s: Session) {
    s.cancelTimer();
    const left = Math.max(0, s.doneAt + PROOF_MS - this.clock.now());
    s.cancelTimer = this.clock.later(left, () =>
      this.end(s, "failed", {
        kind: "failed",
        reason: "gone",
        message: `the device did not say within ${PROOF_MS / 60_000} minutes whether ${s.image.version} proved itself`,
      }),
    );
  }

  private end(s: Session, phase: UpdatePhase, e: UpdateEvent) {
    if (s.over) return;
    s.cancelTimer();
    s.phase = phase;
    s.report(e);
    const what =
      e.kind === "proven"
        ? `${s.name} runs ${e.firmware}, proven ${e.seconds} s after the restart`
        : e.kind === "rolled-back"
          ? `${s.name} rolled back from ${e.firmware}${e.reason ? ` (${reasonText(e.reason)})` : ""}`
          : e.kind === "cancelled"
            ? "cancelled"
            : `${e.kind}: ${"message" in e ? e.message : ""}`;
    this.log(`update #${s.id}: ${what}`);
  }
}
