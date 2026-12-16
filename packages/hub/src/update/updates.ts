import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  encodeImageChunk,
  IMAGE_CHUNK_BYTES,
  IMAGE_PULL_CREDIT,
  knownReason,
  readManifest,
  toBase64url,
  type FirmwareKeyOffer,
  type FirmwareManifest,
  type FirmwareTrust,
  type LifelineImage,
  type UpdateCancel,
  type UpdateRequest,
  type UpdateOffer,
  type UpdateReason,
  type UpdateState,
} from "@openshrimp/protocol";
import { printable } from "../device-auth.ts";
import type { Clock, Log } from "../hub.ts";
import type { HubFirmware } from "./hub-firmware.ts";
import { lifelineImage, understood } from "./hub-firmware.ts";
import type { FirmwareImage } from "./image.ts";
import { FirmwareTrustAsks, memoryTrust, type AskResult, type TrustRecords } from "./trust.ts";

/**
 * Firmware updates over the air, the hub's side (ADR 0015; rebuilt from spike #155): one update
 * per device at a time, offered over the device's encrypted link, its image sent as binary
 * chunks when the device pulls them, offered again when the device comes back, and followed
 * through the restart until the device says the new image proved itself, or that it rolled back.
 *
 * Transport-free: the hub core hands it an [`UpdatePeer`] per signed-in connection on the
 * encrypted link (never on version 2), and every `update-state` the device sends. The CLI
 * (`openshrimp device update`) starts one through the loopback API (update-api.ts) and follows
 * its events.
 *
 * The hub's half of the owner's rules (the device checks everything again, and is the authority):
 * - only a paired device on the encrypted link, and only while it is connected;
 * - only an image whose manifest the hub checked (signed by a release key or its own key);
 * - not the image the device runs, and an older order only with `allowDowngrade`.
 */

/** What the hub core gives for one connected device (protocol version 3, signed in, paired). */
export interface UpdatePeer {
  connection: number;
  /** The device's public key: who it is across connections. */
  key: string;
  name: string;
  /** A known ShrimpOS model from hello.device, for selecting a system update. */
  board?: string;
  /** What its `hello` said (for words only: images carry no version). */
  firmware: string;
  /**
   * The running image's SHA-256 (hex) and order, when its `hello` said them (a hub that
   * announced the lifeline hears them; older firmware says neither).
   */
  image?: string;
  order?: number;
  /** The protocol version its `hello` said. */
  protocol?: number;
  /** On the lifeline: another protocol version, firmware updates only. */
  lifeline?: boolean;
  send(message: UpdateOffer | UpdateCancel | FirmwareKeyOffer): void;
  /** One binary frame inside the link (its binary kind). */
  sendBinary(bytes: Uint8Array): void;
}

/** What the hub knows a device runs: the manifest of the last image the device proved here. */
export interface Installed {
  order: number;
  /** SHA-256, hex. */
  sha256: string;
  /** The release ("0.3.0"); empty for an image flashed by cable. */
  version: string;
}

/** The release a `hello`'s `firmware` names (`0.3.0+5c25cc2`, the core's `firmware_text`). */
export const releaseOf = (firmware: string): string => {
  const plus = firmware.lastIndexOf("+");
  return plus > 0 ? firmware.slice(0, plus) : "";
};

/**
 * How a shrimp's firmware is shown (ADR 0015, 5.5): "OpenShrimp 0.3.0 · firmware 5c25cc2", the
 * release and the image's short hash; "firmware 5c25cc2" for an image flashed by cable. Without
 * the image's hash (firmware from before it said it), its own words.
 */
export function firmwareLine(o: { version?: string; sha256?: string; firmware?: string }): string {
  if (!o.sha256) return o.firmware ? `firmware "${printable(o.firmware)}"` : "firmware unknown";
  const release = printable(o.version || (o.firmware ? releaseOf(o.firmware) : ""));
  const hash = `firmware ${shortHash(o.sha256)}`;
  return release ? `OpenShrimp ${release} · ${hash}` : hash;
}

/**
 * Per device (by key): what it runs, as far as this hub knows. A device whose image was flashed
 * by cable, or that has never been updated by this hub, is unknown, and counts as order 0, as
 * the device counts itself (ADR 0015, 3).
 *
 * Firmware that says its running image in `hello` (`image`, `order`) keeps it current at every
 * sign-in; for older firmware this record is how the hub sees a downgrade before it offers one.
 * The device decides in the end.
 */
export interface InstalledRecords {
  get(key: string): Installed | null;
  set(key: string, installed: Installed): void;
}

export function memoryRecords(): InstalledRecords {
  const m = new Map<string, Installed>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) };
}

/** The records in a JSON file (`<data dir>/firmware.json`), written whole on every change. */
export function fileRecords(path: string): InstalledRecords {
  let all: Record<string, Installed> = {};
  if (existsSync(path)) {
    try {
      all = JSON.parse(readFileSync(path, "utf8")) as Record<string, Installed>;
    } catch {
      all = {};
    }
  }
  return {
    get: (k) => all[k] ?? null,
    set: (k, v) => {
      all = { ...all, [k]: v };
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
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

/** The hub's own reasons, next to the device's. */
export type HubReason = "no-answer" | "gone" | "stalled" | "restarts" | "unconfirmed";

/** A reason as the device said it: one of this hub's names, or a newer device's (kept as text). */
export type DeviceReason = UpdateReason | (string & {});

export type UpdateEvent =
  /** `ask`: offered with `origin` `auto`, the shrimp asks "Update?" on its screen first. */
  | { kind: "offered"; version: string; size: number; again: boolean; ask?: boolean }
  /** The person said Update on the shrimp below its power rule: it waits for the cable (a `pull`
   * of no chunks, `credit` 0). */
  | { kind: "approved" }
  /** The device restarted mid-transfer: the image goes over again from byte 0. */
  | { kind: "from-start"; attempt: number }
  | { kind: "progress"; sent: number; size: number; percent: number }
  | { kind: "away"; at: number }
  | { kind: "resumed"; offset: number }
  | { kind: "verifying" }
  /** `seconds` from the first offer, `retries` (offers again after the device went away or
   * missed a chunk) included in them. */
  | { kind: "restarting"; seconds: number; retries: number }
  | { kind: "back" }
  | { kind: "proven"; version: string; image: string; seconds: number }
  | { kind: "rolled-back"; version: string; reason?: DeviceReason }
  | { kind: "refused"; reason: DeviceReason; message: string }
  | { kind: "failed"; reason: DeviceReason | HubReason; message: string }
  | { kind: "cancelled" };

export type NumberedUpdateEvent = UpdateEvent & { n: number };

/** No `update-state` for an offer within this long: the firmware does not know updates. */
export const ANSWER_MS = 20_000;
/**
 * An offer the shrimp asks about on its screen ("Update?", design round 10; `--ask`): its answer
 * may take this long (the question waits for a calm, quiet shrimp). Only for a shrimp whose
 * `hello` says its image (firmware that knows updates; any of it answers an `auto` offer, at
 * least with `refused` `approval`) and for the lab's simulator (firmware `lab…`, which asks too
 * and answers Update with `slot`); older firmware gets {@link ANSWER_MS}.
 */
export const ASK_MS = 24 * 60 * 60_000;

/** Why an offer the shrimp asked about ended unanswered after {@link ASK_MS} (`no-answer`). */
export const ASK_ENDED = {
  unanswered: `nobody answered "Update?" on it within a day`,
  unplugged:
    "the person said Update on it, but it was not plugged in within a day (its battery was at 50 % or below)",
} as const;
/** No pull for this long while connected and sending: the device stalled. */
export const STALL_MS = 60_000;
/** A device away during a transfer this long: the update fails (it may be off). */
export const AWAY_MS = 10 * 60_000;
/** After `done`, the device must be back and say `proven` or `rolled-back` within this long. */
export const PROOF_WAIT_MS = 4 * 60_000;
/** A transfer that starts again from byte 0 (the device restarted) at most this often. */
export const MAX_ATTEMPTS = 3;
/**
 * What a shrimp's screen says when the hub turns its Yes to going back down (`error` `update`):
 * one line under the headline, so at most {@link REFUSED_CHARS} characters each.
 */
export const REFUSED = {
  onlyNewer: "Only for newer shrimps",
  notPaired: "Not paired",
  none: "The hub offers none",
  notConnected: "Not connected",
  underWay: "Being updated already",
  tooSoon: "Asked a moment ago",
  gone: "Image gone from hub",
  untrusted: "Hub's key not trusted",
  unreadable: "Image does not read",
  notOffered: "Hub can't offer it",
  simulator: "Not for a simulator",
} as const;

/** The core's `lifeline::WORDS_CHARS`: what fits on the line (the tests check both). */
export const REFUSED_CHARS = 24;

/** A shrimp asks for the hub's firmware (`update-request`) at most once in this long. */
export const REQUEST_MS = 10_000;
/** Progress events every this many percent. */
const PROGRESS_STEP = 5;

/** Each reason in plain words, for the owner: what happened, and what to do. */
const REASONS: Record<UpdateReason | HubReason, string> = {
  busy: "it is busy with another update",
  pending:
    "its own firmware has not proved itself yet (it restarted moments ago); try again in two minutes",
  same: "it runs this image already",
  size: "the image does not fit its free slot",
  battery: "its battery is at 50 % or below; plug it in",
  slot: "it has no second slot for firmware: it needs the one-time USB flash with the two-slot layout",
  header: "the image's first bytes are not ShrimpOS for its chip",
  manifest: "it could not read the manifest",
  signature:
    "it does not trust the key that signed the image (it trusts the release keys, and this hub's firmware key once you said Yes to it on the shrimp)",
  board: "the image is for another board",
  chip: "the image is for another chip",
  layout: "the image expects another partition layout (a USB flash first)",
  floor: "the image is below its floor: an image it ran raised the floor, and it never goes below",
  replaces: "the image cannot replace the firmware it runs (it needs a newer one first)",
  downgrade: "the image is older than what it runs, and only your own command may downgrade",
  sideways:
    "the image is another build of the same order, and only your own command may install it",
  approval:
    "it asked on its screen and the answer was Later (it asks again the next day at the earliest), or its firmware cannot ask yet",
  write: "writing its flash failed",
  hash: "the image arrived damaged (its SHA-256 did not match the manifest)",
  image: "ESP-IDF's own check of the image failed",
  cancelled: "the update was cancelled",
  timeout: "the new firmware did not reach this hub within two minutes",
  reset: "the new firmware restarted before it proved itself",
  gap: "a piece of the image went missing on its way",
  idle: "it heard nothing from this hub for 10 minutes and gave the update up",
  memory:
    "it did not have the memory for the transfer free (nothing was written; its firmware runs on); try again in a minute",
  "no-answer":
    "it did not answer the offer: its firmware is older than updates over the air (flash it once by USB)",
  gone: "it did not come back",
  stalled: "it stopped asking for the image",
  restarts: `the transfer started over ${MAX_ATTEMPTS} times`,
  unconfirmed:
    "it came back after checking the image but never said whether the new firmware runs (look at the shrimp: it shows its firmware)",
};
/** The reason in words; one a newer device said and this hub does not know, as it said it. */
export const reasonText = (r: DeviceReason | HubReason): string => {
  const known = knownReason(r) ?? (r in REASONS ? (r as HubReason) : null);
  return known ? REASONS[known] : `it said "${r}"`;
};

/** The short image hash people see ("firmware 5c25cc2", ADR 0015, 5.5). */
export function shortHash(sha256: string): string {
  return sha256.slice(0, 7);
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

class Session {
  phase: UpdatePhase = "offered";
  readonly events: NumberedUpdateEvent[] = [];
  private waiters: (() => void)[] = [];
  peer: UpdatePeer | null;
  /** Bytes sent on the current connection (a chunk goes at most once per connection). */
  sentTo = 0;
  /** The highest offset the device asked from: what it has. */
  have = 0;
  attempt = 1;
  lastPercent = -PROGRESS_STEP;
  startedAt: number;
  doneAt = 0;
  /** Why the wait for the report fails: the device did not come back, or it came back after
   * `verifying` and never said how it ended. */
  proofWhy: HubReason = "gone";
  cancelTimer: () => void = () => {};
  /** Asked on its screen: the answer is due by then (the first offer + {@link ASK_MS}; a
   * reconnect does not move it). */
  readonly askUntil: number;
  /** The person said Update below the power rule: the shrimp waits for the cable. */
  approved = false;

  constructor(
    readonly id: number,
    readonly key: string,
    readonly name: string,
    readonly image: FirmwareImage,
    readonly manifest: FirmwareManifest,
    /** The signed manifest's bytes: they go with every offer. */
    readonly manifestBytes: Uint8Array,
    peer: UpdatePeer,
    now: number,
    /** Offered with `origin` `auto`: the shrimp asks "Update?" on its screen first. */
    readonly ask = false,
  ) {
    this.peer = peer;
    this.startedAt = now;
    this.askUntil = now + ASK_MS;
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
    // The CLI is the owner's own command for this image (ADR 0015, 2), and so is the owner's
    // Yes on the shrimp to going back to the hub's firmware (`update-request`). With `ask` it is
    // the hub's own offer (`auto`): the shrimp's policy asks on its screen, and its Update is
    // the Yes (its first `pull`), its Later `refused` `approval` (round 10; no new message).
    return {
      t: "update",
      id: this.id,
      manifest: toBase64url(this.manifestBytes),
      origin: this.ask ? "auto" : "owner",
    };
  }
}

export type StartResult = { ok: true; id: number } | { ok: false; error: string; status: number };

/** How an update ended, for the system update's queue (system.ts): its id, the shrimp, the end. */
export interface UpdateEnd {
  id: number;
  name: string;
  key: string;
  event: UpdateEvent;
}

/** What the system update hears: an update that ended, a shrimp that signed in. */
export interface UpdatesHook {
  ended?(e: UpdateEnd): void;
  connected?(peer: UpdatePeer): void;
}

export class Updates {
  private peers = new Map<number, UpdatePeer>();
  private byKey = new Map<string, Session>();
  /** Cancels the device was away for (by key): said when it is back. */
  private undelivered = new Map<string, number>();
  private byId = new Map<number, Session>();
  private nextId: number;
  /** Which shrimps trust this hub's firmware key, and the asks (trust.ts). */
  readonly trust: FirmwareTrustAsks;
  /** The system update's queue hook (system.ts): told of every end and every sign-in. */
  private hooks = new Set<UpdatesHook>();

  constructor(
    private readonly clock: Clock,
    private readonly log: Log,
    readonly records: InstalledRecords = memoryRecords(),
    /** The first offer's id (tests fix it; the hub starts somewhere random). */
    firstId = 1 + Math.floor(Math.random() * 0x7fff_ffff),
    trustRecords: TrustRecords = memoryTrust(),
    /** The hub's own firmware, which a shrimp newer than the hub may go back to (hub-firmware.ts). */
    private readonly hubFirmware: HubFirmware | null = null,
    /** This hub's firmware key id (hex), when it has one: its images need the shrimp's Yes. */
    private readonly hubKeyId: () => string | null = () => null,
  ) {
    this.nextId = firstId;
    this.trust = new FirmwareTrustAsks(clock, log, trustRecords);
  }

  /**
   * The firmware the shrimp with device key `deviceKey` may go back to from the lifeline (one
   * per board): only what it will take. An image signed by this hub's firmware key is listed
   * only when the shrimp trusts that key as the hub knows it; release firmware always (the
   * shrimp checks again, and is the authority).
   */
  lifelineImages(deviceKey: string): LifelineImage[] {
    const hubKey = this.hubKeyId();
    return (this.hubFirmware?.images() ?? [])
      .filter((i) => {
        const keyId = Buffer.from(i.manifest.keyId).toString("hex");
        return keyId !== hubKey || this.trust.trusts(deviceKey, keyId) === "yes";
      })
      .map(lifelineImage);
  }

  /** When each shrimp (by device key) last asked for the hub's firmware. */
  private asked = new Map<string, number>();
  /** Shrimps told "not yet" in the log since their last request that counted: once each. */
  private toldTooSoon = new Set<string>();

  /**
   * A shrimp asks for the hub's firmware (`update-request`): the owner said Yes on its panel to
   * "back to the hub's firmware" (the hub core let only a shrimp on the lifeline, newer than the
   * hub, through). Offered with `origin` `owner` (that Yes is the owner's own command for this
   * very image) and as a downgrade if it is one; the shrimp checks the floor and everything
   * else, as for any offer.
   *
   * Cheap before it is costly: an update under way, or a request within {@link REQUEST_MS} of
   * the last, is turned down before the image is read and hashed. Returns null when offered,
   * else why not in a few words for the shrimp's screen.
   */
  request(connection: number, m: UpdateRequest): string | null {
    const peer = this.peers.get(connection);
    if (!peer) return REFUSED.notConnected;
    const name = peer.name;
    const running = this.byKey.get(peer.key);
    if (running && !running.over) return REFUSED.underWay;
    const now = this.clock.now();
    const last = this.asked.get(peer.key);
    if (last !== undefined && now - last < REQUEST_MS) {
      // One line until a request counts again: a shrimp that keeps asking does not flood the log.
      if (!this.toldTooSoon.has(peer.key)) {
        this.toldTooSoon.add(peer.key);
        this.log(
          `device ${name} asks for the hub's firmware again within ${REQUEST_MS / 1000} s: not yet (said once)`,
        );
      }
      return REFUSED.tooSoon;
    }
    this.asked.set(peer.key, now);
    this.toldTooSoon.delete(peer.key);
    const found = this.hubFirmware?.find(m.image) ?? null;
    if (!found) {
      this.log(
        `device ${name} asks for firmware ${shortHash(m.image)}, which this hub does not have to offer`,
      );
      return REFUSED.gone;
    }
    const keyId = Buffer.from(found.manifest.keyId).toString("hex");
    const hubKey = this.hubKeyId();
    if (keyId === hubKey && this.trust.trusts(peer.key, keyId) !== "yes") {
      this.log(
        `device ${name} asks for the hub's firmware, signed by this hub's key (key id ${keyId}), which it does not trust: openshrimp device trust-firmware ${name}`,
      );
      return REFUSED.untrusted;
    }
    const image = found.load();
    if (typeof image === "string") {
      this.log(`device ${name} asks for the hub's firmware, which does not read: ${image}`);
      return REFUSED.unreadable;
    }
    this.log(
      `device ${name} asks for the hub's firmware ${found.manifest.version} (firmware ${shortHash(found.sha256)}): the owner said Yes on its panel`,
    );
    const r = this.start(name, image, found.manifestBytes, {
      allowDowngrade: true,
      hubKeyId: hubKey,
    });
    if (r.ok) return null;
    this.log(`device ${name}: the hub's firmware is not offered: ${r.error}`);
    return REFUSED.notOffered;
  }

  /**
   * The owner asks the shrimp named `name` to trust this hub's firmware key (`openshrimp device
   * trust-firmware`): it must be connected on the encrypted link.
   */
  askTrust(name: string, key: Uint8Array): AskResult {
    const peer = this.peerByName(name);
    if (!peer)
      return {
        ok: false,
        error: `${name} is not connected on the encrypted link; it must be paired and connected now, on protocol version 3`,
      };
    return this.trust.ask(peer, key);
  }

  /** A `firmware-trust` from a connected shrimp. */
  firmwareTrust(connection: number, m: FirmwareTrust) {
    const peer = this.peers.get(connection);
    if (peer) this.trust.answer(peer, m);
  }

  /** Hears every update that ends and every shrimp that signs in; returns how to stop. */
  hook(h: UpdatesHook): () => void {
    this.hooks.add(h);
    return () => void this.hooks.delete(h);
  }

  /** The connected shrimps (on the encrypted link). */
  connectedPeers(): UpdatePeer[] {
    return [...this.peers.values()];
  }

  /** A connected device that can take an update, by name. */
  peerByName(name: string): UpdatePeer | null {
    for (const p of this.peers.values()) if (p.name === name) return p;
    return null;
  }

  session(id: number): Session | undefined {
    return this.byId.get(id);
  }

  /** The update under way for the shrimp named `name` (connected or away), if any. */
  running(name: string): Session | undefined {
    for (const s of this.byKey.values()) if (s.name === name && !s.over) return s;
    return undefined;
  }

  /**
   * How much of the image the shrimp named `name` has, in percent (the phone's "Updating", #270):
   * null before its first chunk and when no update runs for it; 100 once it checks or restarts.
   */
  progress(name: string): number | null {
    const s = this.running(name);
    if (!s) return null;
    if (s.phase === "verifying" || s.phase === "restarting") return 100;
    if (s.phase !== "sending" || s.have <= 0 || s.image.size <= 0) return null;
    return Math.min(99, Math.floor((s.have / s.image.size) * 100));
  }

  /**
   * Start an update of the device named `name` (the CLI). The manifest must have been checked
   * against the image and the keys before (update-api.ts).
   */
  start(
    name: string,
    image: FirmwareImage,
    manifestBytes: Uint8Array,
    o: {
      allowDowngrade?: boolean;
      /** Offer with `origin` `auto`: the shrimp asks "Update?" on its screen first (`--ask`). */
      ask?: boolean;
      /** This hub's firmware key id (hex): an image it signed goes only to a shrimp that said
       * Yes to that key (the shrimp checks again, and is the authority). */
      hubKeyId?: string | null;
    } = {},
  ): StartResult {
    const read = readManifest(manifestBytes);
    if (!read.ok) return { ok: false, status: 400, error: "not a firmware manifest" };
    const m = read.manifest;
    const peer = this.peerByName(name);
    if (!peer)
      return {
        ok: false,
        status: 409,
        error: `${name} is not connected on the encrypted link; updates go to a paired shrimp that is connected now, on protocol version 3`,
      };
    // The hub leads: it never offers firmware newer than it understands (ADR 0015, 5.1).
    const tooNew = understood(m);
    if (tooNew) return { ok: false, status: 409, error: tooNew };
    const keyId = Buffer.from(m.keyId).toString("hex");
    if (o.hubKeyId && keyId === o.hubKeyId) {
      const t = this.trust.trusts(peer.key, keyId);
      if (t !== "yes")
        return {
          ok: false,
          status: 409,
          error:
            t === "other"
              ? `${name} trusts another firmware key of this hub (from before a move or a new key), not this one (key id ${keyId}): run openshrimp device trust-firmware ${name} and say Yes on the shrimp; it signs nothing until then`
              : `${name} does not trust this hub's firmware key (key id ${keyId}) yet: run openshrimp device trust-firmware ${name} and say Yes on the shrimp (release firmware needs no Yes)`,
        };
    }
    const running = this.byKey.get(peer.key);
    if (running && !running.over)
      return {
        ok: false,
        status: 409,
        error: `${name} is being updated already (${running.phase}${running.ask && running.phase === "offered" ? ', asking "Update?" on its screen' : ""})${running.phase === "offered" || running.phase === "sending" ? `; openshrimp device update --cancel ${name} withdraws it` : ""}`,
      };
    // What runs: as its `hello` said, else as this hub last saw it proven.
    const now: Installed | null =
      peer.image !== undefined
        ? { sha256: peer.image, order: peer.order ?? 0, version: releaseOf(peer.firmware) }
        : this.records.get(peer.key);
    if (now?.sha256 === image.sha256)
      return {
        ok: false,
        status: 409,
        error: `${name} runs this image already (firmware ${shortHash(image.sha256)})`,
      };
    const nowOrder = now?.order ?? 0;
    if (m.order < nowOrder && !o.allowDowngrade)
      return {
        ok: false,
        status: 409,
        error: `this image (${m.version}, order ${m.order}) is older than what ${name} runs (${now?.version ?? "?"}, order ${nowOrder}); --allow-downgrade if you mean it (never below the shrimp's floor)`,
      };
    const id = this.nextId++ >>> 0 || 1;
    const s = new Session(
      id,
      peer.key,
      name,
      image,
      m,
      manifestBytes,
      peer,
      this.clock.now(),
      o.ask ?? false,
    );
    this.byKey.set(peer.key, s);
    this.byId.set(id, s);
    this.log(
      `update #${id}: offering ${m.version} (firmware ${shortHash(image.sha256)}, order ${m.order}, ${image.size} bytes) to ${name}, which runs ${printable(peer.firmware)}`,
    );
    this.offer(s);
    return { ok: true, id };
  }

  /** Withdraw an update (before the device restarts into it). */
  cancel(id: number): boolean {
    const s = this.byId.get(id);
    if (!s || s.over) return false;
    if (s.phase === "restarting") return false; // too late: the slot is chosen
    this.withdraw(s);
    this.end(s, "cancelled", { kind: "cancelled" });
    return true;
  }

  /**
   * The device is told the update is off (`update-cancel`): its receiver or its question goes.
   * Away: the cancel goes out when it is back (its receiver also gives way to the next offer,
   * and gives up by itself after 10 minutes of quiet; a question the hub does not offer again
   * goes 30 s after the link is back, `ask::AGAIN_MS`, which also covers a hub restart).
   */
  private withdraw(s: Session) {
    if (s.peer) s.peer.send({ t: "update-cancel", id: s.id });
    else this.undelivered.set(s.key, s.id);
  }

  /** The hub gives the update up while the device may still hold it (offered, sending): it is
   * withdrawn, then it fails with `reason`. */
  private giveUp(s: Session, reason: HubReason, message = reasonText(reason)) {
    if (s.over) return;
    if (s.phase === "offered" || s.phase === "sending") this.withdraw(s);
    this.end(s, "failed", { kind: "failed", reason, message });
  }

  // ---------- the hub core's side ----------

  /** A device signed in on the encrypted link. */
  connected(peer: UpdatePeer) {
    this.peers.set(peer.connection, peer);
    // What it runs, as it says (the record `device list` shows), when it says it.
    if (peer.image !== undefined) {
      const was = this.records.get(peer.key);
      const is = {
        order: peer.order ?? 0,
        sha256: peer.image,
        version: releaseOf(peer.firmware),
      };
      if (was?.sha256 !== is.sha256 || was.order !== is.order || was.version !== is.version)
        this.records.set(peer.key, is);
    }
    const cancelled = this.undelivered.get(peer.key);
    if (cancelled !== undefined) {
      this.undelivered.delete(peer.key);
      peer.send({ t: "update-cancel", id: cancelled });
    }
    const s = this.byKey.get(peer.key);
    if (!s || s.over) {
      // After the update's own business: a shrimp that waits in a system update may start now.
      for (const h of this.hooks) h.connected?.(peer);
      return;
    }
    s.peer = peer;
    s.sentTo = 0;
    s.cancelTimer();
    if (s.phase === "verifying") {
      // It had every byte and was checking them when the link dropped: its `done` may be lost
      // and it may have restarted into the image. Offering again would turn a success into a
      // refusal (`pending`, `same`): wait for `proven` or `rolled-back` instead.
      s.phase = "restarting";
      s.doneAt = this.clock.now();
      s.report({ kind: "back" });
      this.log(`update #${s.id}: ${s.name} is back after verifying: waiting for its report`);
      s.proofWhy = "unconfirmed";
      this.waitProof(s);
      return;
    }
    if (s.phase === "restarting") {
      // It reports `proven` or `rolled-back` itself; the proof's wait runs on.
      s.report({ kind: "back" });
      this.waitProof(s);
      return;
    }
    // Back during the transfer: offer again with the same id; the device continues from what
    // it has (the same boot), or starts at 0 (it restarted).
    this.log(`update #${s.id}: ${s.name} is back: offering again`);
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
    s.report({ kind: "away", at: s.have });
    // Asked on its screen and not started: the day's deadline holds while it is away (the
    // question waits on the shrimp, hidden); the cancel then waits for its return.
    if (s.ask && s.phase === "offered" && this.asks(peer)) return;
    s.cancelTimer();
    s.cancelTimer = this.clock.later(AWAY_MS, () => this.giveUp(s, "gone"));
  }

  /** An `update-state` from a connected device. */
  state(connection: number, m: UpdateState) {
    const peer = this.peers.get(connection);
    if (!peer) return;
    const s = this.byKey.get(peer.key);
    if (m.state === "proven" || m.state === "rolled-back") return this.report(peer, s, m);
    if (m.state === "pull" && m.id !== undefined && (!s || s.over || m.id !== s.id)) {
      // A pull for no update of this hub (it ended, or the hub restarted since it offered):
      // `update-cancel` ends the device's receiver or its question, rather than leave it
      // waiting for chunks that never come.
      this.log(
        `device ${peer.name} asks for update #${m.id}, which this hub does not run: cancelled`,
      );
      peer.send({ t: "update-cancel", id: m.id });
      return;
    }
    if (!s || s.over || m.id !== s.id || s.peer !== peer) return;
    switch (m.state) {
      case "pull":
        if (s.phase === "offered" && (m.credit ?? 1) === 0 && (m.offset ?? 0) === 0) {
          // A pull of no chunks: the person said Update below the power rule, and the shrimp
          // waits for the cable. Nothing to send; the day's deadline runs on.
          if (!s.approved) {
            s.approved = true;
            s.report({ kind: "approved" });
            this.log(`update #${s.id}: ${s.name}: the person said Update; it waits for the cable`);
          }
          return;
        }
        s.cancelTimer();
        return this.pull(s, m.offset ?? 0, m.credit ?? 1);
      case "verifying":
        s.cancelTimer();
        s.phase = "verifying";
        s.report({ kind: "verifying" });
        return;
      case "done": {
        s.cancelTimer();
        s.phase = "restarting";
        s.doneAt = this.clock.now();
        const seconds = Math.round((s.doneAt - s.startedAt) / 1000);
        const retries = s.events.filter((e) => e.kind === "offered" && e.again).length;
        s.report({ kind: "restarting", seconds, retries });
        this.log(
          `update #${s.id}: ${s.name} has the image (${s.image.size} bytes in ${seconds} s${retries ? `, after ${retries} ${retries === 1 ? "retry" : "retries"}` : ""}) and restarts into it`,
        );
        this.waitProof(s);
        return;
      }
      case "refused": {
        s.cancelTimer();
        const reason = m.reason ?? "busy";
        return this.end(s, "refused", { kind: "refused", reason, message: reasonText(reason) });
      }
      case "failed":
        s.cancelTimer();
        // A chunk that went missing, or one the device had no memory for (it closes the link
        // and reserves afresh when it is back): offer again from byte 0.
        if (m.reason === "gap" || m.reason === "memory") return this.again(s, m.reason);
        return this.fail(s, m.reason ?? "write");
      default:
        // A state a newer shrimp says and this hub does not know (the lifeline grows only
        // additively): noted, and nothing changes.
        this.log(`update #${s.id}: ${s.name} says "${m.state}"; this hub does not know it`);
    }
  }

  // ---------- inside ----------

  /** After a restart: what became of the last update. */
  private report(peer: UpdatePeer, s: Session | undefined, m: UpdateState) {
    // The offer's id names it when the device kept it; the image's hash otherwise.
    const mine = (s: Session) =>
      m.id !== undefined ? m.id === s.id : m.image === hex(s.manifest.sha256);
    const ours = s && !s.over && mine(s) ? s : null;
    if (!ours) {
      this.log(
        `device ${peer.name}: ${m.state} (image ${m.image ? shortHash(m.image) : "?"}); no update of this hub waits for it`,
      );
      return;
    }
    if (m.state === "proven") {
      const seconds = Math.round((this.clock.now() - ours.doneAt) / 1000);
      this.records.set(ours.key, {
        order: ours.manifest.order,
        sha256: ours.image.sha256,
        version: ours.manifest.version,
      });
      return this.end(ours, "proven", {
        kind: "proven",
        version: ours.manifest.version,
        image: shortHash(ours.image.sha256),
        seconds,
      });
    }
    return this.end(ours, "rolled-back", {
      kind: "rolled-back",
      version: ours.manifest.version,
      ...(m.reason ? { reason: m.reason } : {}),
    });
  }

  /** A chunk went missing on the device (`gap`), or it had no memory for one (`memory`):
   * offer again, and it starts at 0. */
  private again(s: Session, why: "gap" | "memory") {
    s.attempt++;
    if (s.attempt > MAX_ATTEMPTS) return this.fail(s, why);
    s.have = 0;
    s.sentTo = 0;
    s.lastPercent = -PROGRESS_STEP;
    s.report({ kind: "from-start", attempt: s.attempt });
    this.log(
      `update #${s.id}: ${s.name} ${why === "gap" ? "missed a chunk" : "had no memory for a chunk"}: offering again from byte 0`,
    );
    this.offer(s);
  }

  private offer(s: Session) {
    s.phase = "offered";
    s.report({
      kind: "offered",
      version: s.manifest.version,
      size: s.image.size,
      again: s.events.some((e) => e.kind === "offered"),
      ...(s.ask ? { ask: true } : {}),
    });
    s.peer?.send(s.offer());
    s.cancelTimer();
    // Asked on its screen: the answer waits for the person (firmware that knows updates only),
    // until a day after the first offer, however often the shrimp comes back.
    if (s.ask && s.peer && this.asks(s.peer)) {
      s.cancelTimer = this.clock.later(Math.max(0, s.askUntil - this.clock.now()), () => {
        if (s.phase === "offered")
          this.giveUp(s, "no-answer", s.approved ? ASK_ENDED.unplugged : ASK_ENDED.unanswered);
      });
      return;
    }
    // No answer at all: firmware older than updates (nothing to withdraw there).
    s.cancelTimer = this.clock.later(ANSWER_MS, () => {
      if (s.phase === "offered") this.fail(s, "no-answer");
    });
  }

  /** Firmware that asks "Update?" (its `hello` says its image), or the lab's simulator. */
  private asks(peer: UpdatePeer): boolean {
    return peer.image !== undefined || peer.firmware.startsWith("lab");
  }

  private pull(s: Session, offset: number, credit: number) {
    if (!s.peer) return;
    const size = s.image.size;
    if (offset > size) return;
    if (s.phase === "offered") {
      // The first pull of this offer on this connection: from 0 after progress is a fresh start
      // (the device restarted: another attempt); from further on, it continues.
      if (offset === 0 && s.have > 0) {
        s.attempt++;
        if (s.attempt > MAX_ATTEMPTS) return this.giveUp(s, "restarts");
        s.lastPercent = -PROGRESS_STEP;
        s.report({ kind: "from-start", attempt: s.attempt });
      } else if (offset > 0) s.report({ kind: "resumed", offset });
      s.phase = "sending";
    }
    s.have = offset;
    // A newer device may ask for more: this hub sends at most its window.
    const want = Math.max(0, Math.min(credit, IMAGE_PULL_CREDIT));
    const end = Math.min(size, offset + want * IMAGE_CHUNK_BYTES);
    // The window runs from `offset`; what is already on its way (sent on this connection, the
    // link keeps order) is not sent again. A chunk the device drops ends its transfer (`gap`),
    // and the update is offered again ([`again`]): the hub never guesses what to resend.
    let at = Math.max(offset, s.sentTo);
    while (at < end) {
      const n = Math.min(IMAGE_CHUNK_BYTES, size - at);
      s.peer.sendBinary(encodeImageChunk(s.id, at, s.image.bytes.subarray(at, at + n)));
      at += n;
    }
    s.sentTo = Math.max(s.sentTo, at);
    const percent = Math.floor((offset / size) * 100);
    if (percent >= s.lastPercent + PROGRESS_STEP) {
      s.lastPercent = percent - (percent % PROGRESS_STEP);
      s.report({ kind: "progress", sent: offset, size, percent });
    }
    s.cancelTimer = this.clock.later(STALL_MS, () => {
      if (s.phase === "sending" && s.peer) this.giveUp(s, "stalled");
    });
  }

  private waitProof(s: Session) {
    s.cancelTimer();
    const left = Math.max(0, s.doneAt + PROOF_WAIT_MS - this.clock.now());
    s.cancelTimer = this.clock.later(left, () => this.fail(s, s.proofWhy));
  }

  private fail(s: Session, reason: DeviceReason | HubReason) {
    this.end(s, "failed", { kind: "failed", reason, message: reasonText(reason) });
  }

  private end(s: Session, phase: UpdatePhase, e: UpdateEvent) {
    if (s.over) return;
    s.cancelTimer();
    s.phase = phase;
    s.report(e);
    const what =
      e.kind === "proven"
        ? `${s.name} runs ${e.version} (firmware ${e.image}), proven ${e.seconds} s after the restart`
        : e.kind === "rolled-back"
          ? `${s.name} went back from ${e.version}${e.reason ? ` (${reasonText(e.reason)})` : ""}`
          : e.kind === "cancelled"
            ? "cancelled"
            : `${e.kind}: ${"message" in e ? e.message : ""}`;
    this.log(`update #${s.id}: ${what}`);
    for (const h of this.hooks) h.ended?.({ id: s.id, name: s.name, key: s.key, event: e });
  }
}
