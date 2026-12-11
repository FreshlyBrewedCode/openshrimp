import { createHash } from "node:crypto";
import {
  BOARD_C6,
  CHIP_C6,
  decodeImageChunk,
  fromBase64url,
  IMAGE_PULL_CREDIT,
  LAYOUT_OTA_7M,
  readManifest,
  type FirmwareManifest,
  type UpdateOffer,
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
 * after a dropped link (the same boot) and starts again at 0 after a restart.
 *
 * The board's own receiver is the next task (epic #174); its rules are tested in the core
 * (`crates/shrimp-core/src/update/tests.rs`). This one is a test double, not a second authority.
 */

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

type Send = (m: UpdateState) => void;

interface Receiving {
  id: number;
  manifest: FirmwareManifest;
  manifestB64: string;
  bytes: Uint8Array;
  written: number;
  sincePull: number;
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
  done: { manifest: FirmwareManifest } | null = null;
  /** After a restart into a new image: the report to send once connected. */
  report: UpdateState | null = null;
  /** Every refusal or failure it said, for tests. */
  readonly said: UpdateState[] = [];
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
      this.said.push(m);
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
  }

  /**
   * A restart: what was being received is gone. After `done`, the new image boots and proves
   * itself (or not, as `next` says); its report waits for the next connection.
   */
  restart() {
    this.send = () => {};
    this.receiving = null;
    if (!this.done) return;
    const m = this.done.manifest;
    const image = hex(m.sha256);
    this.done = null;
    if (this.next === "proven") {
      this.running = { order: m.order, sha256: image };
      this.floor = Math.max(this.floor, m.floor);
      this.report = { t: "update-state", state: "proven", image };
    } else this.report = { t: "update-state", state: "rolled-back", image, reason: this.next };
  }

  offer(o: UpdateOffer) {
    const r = this.receiving;
    if (r) {
      if (r.id !== o.id || r.manifestB64 !== o.manifest)
        return this.send({ t: "update-state", id: o.id, state: "refused", reason: "busy" });
      r.sincePull = 0;
      return this.pull(r);
    }
    const bytes = fromBase64url(o.manifest);
    const checked = bytes ? this.check(bytes, o.origin) : "manifest";
    if (typeof checked === "string")
      return this.send({ t: "update-state", id: o.id, state: "refused", reason: checked });
    this.receiving = {
      id: o.id,
      manifest: checked,
      manifestB64: o.manifest,
      bytes: new Uint8Array(checked.size),
      written: 0,
      sincePull: 0,
    };
    this.pull(this.receiving);
  }

  cancel(id: number) {
    if (this.receiving?.id !== id) return;
    this.receiving = null;
    this.send({ t: "update-state", id, state: "failed", reason: "cancelled" });
  }

  /** One binary frame from the hub. */
  chunk(frame: Uint8Array) {
    const r = this.receiving;
    const c = decodeImageChunk(frame);
    if (!r || !c || c.id !== r.id || c.offset < r.written) return;
    if (c.offset > r.written) {
      r.sincePull = 0;
      return this.pull(r);
    }
    if (c.data.length === 0 || c.data.length > 4096 || r.written + c.data.length > r.bytes.length)
      return this.fail(r, "size");
    r.bytes.set(c.data, r.written);
    r.written += c.data.length;
    if (r.written === r.bytes.length) {
      this.send({ t: "update-state", id: r.id, state: "verifying" });
      if (createHash("sha256").update(r.bytes).digest("hex") !== hex(r.manifest.sha256))
        return this.fail(r, "hash");
      this.receiving = null;
      this.done = { manifest: r.manifest };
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
    this.receiving = null;
    this.send({ t: "update-state", id: r.id, state: "failed", reason });
  }

  /** `check_offer` (the core's order), for an offer from its own hub. */
  private check(bytes: Uint8Array, origin: UpdateOffer["origin"]): FirmwareManifest | UpdateReason {
    const read = readManifest(bytes);
    if (!read.ok) return "manifest";
    const m = read.manifest;
    const signedBy = (k: Uint8Array) =>
      hex(keyIdOf(k)) === hex(m.keyId) && verifyManifest(bytes, k);
    if (!this.release.some(signedBy) && !(this.hubKey && signedBy(this.hubKey))) return "signature";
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
    return m;
  }
}
