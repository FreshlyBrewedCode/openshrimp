import { createHash } from "node:crypto";
import {
  BOARD_C6,
  CHIP_C6,
  decodeImageChunk,
  fromBase64url,
  IMAGE_PULL_CREDIT,
  LAYOUT_OTA_7M,
  readManifest,
  toBase64url,
  updateOrigin,
  type FirmwareManifest,
  type FirmwareTrust,
  type UpdateOffer,
  type UpdateOrigin,
  type UpdateReason,
  type UpdateState,
} from "@openshrimp/protocol";
import { SLOT_BYTES } from "./image.ts";
import { keyIdOf, verifyManifest } from "./manifest.ts";

/**
 * A shrimp's update receiver for tests (ADR 0015): what `shrimp_core::update` does on the board,
 * written again in TypeScript over the same wire format, so `device update` runs end to end
 * against a hub with no board. It checks the offer in the core's order (the signature against
 * the keys it trusts, the board, the chip, the slot, the layout, the floor, the size, that what
 * runs proved itself, the same image, what it may replace, the power rule, then the policy for
 * its own hub), pulls 8 chunks and again after every 4 written, hashes as it writes, continues
 * after a dropped link (the same boot) and starts again at 0 after a restart. Like the core, it
 * ends a transfer on a gap (`gap`) or after 10 minutes of quiet (`idle`), lets another offer of
 * its own hub take the place of a transfer whose link dropped, and raises its floor only from a
 * release.
 *
 * The board's own receiver is the next task (epic #174); its rules are tested in the core
 * (`crates/shrimp-core/src/update/tests.rs`). This one is a test double, not a second authority:
 * it plays the core's recorded exchange (`crates/shrimp-core/src/update/exchange.json`) and must
 * say what the core said (fake-receiver.test.ts).
 *
 * Trusting the hub's firmware key (`shrimp_core::update::trust`) is played the same way and
 * tied to the core the same way: it plays the core's recorded trust exchange
 * (`crates/shrimp-core/src/update/trust-exchange.json`) and must end every step as the core did
 * (fake-receiver.test.ts). A `firmware-key` opens the question ({@link FakeReceiver.question}),
 * and only a press ({@link FakeReceiver.press}) answers it; a No holds until a restart or a
 * pairing; "Forget hub" ({@link FakeReceiver.forgetHub}) drops the key.
 */

/** The core's `IDLE_MS`. */
export const IDLE_MS = 10 * 60_000;

export interface FakeReceiverOptions {
  /** The keys it trusts: the release keys, and its own hub's firmware key (after the Yes). */
  release?: Uint8Array[];
  hubKey?: Uint8Array | null;
  board?: string;
  chip?: number;
  layout?: string;
  floor?: number;
  /** What runs: its order, and its SHA-256 (hex). */
  running?: { order: number; sha256: string };
  /** The free slot (0: the factory layout, no second slot). */
  slot?: number;
  /** What runs has proved itself. */
  proven?: boolean;
  usb?: boolean;
  battery?: number;
  /** What the new image does after the restart: proves itself, or goes back. */
  next?: "proven" | "timeout" | "reset";
}

type Send = (m: UpdateState | FirmwareTrust) => void;

interface Receiving {
  id: number;
  manifest: FirmwareManifest;
  manifestB64: string;
  bytes: Uint8Array;
  written: number;
  sincePull: number;
  signer: "release" | "hub";
  /** The link dropped since this offer's last traffic. */
  linkLost: boolean;
  /** Something of this offer came since the last tick. */
  heard: boolean;
  quietSince: number | null;
  phase: "receiving" | "done" | "over";
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export class FakeReceiver {
  board: string;
  chip: number;
  layout: string;
  floor: number;
  running: { order: number; sha256: string };
  slot: number;
  proven: boolean;
  usb: boolean;
  battery: number;
  release: Uint8Array[];
  hubKey: Uint8Array | null;
  next: "proven" | "timeout" | "reset";
  /** The update under way (in memory: a restart loses it). */
  receiving: Receiving | null = null;
  /** Written, checked, the slot chosen: restart into it. */
  done: { manifest: FirmwareManifest; id: number; signer: "release" | "hub" } | null = null;
  /** After a restart into a new image: the report to send once connected. */
  report: UpdateState | null = null;
  /** Everything it said about updates, for tests. */
  readonly said: UpdateState[] = [];
  /** What it said about the hub's firmware key, for tests. */
  readonly trustSaid: FirmwareTrust[] = [];
  /**
   * The panel's question about the hub's firmware key (`shrimp_core::update::trust`): the key
   * offered, and whether it differs from the one kept. Answered only by {@link press}.
   */
  question: { key: string; changed: boolean } | null = null;
  /** The person said No this boot: the hub is not asked again until a restart or a pairing. */
  declined = false;
  /** A hub is pinned (false after "Forget hub", until a pairing). */
  pinned = true;
  private send: Send = () => {};

  constructor(o: FakeReceiverOptions = {}) {
    this.board = o.board ?? BOARD_C6;
    this.chip = o.chip ?? CHIP_C6;
    this.layout = o.layout ?? LAYOUT_OTA_7M;
    this.floor = o.floor ?? 0;
    this.running = o.running ?? { order: 0, sha256: "00".repeat(32) };
    this.slot = o.slot ?? SLOT_BYTES;
    this.proven = o.proven ?? true;
    this.usb = o.usb ?? true;
    this.battery = o.battery ?? 100;
    this.release = o.release ?? [];
    this.hubKey = o.hubKey ?? null;
    this.next = o.next ?? "proven";
  }

  /** Connected and welcomed by its hub: from now on it answers there. */
  connected(send: Send) {
    this.send = (m) => {
      if (m.t === "firmware-trust") this.trustSaid.push(m);
      else this.said.push(m);
      send(m);
    };
    if (this.report) {
      this.send(this.report);
      this.report = null;
    }
  }

  /** The link dropped (the same boot: what was written stays). */
  disconnected() {
    this.send = () => {};
    if (this.receiving) this.receiving.linkLost = true;
  }

  /** The loop's clock (ms): a transfer that heard nothing for {@link IDLE_MS} ends `idle`. */
  tick(now: number) {
    const r = this.receiving;
    if (!r || r.phase !== "receiving") return;
    if (r.heard || r.quietSince === null) {
      r.heard = false;
      r.quietSince = now;
    } else if (now - r.quietSince >= IDLE_MS) this.fail(r, "idle");
  }

  /**
   * A restart: what was being received is gone. After `done`, the new image boots and proves
   * itself (or not, as `next` says); its report waits for the next connection.
   */
  restart() {
    this.send = () => {};
    this.receiving = null;
    // The trust question and a No live in memory only.
    this.question = null;
    this.declined = false;
    if (!this.done) return;
    const { manifest: m, id, signer } = this.done;
    const image = hex(m.sha256);
    this.done = null;
    if (this.next === "proven") {
      this.running = { order: m.order, sha256: image };
      // Only a release raises the floor.
      if (signer === "release") this.floor = Math.max(this.floor, m.floor);
      this.report = { t: "update-state", id, state: "proven", order: m.order, image };
    } else
      this.report = {
        t: "update-state",
        id,
        state: "rolled-back",
        order: m.order,
        image,
        reason: this.next,
      };
  }

  /**
   * The hub offers its firmware key (the core's `Trust::offer`): `pinned`, its `firmware-key` on
   * the encrypted link to the pinned hub; `pairing`, `paired`'s `fwkey` (the pin is written again,
   * which drops a key kept before); `other`, anywhere else (never heard). A key it keeps already is
   * `trusted` at once; after a No this boot, `declined-earlier` and nothing shows; another key
   * opens the question (worded as a new key when it keeps one); while one is open, the same key is
   * `asking`, another `busy`.
   */
  firmwareKey(key: string, via: "pinned" | "pairing" | "other" = "pinned") {
    if (via === "other") return;
    if (via === "pairing") {
      this.pinned = true;
      this.hubKey = null;
      this.declined = false;
    }
    if (!this.pinned) return;
    const kept = this.hubKey ? toBase64url(this.hubKey) : null;
    if (kept === key) return this.say(key, "trusted");
    if (this.question) return this.say(key, this.question.key === key ? "asking" : "busy");
    if (this.declined) return this.say(key, "declined-earlier");
    this.question = { key, changed: kept !== null };
    this.say(key, "asking");
  }

  /** A press on the panel: Yes keeps the key (in the old one's place); No changes nothing and holds. */
  press(yes: boolean) {
    const q = this.question;
    if (!q) return;
    this.question = null;
    if (yes) this.hubKey = fromBase64url(q.key, 32);
    else this.declined = true;
    this.say(q.key, yes ? "trusted" : "declined");
  }

  /** "Forget hub" or `not-paired`: the key goes with the binding, an open question closes. */
  forgetHub() {
    this.hubKey = null;
    this.question = null;
    this.declined = false;
    this.pinned = false;
  }

  private say(key: string, state: string) {
    this.send({ t: "firmware-trust", key, state });
  }

  /** The core's `on_offer`. */
  offer(o: UpdateOffer) {
    const r = this.receiving;
    if (r?.phase === "done") return;
    if (r?.phase === "receiving") {
      const other = r.id !== o.id || r.manifestB64 !== o.manifest;
      // Another offer from its own hub after the link dropped takes the place (a test double
      // of its own shrimp: every hub it talks to is its own).
      if (!other) {
        r.heard = true;
        r.linkLost = false;
        r.sincePull = 0;
        return this.pull(r);
      }
      if (!r.linkLost)
        return this.send({ t: "update-state", id: o.id, state: "refused", reason: "busy" });
    }
    this.receiving = null;
    const bytes = fromBase64url(o.manifest);
    const checked = bytes ? this.check(bytes, updateOrigin(o.origin)) : "manifest";
    if (typeof checked === "string")
      return this.send({ t: "update-state", id: o.id, state: "refused", reason: checked });
    this.receiving = {
      id: o.id,
      manifest: checked.manifest,
      manifestB64: o.manifest,
      bytes: new Uint8Array(checked.manifest.size),
      written: 0,
      sincePull: 0,
      signer: checked.signer,
      linkLost: false,
      heard: true,
      quietSince: null,
      phase: "receiving",
    };
    this.pull(this.receiving);
  }

  cancel(id: number) {
    const r = this.receiving;
    if (r?.id !== id || r.phase !== "receiving") return;
    this.fail(r, "cancelled");
  }

  /** One binary frame from the hub. */
  chunk(frame: Uint8Array) {
    const r = this.receiving;
    const c = decodeImageChunk(frame);
    if (!r || !c || c.id !== r.id || r.phase !== "receiving" || c.offset < r.written) return;
    r.heard = true;
    r.linkLost = false;
    // The link keeps order: a chunk past the first byte missing means one was dropped.
    if (c.offset > r.written) return this.fail(r, "gap");
    if (c.data.length === 0 || c.data.length > 4096 || r.written + c.data.length > r.bytes.length)
      return this.fail(r, "size");
    r.bytes.set(c.data, r.written);
    r.written += c.data.length;
    if (r.written === r.bytes.length) {
      this.send({ t: "update-state", id: r.id, state: "verifying" });
      if (createHash("sha256").update(r.bytes).digest("hex") !== hex(r.manifest.sha256))
        return this.fail(r, "hash");
      r.phase = "done";
      this.done = { manifest: r.manifest, id: r.id, signer: r.signer };
      return this.send({ t: "update-state", id: r.id, state: "done" });
    }
    if (++r.sincePull >= IMAGE_PULL_CREDIT / 2) {
      r.sincePull = 0;
      this.pull(r);
    }
  }

  private pull(r: Receiving) {
    this.send({
      t: "update-state",
      id: r.id,
      state: "pull",
      offset: r.written,
      credit: IMAGE_PULL_CREDIT,
    });
  }

  private fail(r: Receiving, reason: UpdateReason) {
    r.phase = "over";
    this.send({ t: "update-state", id: r.id, state: "failed", reason });
  }

  /** `check_offer` (the core's order), for an offer from its own hub. */
  private check(
    bytes: Uint8Array,
    origin: UpdateOrigin,
  ): { manifest: FirmwareManifest; signer: "release" | "hub" } | UpdateReason {
    const read = readManifest(bytes);
    if (!read.ok) return "manifest";
    const m = read.manifest;
    const signedBy = (k: Uint8Array) =>
      hex(keyIdOf(k)) === hex(m.keyId) && verifyManifest(bytes, k);
    const signer = this.release.some(signedBy)
      ? "release"
      : this.hubKey && signedBy(this.hubKey)
        ? "hub"
        : null;
    if (!signer) return "signature";
    if (m.name !== "shrimp-firmware" || m.floor > m.order) return "manifest";
    if (m.board !== this.board) return "board";
    if (m.chip !== this.chip) return "chip";
    if (this.slot === 0) return "slot";
    if (m.layout !== this.layout) return "layout";
    if (m.order < this.floor) return "floor";
    if (m.size <= 288 || m.size > this.slot) return "size";
    if (!this.proven) return "pending";
    if (hex(m.sha256) === this.running.sha256) return "same";
    if (this.running.order < m.minOrder) return "replaces";
    if (!this.usb && this.battery <= 50) return "battery";
    // The policy on its own hub: newer installs when the owner asked (`owner` or `approved`);
    // older or sideways only by the owner's command; not yet approved asks on the panel.
    if (m.order < this.running.order && origin !== "owner") return "downgrade";
    if (m.order === this.running.order && origin !== "owner") return "sideways";
    if (origin === "auto") return "approval";
    return { manifest: m, signer };
  }
}
