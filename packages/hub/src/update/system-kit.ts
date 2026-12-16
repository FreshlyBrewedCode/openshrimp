import { join } from "node:path";
import {
  BOARD_C6,
  BOARD_S3,
  encode,
  parseHubMessage,
  type FirmwareTrust,
  type SystemUpdateEvent,
  type UpdateRequest,
  type UpdateState,
} from "@openshrimp/protocol";
import { memoryDirectory } from "../device-auth.ts";
import { Hub, type DeviceHandle, type DeviceLink } from "../hub.ts";
import type { Scheduler } from "../schedule.ts";
import type { MemorySecretStore } from "../secrets/memory.ts";
import { deviceKey, signedHelloV3, type DeviceKey, type ManualClock } from "../test-kit.ts";
import type { HubVersion } from "../version.ts";
import { ReleaseChecks } from "./checks.ts";
import type { FakeGitHub } from "./fake-github.ts";
import { FakeReceiver } from "./fake-receiver.ts";
import { firmwareKey, type FirmwareKey } from "./firmware-key.ts";
import { HubFirmware } from "./hub-firmware.ts";
import type { InstallResult } from "./install.ts";
import type { ReleaseKeyLists } from "./release-keys.ts";
import { SystemUpdate } from "./system.ts";
import { fileTrust } from "./trust.ts";
import { fileRecords, Updates } from "./updates.ts";
import type { VerifiedIndex } from "./verified.ts";

/**
 * Tests only: the system update (system.ts) against a real hub core with shrimps that run the
 * fake receiver (fake-receiver.ts, the core's update rules again) on the encrypted link, as
 * update-e2e.test.ts wires one board. A hub is made again on the same dirs for a restart.
 */

const later = (fn: () => void) => void setTimeout(fn, 0);

/** A paired shrimp whose firmware is the fake receiver; it reconnects after its restart. */
export class Shrimp {
  handle: DeviceHandle | null = null;
  hub: Hub | null = null;
  /** Switched off: it does not connect. */
  off = false;
  /** Its `hello` says its image and order (false: firmware that says neither). */
  saysOrder = true;
  readonly key: DeviceKey = deviceKey();
  /** Every `update` offer it heard (its `origin` included). */
  readonly offers: { id: number; origin: string }[] = [];
  /** The release of the image it restarts into after `done`. */
  private nextRelease: string | null = null;

  constructor(
    readonly name: string,
    readonly rx: FakeReceiver,
  ) {}

  connect(hub: Hub) {
    this.hub = hub;
    if (this.off) return;
    const hash = crypto.getRandomValues(new Uint8Array(32));
    const link: DeviceLink = {
      send: (text) => {
        const r = parseHubMessage(text);
        if (!r.ok) throw new Error(`the hub sent an invalid message: ${r.error}`);
        const m = r.message;
        if (m.t === "welcome" || m.t === "lifeline")
          later(() => this.rx.connected((s) => this.say(s)));
        if (m.t === "update") {
          this.offers.push({ id: m.id, origin: m.origin ?? "owner" });
          later(() => this.rx.offer(m));
        }
        if (m.t === "update-cancel") later(() => this.rx.cancel(m.id));
        if (m.t === "firmware-key")
          later(() => {
            this.rx.firmwareKey(m.key);
            if (this.rx.question) later(() => this.rx.press(true));
          });
      },
      sendBinary: (bytes) => later(() => this.rx.chunk(bytes)),
      close: () => this.drop(),
      secure: { hash },
    };
    const handle = hub.connect(link);
    this.handle = handle;
    const rel = this.rx.runningRelease ?? "0.0.0";
    handle.receive(
      encode(
        signedHelloV3(this.key, hub.hubId, hash, {
          device:
            this.rx.board === BOARD_C6
              ? "shrimp-c6"
              : this.rx.board === BOARD_S3
                ? "shrimp-s3"
                : "board",
          firmware: `${rel}+${this.rx.running.sha256.slice(0, 7)}`,
          ...(this.saysOrder
            ? { image: this.rx.running.sha256, order: this.rx.running.order }
            : {}),
        }),
      ),
    );
  }

  private say(s: UpdateState | FirmwareTrust | UpdateRequest) {
    const h = this.handle;
    later(() => h?.receive(encode(s)));
    if (s.t === "update-state" && s.state === "done") {
      this.nextRelease = this.rx.done?.manifest.version ?? null;
      later(() => {
        this.restart();
        if (this.hub) this.connect(this.hub);
      });
    }
  }

  drop() {
    const h = this.handle;
    this.handle = null;
    this.rx.disconnected();
    h?.closed("1006");
  }

  restart() {
    this.drop();
    const proving = this.rx.done !== null && this.rx.next === "proven";
    this.rx.restart();
    if (proving) this.rx.runningRelease = this.nextRelease;
  }

  /** The image it runs now. */
  get image(): string {
    return this.rx.running.sha256;
  }
}

export function shrimp(
  name: string,
  o: ConstructorParameters<typeof FakeReceiver>[0] = {},
): Shrimp {
  return new Shrimp(name, new FakeReceiver(o));
}

export interface HubRigOptions {
  version: HubVersion;
  dirs: { config: string; data: string; state: string };
  root: string | null;
  clock: ManualClock;
  shrimps: Shrimp[];
  store: MemorySecretStore;
  github: FakeGitHub;
  keys: ReleaseKeyLists;
  /** What the hub does at its restart (exit 75 under the launcher). */
  restart?: () => void;
  install?: (index: VerifiedIndex) => Promise<InstallResult>;
  scheduler?: Scheduler | null;
  log: string[];
  events: SystemUpdateEvent[];
  /** The hub's firmware key is read from the secret store only once this resolves. */
  keyRead?: Promise<void>;
}

export interface HubRig {
  hub: Hub;
  updates: Updates;
  checks: ReleaseChecks;
  system: SystemUpdate;
  key: FirmwareKey;
  stop(): Promise<void>;
}

/** A hub (one start of it): its core, its updates, its checks and its system update. */
export async function hubRig(o: HubRigOptions): Promise<HubRig> {
  const key = (await firmwareKey(o.store, { create: true }))!.key;
  let keyLoaded = !o.keyRead;
  void o.keyRead?.then(() => {
    keyLoaded = true;
  });
  const log = (l: string) => o.log.push(`${o.version.version}: ${l}`);
  const hub = new Hub({
    clock: o.clock,
    log,
    devices: memoryDirectory(o.shrimps.map((s) => ({ name: s.name, key: s.key.key }))),
  });
  const hubFirmware = new HubFirmware(
    join(o.dirs.data, "firmware"),
    () => ({ release: o.keys.stable, hub: keyLoaded ? key.public : null }),
    log,
  );
  const updates = new Updates(
    o.clock,
    log,
    fileRecords(join(o.dirs.data, "firmware.json")),
    undefined,
    fileTrust(join(o.dirs.data, "firmware-trust.json")),
    hubFirmware,
    () => (keyLoaded ? key.id : null),
  );
  hub.onUpdates(updates);
  const checks = new ReleaseChecks({
    configDir: o.dirs.config,
    stateDir: o.dirs.state,
    hubId: hub.hubId,
    version: o.version,
    clock: o.clock,
    log,
    scheduler: o.scheduler ?? null,
    keys: o.keys,
    fetch: o.github.fetch,
    installRoot: o.root,
  });
  checks.start();
  const system = new SystemUpdate({
    checks,
    version: o.version,
    installRoot: o.root,
    dataDir: o.dirs.data,
    updates,
    hubFirmware,
    shrimps: () => o.shrimps.map((s) => ({ name: s.name, key: s.key.key })),
    hubKey: async () => key,
    hubKeyId: () => (keyLoaded ? key.id : null),
    ...(o.keyRead ? { ready: o.keyRead } : {}),
    clock: o.clock,
    log,
    restart: o.restart ?? (() => {}),
    ...(o.install ? { install: o.install } : {}),
    policy: { fetch: o.github.fetch },
    onEvent: (e) => o.events.push(e),
  });
  system.start();
  o.scheduler?.start();
  return {
    hub,
    updates,
    checks,
    system,
    key,
    async stop() {
      system.stop();
      await checks.stop();
      await o.scheduler?.stop();
      for (const s of o.shrimps) if (s.hub === hub) s.drop();
      hub.close();
    },
  };
}

/** Lets the shrimps and the hub talk (their timers are 0 ms). */
export async function settle(n = 50) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

/** Waits until `pred` holds, letting the event loop run (never a fixed sleep for a result). */
export async function waitFor(pred: () => boolean, what: string, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Asks each connected shrimp to trust the hub's firmware key; they say Yes on their panel. */
export async function trustAll(rig: HubRig, shrimps: Shrimp[]): Promise<void> {
  for (const s of shrimps) {
    if (!s.handle) continue;
    const r = rig.updates.askTrust(s.name, rig.key.public);
    if (!r.ok) throw new Error(r.error);
    await waitFor(
      () => rig.updates.trust.trusts(s.key.key, rig.key.id) === "yes",
      `${s.name} trusts the hub's key`,
    );
  }
}
