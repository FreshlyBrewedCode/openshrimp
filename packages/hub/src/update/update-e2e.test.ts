import { describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "bun:test";
import {
  BOARD_C6,
  encode,
  OLDEST_FULL_VERSION,
  parseHubMessage,
  PROTOCOL_VERSION,
  toBase64url,
  type FirmwareTrust,
  type Hello,
  type HubMessage,
  type UpdateRequest,
  type UpdateState,
} from "@openshrimp/protocol";
import { memoryDirectory } from "../device-auth.ts";
import { Hub, ONLY_NEWER, type DeviceHandle, type DeviceLink } from "../hub.ts";
import { MemorySecretStore } from "../secrets/memory.ts";
import {
  cpuSpec,
  deviceKey,
  FakeDevice,
  ManualClock,
  signedHelloV3,
  type DeviceKey,
} from "../test-kit.ts";
import { trustFirmwareCommand } from "./cli-trust.ts";
import { updateCommand, type Caller } from "./cli-update.ts";
import { FakeReceiver, type FakeReceiverOptions } from "./fake-receiver.ts";
import { FIRMWARE_KEY_SECRET, firmwareKey, type FirmwareKey } from "./firmware-key.ts";
import { buildTestImage, checkImage } from "./image.ts";
import { manifestFor, publicKeyOf, signManifest } from "./manifest.ts";
import { HubFirmware } from "./hub-firmware.ts";
import { OwnerState, type StateSources } from "../owner/state.ts";
import { handleUpdate } from "./update-api.ts";
import { keyFingerprint, REPLY_MS } from "./trust.ts";
import {
  ANSWER_MS,
  firmwareLine,
  memoryRecords,
  REFUSED,
  REFUSED_CHARS,
  REQUEST_MS,
  Updates,
} from "./updates.ts";

// `openshrimp device update` end to end, with no board and no port: the CLI's calls go straight
// to the update API (update-api.ts) of a real hub core, which offers the image to a paired
// device on an encrypted link (as secure-link.ts hands it over) whose firmware is the fake
// receiver (fake-receiver.ts, the core's rules again). The device side runs on timers of 0 ms,
// so the hub, the CLI's long poll and the device interleave as they would.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A board on the encrypted link (protocol version 3), running the fake receiver. */
class Board {
  handle: DeviceHandle | null = null;
  /** Restart by itself after `done` (the real board does). */
  restartsAfterDone = true;
  /** Lose image chunks after this many (a stalled board), until set to null. */
  dropChunksAfter: number | null = null;
  chunksSeen = 0;
  /** Do not answer offers (firmware from before updates). */
  deaf = false;
  /** What the person presses when the panel asks to trust a firmware key (null: nothing). */
  panel: "yes" | "no" | null = "yes";
  /** What its `hello` says besides the defaults (another protocol version, the running image). */
  helloExtra: Partial<Hello> = {};
  /** Firmware from before trusting the hub's key: `firmware-key` is an unknown message to it. */
  deafToTrust = false;
  readonly fromHub: HubMessage[] = [];

  constructor(
    readonly hub: Hub,
    readonly key: DeviceKey,
    readonly rx: FakeReceiver,
  ) {}

  connect(firmware = "0.2.3") {
    const hash = crypto.getRandomValues(new Uint8Array(32));
    const link: DeviceLink = {
      send: (text) => {
        const r = parseHubMessage(text);
        if (!r.ok) throw new Error(`the hub sent an invalid message: ${r.error}`);
        this.fromHub.push(r.message);
        const m = r.message;
        // Welcomed, or on the lifeline (another protocol version): the update messages travel.
        if (m.t === "welcome" || m.t === "lifeline")
          later(() => this.rx.connected((s) => this.say(s)));
        if (this.deaf) return;
        if (m.t === "update") later(() => this.rx.offer(m));
        if (m.t === "update-cancel") later(() => this.rx.cancel(m.id));
        if (m.t === "firmware-key" && !this.deafToTrust)
          later(() => {
            this.rx.firmwareKey(m.key);
            const press = this.panel;
            if (this.rx.question && press) later(() => this.rx.press(press === "yes"));
          });
      },
      sendBinary: (bytes) => {
        this.chunksSeen++;
        if (this.dropChunksAfter !== null && this.chunksSeen > this.dropChunksAfter) return;
        later(() => this.rx.chunk(bytes));
      },
      close: () => this.drop(),
      secure: { hash },
    };
    const handle = this.hub.connect(link);
    this.handle = handle;
    handle.receive(
      encode(
        signedHelloV3(this.key, this.hub.hubId, hash, {
          device: "board",
          firmware,
          ...this.helloExtra,
        }),
      ),
    );
  }

  /** Says something on its link, as the shrimp's own words. */
  sayRaw(m: UpdateState | FirmwareTrust | UpdateRequest | Record<string, unknown>) {
    const h = this.handle;
    later(() => h?.receive(JSON.stringify(m)));
  }

  private say(s: UpdateState | FirmwareTrust | UpdateRequest) {
    const h = this.handle;
    later(() => h?.receive(encode(s)));
    if (s.t === "update-state" && s.state === "done" && this.restartsAfterDone)
      later(() => {
        this.restart();
        this.connect();
      });
  }

  /** The link drops (a Wi-Fi drop: the same boot). */
  drop() {
    const h = this.handle;
    this.handle = null;
    this.rx.disconnected();
    h?.closed("1006");
  }

  /** A restart (a power cut, or into the new image after `done`). */
  restart() {
    this.drop();
    this.rx.restart();
  }
}

const later = (fn: () => void) => void setTimeout(fn, 0);
const settle = async (n = 50) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

async function setup(
  o: FakeReceiverOptions & {
    trustHub?: boolean;
    imageBytes?: number;
    helloExtra?: Partial<Hello>;
    /** The hub's own firmware, made with its firmware key. */
    hubFirmware?: (key: FirmwareKey) => HubFirmware;
  } = {},
) {
  const clock = new ManualClock();
  const log: string[] = [];
  const key = deviceKey();
  const hub = new Hub({
    clock,
    log: (l) => log.push(l),
    devices: memoryDirectory([{ name: "desk", key: key.key }]),
  });
  const store = new MemorySecretStore();
  const hubKey = (await firmwareKey(store, { create: true }))!.key;
  const updates = new Updates(
    clock,
    (l) => log.push(l),
    memoryRecords(),
    7,
    undefined,
    o.hubFirmware?.(hubKey) ?? null,
    () => hubKey.id,
  );
  hub.onUpdates(updates);
  // The shrimp trusts no hub key at first; unless the test says otherwise, the owner asks it to
  // (`device trust-firmware`) and the person says Yes on its panel, as on the board.
  const rx = new FakeReceiver(o);
  const board = new Board(hub, key, rx);
  board.helloExtra = o.helloExtra ?? {};
  board.connect();
  await settle(5);

  const dir = mkdtempSync(join(tmpdir(), "openshrimp-ota-"));
  dirs.push(dir);
  const image = buildTestImage({
    body: crypto.getRandomValues(new Uint8Array(o.imageBytes ?? 20 * 4096 + 77)),
  });
  const file = join(dir, "shrimp.bin");
  writeFileSync(file, image);

  const call: Caller = async (path, init) => {
    const req = new Request(`http://127.0.0.1/api/device-update${path}`, init);
    const res = await handleUpdate(req, new URL(req.url).pathname, updates, store);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const out: string[] = [];
  const run = (extra: Partial<Parameters<typeof updateCommand>[0]> = {}) =>
    updateCommand({
      name: "desk",
      file,
      version: "0.3.0-dev",
      openStore: async () => store,
      call,
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
      pollMs: 20,
      ...extra,
    });
  const trustOut: string[] = [];
  const trust = () =>
    trustFirmwareCommand({
      name: "desk",
      openStore: async () => store,
      call,
      out: (l) => trustOut.push(l),
      err: (l) => trustOut.push(`ERR ${l}`),
      pollMs: 20,
    });
  if (o.trustHub !== false) expect(await trust()).toBe(0);
  const sha256 = checkImage(image).ok
    ? (checkImage(image) as { image: { sha256: string } }).image.sha256
    : "";
  return {
    clock,
    log,
    hub,
    updates,
    store,
    hubKey,
    rx,
    board,
    dir,
    file,
    image,
    sha256,
    out,
    run,
    call,
    key,
    trust,
    trustOut,
  };
}

describe("device update, end to end against the fake receiver", () => {
  test("accepted: pulled, written, checked, restarted, proven; the hub remembers it", async () => {
    const e = await setup();
    expect(await e.run()).toBe(0);
    const text = e.out.join("\n");
    expect(text).toContain("Updating desk to 0.3.0-dev");
    expect(text).toContain("signed by this hub's firmware key");
    expect(text).toMatch(/ {2}\d+ % {2}/);
    expect(text).toContain("desk checks the image");
    expect(text).toContain("restarts into the new firmware");
    expect(e.out.at(-1)).toBe(
      `Done: desk runs 0.3.0-dev+${e.sha256.slice(0, 7)} (proved itself 0 s after the restart).`,
    );
    expect(e.rx.running.sha256).toBe(e.sha256);
    expect(e.updates.records.get(e.key.key)).toEqual({
      order: 0,
      sha256: e.sha256,
      version: "0.3.0-dev",
    });
    // The device pulled 8 and again after every 4; the hub never sent more than a pull asked.
    const pulls = e.rx.said.filter((s) => s.state === "pull");
    expect(pulls.every((p) => p.credit === 8)).toBe(true);
    expect(e.board.chunksSeen).toBe(Math.ceil(e.image.length / 4096));
    // Offered with the owner's command as origin, on the encrypted link.
    const offer = e.board.fromHub.find((m) => m.t === "update");
    expect(offer).toMatchObject({ t: "update", id: 7, origin: "owner" });
    // And the same image again: the hub says it runs it already.
    expect(await e.run()).toBe(1);
    expect(e.out.at(-1)).toContain("desk runs this image already");
  });

  test("a shrimp that does not trust the hub's key refuses: signature, in words", async () => {
    const e = await setup({ trustHub: false });
    // The hub's record says it trusts the key (a stale record): the shrimp is the authority.
    e.updates.trust.records.set(e.key.key, e.hubKey.id);
    expect(await e.run()).toBe(1);
    expect(e.out.at(-1)).toBe(
      "desk refused the update: it does not trust the key that signed the image (it trusts the release keys, and this hub's firmware key once you said Yes to it on the shrimp).",
    );
    expect(e.rx.running.order).toBe(0);
  });

  test("another board, and the floor: refused before a byte is written", async () => {
    const b = await setup({ board: "s3-amoled-2.16" });
    expect(await b.run()).toBe(1);
    expect(b.out.at(-1)).toBe("desk refused the update: the image is for another board.");
    expect(b.board.chunksSeen).toBe(0);
    const f = await setup({ floor: 5 });
    expect(await f.run()).toBe(1);
    expect(f.out.at(-1)).toContain("desk refused the update: the image is below its floor");
    expect(f.board.chunksSeen).toBe(0);
  });

  test("a downgrade: refused by the hub without --allow-downgrade, installed with it", async () => {
    const e = await setup({ running: { order: 3, sha256: "11".repeat(32) } });
    // The hub knows desk runs order 3 (it installed it).
    e.updates.records.set(e.key.key, { order: 3, sha256: "11".repeat(32), version: "0.3.0" });
    expect(await e.run()).toBe(1);
    expect(e.out.at(-1)).toBe(
      "ERR this image (0.3.0-dev, order 0) is older than what desk runs (0.3.0, order 3); --allow-downgrade if you mean it (never below the shrimp's floor)",
    );
    expect(e.board.fromHub.some((m) => m.t === "update")).toBe(false);
    expect(await e.run({ allowDowngrade: true })).toBe(0);
    expect(e.out.at(-1)).toContain("Done: desk runs 0.3.0-dev");
    expect(e.rx.running.order).toBe(0);
  });

  test("a downgrade never goes below the shrimp's floor, even when allowed", async () => {
    const e = await setup({ running: { order: 3, sha256: "11".repeat(32) }, floor: 2 });
    e.updates.records.set(e.key.key, { order: 3, sha256: "11".repeat(32), version: "0.3.0" });
    expect(await e.run({ allowDowngrade: true })).toBe(1);
    expect(e.out.at(-1)).toContain("below its floor");
  });

  test("a given signed manifest is sent as it is; one for another image is refused here", async () => {
    const e = await setup();
    const img = checkImage(e.image);
    if (!img.ok) throw new Error(img.error);
    const fields = manifestFor(img.image, { version: "0.3.1", order: 4, floor: 2 });
    if (!fields.ok) throw new Error(fields.error);
    const path = join(e.dir, "shrimp.bin.manifest");
    writeFileSync(path, signManifest(fields.fields, e.hubKey.seed));
    expect(await e.run({ manifest: path })).toBe(0);
    expect(e.out.at(-1)).toContain("Done: desk runs 0.3.1");
    // Its manifest says floor 2, but a hub-signed build raises no floor: only a release does.
    expect(e.rx.floor).toBe(0);
    // A manifest for other bytes, or signed by a key nobody knows.
    const other = manifestFor(img.image, { version: "0.3.1" });
    if (!other.ok) throw new Error(other.error);
    writeFileSync(path, signManifest({ ...other.fields, size: 99 }, e.hubKey.seed));
    expect(await e.run({ manifest: path })).toBe(1);
    expect(e.out.at(-1)).toContain("for another image");
    writeFileSync(path, signManifest(other.fields, new Uint8Array(32).fill(9)));
    expect(await e.run({ manifest: path })).toBe(1);
    expect(e.out.at(-1)).toContain("neither a release key nor this hub's");
  });

  test("cancelled while the image goes over: the shrimp gives up what it wrote", async () => {
    const e = await setup();
    e.board.dropChunksAfter = 6; // the board stalls after six chunks
    let cancel: (() => Promise<void>) | null = null;
    let asked = false;
    const code = await e.run({
      onCancel: (fn) => (cancel = fn),
      out: (l) => {
        e.out.push(l);
        if (!asked && l.includes("%") && cancel) {
          asked = true;
          void cancel();
        }
      },
    });
    expect(code).toBe(1);
    expect(e.out.at(-1)).toBe("Cancelled.");
    await settle();
    expect(e.board.fromHub.some((m) => m.t === "update-cancel")).toBe(true);
    expect(e.rx.receiving?.phase).toBe("over");
    expect(e.rx.said.at(-1)).toMatchObject({ state: "failed", reason: "cancelled" });
  });

  test("the hub restarts mid-transfer: the shrimp is not busy for good, the next offer takes over", async () => {
    const e = await setup();
    e.board.dropChunksAfter = 9;
    void e.run({ noWait: true });
    await settle();
    expect(e.rx.receiving?.written).toBe(9 * 4096);
    // The hub process goes (the link with it); a new one knows nothing of offer 7.
    e.board.drop();
    const clock = new ManualClock();
    const hub = new Hub({
      clock,
      log: () => {},
      devices: memoryDirectory([{ name: "desk", key: e.key.key }]),
    });
    const updates = new Updates(clock, () => {}, memoryRecords(), 20);
    hub.onUpdates(updates);
    const board = new Board(hub, e.key, e.rx);
    board.connect();
    await settle(5);
    const img = checkImage(e.image);
    if (!img.ok) throw new Error(img.error);
    const fields = manifestFor(img.image, { version: "0.3.0-dev" });
    if (!fields.ok) throw new Error(fields.error);
    expect(updates.start("desk", img.image, signManifest(fields.fields, e.hubKey.seed))).toEqual({
      ok: true,
      id: 20,
    });
    await settle(200);
    expect(e.rx.said.some((m) => m.reason === "busy")).toBe(false);
    expect(updates.session(20)!.phase).toBe("proven");
    expect(e.rx.running.sha256).toBe(e.sha256);
  });

  test("a dropped link mid-transfer: offered again with the same id, it goes on from where it was", async () => {
    const e = await setup();
    e.board.dropChunksAfter = 9;
    const run = e.run();
    await settle();
    expect(e.rx.receiving?.written).toBe(9 * 4096);
    e.board.drop();
    await settle();
    e.board.dropChunksAfter = null;
    e.board.connect();
    expect(await run).toBe(0);
    const text = e.out.join("\n");
    expect(text).toContain("desk went away at");
    expect(text).toContain(`Going on from ${((9 * 4096) / 1e6).toFixed(1)} MB.`);
    const offers = e.board.fromHub.filter((m) => m.t === "update");
    expect(new Set(offers.map((m) => (m as { id: number }).id)).size).toBe(1);
    expect(e.out.at(-1)).toContain("Done: desk runs");
  });

  test("a restart mid-transfer: the shrimp starts again at 0, the hub counts the attempt", async () => {
    const e = await setup();
    e.board.dropChunksAfter = 9;
    const run = e.run();
    await settle();
    e.board.restart();
    await settle();
    e.board.dropChunksAfter = null;
    e.board.chunksSeen = 0;
    e.board.connect();
    expect(await run).toBe(0);
    expect(e.out.join("\n")).toContain(
      "desk restarted, so the image goes over again from the start (attempt 2 of 3).",
    );
    expect(e.out.join("\n")).toMatch(/Sent in \d+ s, after 1 retry\./);
    expect(e.board.chunksSeen).toBe(Math.ceil(e.image.length / 4096));
    expect(e.rx.running.sha256).toBe(e.sha256);
  });

  test("the new firmware does not prove itself: the shrimp goes back, and says why", async () => {
    const e = await setup({ next: "timeout" });
    expect(await e.run()).toBe(1);
    expect(e.out.at(-1)).toBe(
      "desk went back to the firmware it had: 0.3.0-dev did not prove itself (the new firmware did not reach this hub within two minutes).",
    );
    expect(e.updates.records.get(e.key.key)).toBeNull();
    const r = await setup({ next: "reset" });
    expect(await r.run()).toBe(1);
    expect(r.out.at(-1)).toContain("(the new firmware restarted before it proved itself)");
  });

  test("firmware from before updates does not answer: said in words after 20 s", async () => {
    const e = await setup();
    e.board.deaf = true;
    const run = e.run({ pollMs: 10 });
    await settle();
    e.clock.advance(ANSWER_MS);
    expect(await run).toBe(1);
    expect(e.out.at(-1)).toContain("its firmware is older than updates over the air");
  });
});

describe("never on the old unencrypted link", () => {
  test("a device on version 2 is not offered an update, and its update-state is refused", async () => {
    const clock = new ManualClock();
    const key = deviceKey();
    const hub = new Hub({
      clock,
      log: () => {},
      devices: memoryDirectory([{ name: "desk", key: key.key }]),
    });
    const updates = new Updates(clock, () => {}, memoryRecords(), 7);
    hub.onUpdates(updates);
    const d = new FakeDevice(hub, { sendBinary: () => {} });
    d.signIn(key);
    expect(d.of("welcome")).toHaveLength(1);
    expect(updates.peerByName("desk")).toBeNull();
    const img = checkImage(buildTestImage());
    if (!img.ok) throw new Error(img.error);
    const store = new MemorySecretStore();
    const k = (await firmwareKey(store, { create: true }))!.key;
    const fields = manifestFor(img.image, { version: "0.3.0" });
    if (!fields.ok) throw new Error(fields.error);
    const r = updates.start("desk", img.image, signManifest(fields.fields, k.seed));
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(!r.ok && r.error).toContain("not connected on the encrypted link");
    d.send({ t: "update-state", id: 1, state: "pull", offset: 0, credit: 8 });
    expect(d.of("error").at(-1)).toMatchObject({ code: "invalid" });
    expect(d.of("update")).toHaveLength(0);
  });

  test("an unpaired device on the encrypted link is not offered one either", async () => {
    const clock = new ManualClock();
    const hub = new Hub({ clock, log: () => {}, dev: true, devices: memoryDirectory([]) });
    const updates = new Updates(clock, () => {}, memoryRecords(), 7);
    hub.onUpdates(updates);
    const hash = crypto.getRandomValues(new Uint8Array(32));
    const d = new FakeDevice(hub, { secure: { hash }, sendBinary: () => {} });
    d.send(signedHelloV3(deviceKey(), hub.hubId, hash, { device: "stranger" }));
    expect(updates.peerByName("stranger")).toBeNull();
  });
});

describe("trusting the hub's firmware key (epic #174's task 4)", () => {
  test("before the Yes, a hub-signed update is refused in words; after it, it installs", async () => {
    const e = await setup({ trustHub: false });
    expect(await e.run()).toBe(1);
    expect(e.out.at(-1)).toBe(
      `ERR desk does not trust this hub's firmware key (key id ${e.hubKey.id}) yet: run openshrimp device trust-firmware desk and say Yes on the shrimp (release firmware needs no Yes)`,
    );
    expect(e.board.fromHub.some((m) => m.t === "update")).toBe(false);
    // The owner asks; the shrimp asks on its panel; Yes.
    expect(await e.trust()).toBe(0);
    const fp = keyFingerprint(e.hubKey.public);
    expect(e.trustOut).toEqual([
      `Asking desk to trust this hub's firmware key ${fp} (key id ${e.hubKey.id}).`,
      `desk asks on its screen about key ${fp}: if that is the key it shows, hold the right button for Yes (the left one for No).`,
      "desk trusts this hub's firmware key: openshrimp device update desk <image.bin> works now.",
    ]);
    expect(e.rx.hubKey).toEqual(e.hubKey.public);
    expect(e.updates.trust.trusts(e.key.key, e.hubKey.id)).toBe("yes");
    expect(await e.run()).toBe(0);
    expect(e.out.at(-1)).toContain("Done: desk runs 0.3.0-dev");
    // Asked again: the shrimp keeps it already, answers at once, and asks nothing.
    e.trustOut.length = 0;
    expect(await e.trust()).toBe(0);
    expect(e.trustOut.at(-1)).toContain("desk trusts this hub's firmware key");
    expect(e.rx.trustSaid.at(-1)).toMatchObject({ state: "trusted" });
  });

  test("No: nothing is kept, and the update stays refused in words", async () => {
    const e = await setup({ trustHub: false });
    e.board.panel = "no";
    expect(await e.trust()).toBe(1);
    expect(e.trustOut.at(-1)).toBe(
      "ERR desk said No: it installs release firmware only. It does not ask again until it restarts (Power off on its screen, then on); then ask again with openshrimp device trust-firmware desk.",
    );
    expect(e.rx.hubKey).toBeNull();
    expect(e.updates.trust.trusts(e.key.key, e.hubKey.id)).toBe("none");
    expect(await e.run()).toBe(1);
    expect(e.out.at(-1)).toContain("desk does not trust this hub's firmware key");
    // Asked again at once: the shrimp holds its No, shows nothing, and says why.
    e.board.panel = "yes";
    e.trustOut.length = 0;
    expect(await e.trust()).toBe(1);
    expect(e.rx.question).toBeNull();
    expect(e.trustOut.at(-1)).toBe(
      "ERR desk did not ask: it was told No earlier and asks again only after a restart (Power off on its screen, then on); then run openshrimp device trust-firmware desk again.",
    );
    // A restart of the shrimp; the owner asks again; Yes.
    e.board.restart();
    e.board.connect();
    await settle();
    expect(await e.trust()).toBe(0);
    expect(e.rx.hubKey).toEqual(e.hubKey.public);
  });

  test("firmware too old to know firmware-key: the owner hears so at once, not in ten minutes", async () => {
    const e = await setup({ trustHub: false });
    e.board.deafToTrust = true;
    const asking = e.trust();
    await settle();
    e.clock.advance(REPLY_MS);
    expect(await asking).toBe(1);
    expect(e.trustOut.at(-1)).toContain("ERR desk did not reply: its firmware is likely older");
  });

  test("a changed hub key asks again, worded as new; the old one is never replaced silently", async () => {
    const e = await setup();
    const old = e.hubKey;
    // The hub's key changes (moved to another machine, or rotated).
    await e.store.set(FIRMWARE_KEY_SECRET, toBase64url(new Uint8Array(32).fill(42)));
    const now = (await firmwareKey(e.store))!.key;
    expect(now.id).not.toBe(old.id);
    expect(await e.run()).toBe(1);
    expect(e.out.at(-1)).toContain("desk trusts another firmware key of this hub");
    // Asked, with nobody at the panel: the question waits, the old key stays.
    e.board.panel = null;
    const asking = e.trust();
    await settle();
    expect(e.rx.question).toMatchObject({ key: toBase64url(now.public), changed: true });
    expect(e.rx.hubKey).toEqual(old.public);
    // Yes on the panel: the new key in the old one's place.
    e.rx.press(true);
    expect(await asking).toBe(0);
    expect(e.rx.hubKey).toEqual(now.public);
    expect(await e.run()).toBe(0);
  });

  test("an unsolicited or replayed trust message does nothing", async () => {
    const e = await setup({ trustHub: false });
    const key = toBase64url(e.hubKey.public);
    // Unsolicited: no ask is open.
    e.board.sayRaw({ t: "firmware-trust", key, state: "trusted" });
    await settle();
    expect(e.updates.trust.trusts(e.key.key, e.hubKey.id)).toBe("none");
    expect(e.log.some((l) => l.includes("did not offer it, or answered already; ignored"))).toBe(
      true,
    );
    // Asked, answered No; then a "trusted" for that key comes again (replayed): nothing.
    e.board.panel = "no";
    expect(await e.trust()).toBe(1);
    e.board.sayRaw({ t: "firmware-trust", key, state: "trusted" });
    await settle();
    expect(e.updates.trust.trusts(e.key.key, e.hubKey.id)).toBe("none");
    // An answer about another key while an ask is open: nothing either (after a restart, so the
    // shrimp asks again).
    e.board.restart();
    e.board.connect();
    await settle();
    e.board.panel = null;
    const asking = e.trust();
    await settle();
    e.board.sayRaw({
      t: "firmware-trust",
      key: toBase64url(new Uint8Array(32).fill(1)),
      state: "trusted",
    });
    await settle();
    expect(e.updates.trust.trusts(e.key.key, e.hubKey.id)).toBe("none");
    e.rx.press(true);
    expect(await asking).toBe(0);
  });

  test("a shrimp that is not connected is not asked; the ask ends after ten minutes unanswered", async () => {
    const e = await setup({ trustHub: false });
    e.board.drop();
    expect(await e.trust()).toBe(1);
    expect(e.trustOut.at(-1)).toContain("desk is not connected on the encrypted link");
    e.board.connect();
    await settle();
    e.board.panel = null;
    const asking = e.trust();
    await settle();
    e.clock.advance(10 * 60_000);
    expect(await asking).toBe(1);
    expect(e.trustOut.at(-1)).toBe("ERR desk did not answer within 10 minutes.");
  });
});

describe("the firmware key on the old unencrypted link", () => {
  test("a firmware-trust on version 2 is refused, and the hub never offers its key there", async () => {
    const clock = new ManualClock();
    const key = deviceKey();
    const log: string[] = [];
    const hub = new Hub({
      clock,
      log: (l) => log.push(l),
      devices: memoryDirectory([{ name: "desk", key: key.key }]),
    });
    const updates = new Updates(clock, (l) => log.push(l), memoryRecords(), 7);
    hub.onUpdates(updates);
    const d = new FakeDevice(hub, { sendBinary: () => {} });
    d.signIn(key);
    const store = new MemorySecretStore();
    const k = (await firmwareKey(store, { create: true }))!.key;
    expect(updates.askTrust("desk", k.public)).toMatchObject({ ok: false });
    d.send({ t: "firmware-trust", key: toBase64url(k.public), state: "trusted" });
    expect(d.of("error").at(-1)).toMatchObject({ code: "invalid" });
    expect(updates.trust.trusts(key.key, k.id)).toBe("none");
    expect(d.of("firmware-key")).toHaveLength(0);
  });
});

// ---------- versions and the lifeline (ADR 0015, section 5; epic #174's task 5) ----------

/** The hub's own firmware in a temporary `<data dir>/firmware/`: one image for the C6 board. */
function hubFirmwareDir(o: { version?: string; order?: number; protocol?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-hubfw-"));
  dirs.push(dir);
  const bytes = buildTestImage({ body: crypto.getRandomValues(new Uint8Array(9 * 4096 + 5)) });
  const img = checkImage(bytes);
  if (!img.ok) throw new Error(img.error);
  writeFileSync(join(dir, `${BOARD_C6}.bin`), bytes);
  const fields = manifestFor(img.image, { version: o.version ?? "0.2.0", order: o.order ?? 0 });
  if (!fields.ok) throw new Error(fields.error);
  const protocol = o.protocol ?? PROTOCOL_VERSION;
  return {
    dir,
    sha256: img.image.sha256,
    sign: (seed: Uint8Array) =>
      writeFileSync(
        join(dir, `${BOARD_C6}.manifest`),
        signManifest({ ...fields.fields, protocol }, seed),
      ),
  };
}

const lifelineOf = (b: Board) => b.fromHub.filter((m) => m.t === "lifeline");
const errorsOf = (b: Board) =>
  b.fromHub.filter((m): m is Extract<HubMessage, { t: "error" }> => m.t === "error");

describe("versions and the lifeline", () => {
  test("a shrimp one protocol version off (N−1) is served fully, and takes an update", async () => {
    const e = await setup({ helloExtra: { v: OLDEST_FULL_VERSION } });
    expect(e.board.fromHub.find((m) => m.t === "welcome")).toMatchObject({
      v: OLDEST_FULL_VERSION,
    });
    expect(errorsOf(e.board)).toEqual([]);
    expect(lifelineOf(e.board)).toEqual([]);
    expect(e.hub.connectedDevices()).toMatchObject([
      { name: "desk", protocol: OLDEST_FULL_VERSION, lifeline: false },
    ]);
    // Normal use: a widget reaches it, a press is taken.
    expect(e.hub.show(cpuSpec(42)).ok).toBe(true);
    expect(e.board.fromHub.some((m) => m.t === "define")).toBe(true);
    e.board.sayRaw({ t: "event", n: 1, kind: "button", button: "middle", press: "short" });
    await settle(5);
    expect(e.board.fromHub.some((m) => m.t === "ack" && m.n === 1)).toBe(true);
    expect(errorsOf(e.board)).toEqual([]);
    expect(await e.run()).toBe(0);
    expect(e.out.at(-1)).toContain("Done: desk runs 0.3.0-dev");
  });

  test("two off: refused for normal use in words, the link stays, and an update runs end to end", async () => {
    const v = OLDEST_FULL_VERSION - 1;
    const e = await setup({ helloExtra: { v } });
    // No welcome, no widget UI: a non-fatal `version` error in words and the lifeline message.
    expect(e.board.fromHub.some((m) => m.t === "welcome")).toBe(false);
    const err = errorsOf(e.board)[0]!;
    expect(err).toMatchObject({ code: "version" });
    expect(err.fatal).toBeUndefined();
    expect(err.message).toBe(
      `the shrimp speaks protocol version ${v}, older than this hub serves protocol versions ${OLDEST_FULL_VERSION} and ${PROTOCOL_VERSION}: update its firmware (openshrimp device update); until then, firmware updates only`,
    );
    expect(lifelineOf(e.board)).toEqual([
      {
        t: "lifeline",
        v: PROTOCOL_VERSION,
        oldest: OLDEST_FULL_VERSION,
        hub: "0.0.0",
        firmware: [],
      },
    ]);
    expect(e.log.some((l) => l.includes("is on the lifeline"))).toBe(true);
    // Everything else is answered with the same error, and nothing closes.
    expect(e.hub.show(cpuSpec(42)).ok).toBe(true);
    e.board.sayRaw({ t: "event", n: 1, kind: "button", button: "middle", press: "short" });
    e.board.sayRaw({ t: "event", kind: "say", text: "hello?" });
    await settle(5);
    expect(e.board.fromHub.some((m) => m.t === "define" || m.t === "scene" || m.t === "ack")).toBe(
      false,
    );
    expect(errorsOf(e.board).filter((m) => m.code === "version")).toHaveLength(3);
    expect(e.board.handle).not.toBeNull();
    expect(e.hub.connectedDevices()).toMatchObject([{ name: "desk", protocol: v, lifeline: true }]);
    // The trust question (a lifeline message too) went through in setup; now the update.
    expect(e.trustOut.at(-1)).toContain("trusts");
    expect(await e.run()).toBe(0);
    expect(e.out.at(-1)).toContain("Done: desk runs 0.3.0-dev");
    expect(e.rx.running.sha256).toBe(e.sha256);
  });

  test("a shrimp newer than its hub: the hub offers its own firmware, and the shrimp's Yes takes it back", async () => {
    const fw = hubFirmwareDir({ version: "0.2.0", order: 0 });
    const running = { order: 3, sha256: "11".repeat(32) };
    const e = await setup({
      running,
      helloExtra: { v: PROTOCOL_VERSION + 2, image: running.sha256, order: running.order },
      // The hub signs its own firmware here (a release key would do as well).
      hubFirmware: (k) => {
        fw.sign(k.seed);
        return new HubFirmware(fw.dir, () => ({ release: [], hub: k.public }));
      },
    });
    const updates = e.updates;
    expect(errorsOf(e.board)[0]?.message).toContain("newer than this hub");
    // Before its Yes to the hub's key (in setup) it hears no image signed by that key: it would
    // refuse it, and its Yes to going back would do nothing. After it, the list follows.
    const versions = {
      t: "lifeline" as const,
      v: PROTOCOL_VERSION,
      oldest: OLDEST_FULL_VERSION,
      hub: "0.0.0",
    };
    expect(lifelineOf(e.board)).toEqual([
      { ...versions, firmware: [] },
      {
        ...versions,
        firmware: [{ board: BOARD_C6, version: "0.2.0", order: 0, image: fw.sha256 }],
      },
    ]);
    // The shrimp trusts the hub's key (its Yes in setup), then the owner's Yes to "back to the
    // hub's firmware": `update-request`. The hub offers it as the owner's command; it goes back.
    e.board.sayRaw({ t: "update-request", image: fw.sha256 });
    await settle(400);
    const offer = e.board.fromHub.filter((m) => m.t === "update").at(-1);
    expect(offer).toMatchObject({ t: "update", id: 7, origin: "owner" });
    expect(e.log.some((l) => l.includes("asks for the hub's firmware 0.2.0"))).toBe(true);
    expect(e.rx.running).toEqual({ order: 0, sha256: fw.sha256 });
    expect(updates.session(7)?.phase).toBe("proven");
    // An image the hub does not have: nothing is offered, a line in the log, and the shrimp
    // hears why in words (its screen says it). Asked again at once: not yet, unread.
    e.clock.advance(REQUEST_MS);
    e.board.sayRaw({ t: "update-request", image: "22".repeat(32) });
    await settle(5);
    expect(e.log.at(-1)).toContain("which this hub does not have to offer");
    expect(errorsOf(e.board).at(-1)).toEqual({
      t: "error",
      code: "update",
      message: REFUSED.gone,
    });
    e.board.sayRaw({ t: "update-request", image: "22".repeat(32) });
    await settle(5);
    expect(errorsOf(e.board).at(-1)?.message).toBe(REFUSED.tooSoon);
  });

  test("the hub never offers firmware newer than it understands", async () => {
    const e = await setup();
    const img = checkImage(e.image);
    if (!img.ok) throw new Error(img.error);
    const fields = manifestFor(img.image, { version: "0.9.0", order: 9 });
    if (!fields.ok) throw new Error(fields.error);
    const path = join(e.dir, "newer.manifest");
    writeFileSync(
      path,
      signManifest({ ...fields.fields, protocol: PROTOCOL_VERSION + 1 }, e.hubKey.seed),
    );
    expect(await e.run({ manifest: path })).toBe(1);
    expect(e.out.at(-1)).toBe(
      `ERR the image speaks protocol version ${PROTOCOL_VERSION + 1}, newer than this hub understands (${PROTOCOL_VERSION}): update the hub first (the hub leads, the firmware follows)`,
    );
    expect(e.board.fromHub.some((m) => m.t === "update")).toBe(false);
    // Nor as its own firmware on the lifeline.
    const fw = hubFirmwareDir({ protocol: PROTOCOL_VERSION + 1 });
    fw.sign(e.hubKey.seed);
    const lines: string[] = [];
    const hf = new HubFirmware(
      fw.dir,
      () => ({ release: [], hub: e.hubKey.public }),
      (l) => lines.push(l),
    );
    expect(hf.lifelineImages()).toEqual([]);
    expect(lines[0]).toContain("newer than this hub understands");
  });

  test("hello's image and order: what runs, as the shrimp says it", async () => {
    const running = { order: 3, sha256: "11".repeat(32) };
    const e = await setup({
      running,
      helloExtra: { firmware: "0.3.0+1111111", image: running.sha256, order: running.order },
    });
    // The record follows what it says (what `device list` shows), with no update by this hub.
    expect(e.updates.records.get(e.key.key)).toEqual({
      order: 3,
      sha256: running.sha256,
      version: "0.3.0",
    });
    expect(firmwareLine(e.updates.records.get(e.key.key)!)).toBe(
      "OpenShrimp 0.3.0 · firmware 1111111",
    );
    // An older image is a downgrade, seen from its hello alone.
    expect(await e.run()).toBe(1);
    expect(e.out.at(-1)).toContain("is older than what desk runs (0.3.0, order 3)");
  });

  test("an unknown message is answered, never fatal: in full and on the lifeline", async () => {
    const full = await setup({ trustHub: false });
    full.board.sayRaw({ t: "from-the-future", x: 1 });
    await settle(5);
    expect(errorsOf(full.board).at(-1)).toMatchObject({ code: "invalid" });
    expect(errorsOf(full.board).at(-1)?.fatal).toBeUndefined();
    expect(full.board.handle).not.toBeNull();
    const life = await setup({ trustHub: false, helloExtra: { v: PROTOCOL_VERSION + 5 } });
    life.board.sayRaw({ t: "from-the-future", x: 1 });
    await settle(5);
    expect(errorsOf(life.board).at(-1)).toMatchObject({ code: "version" });
    expect(errorsOf(life.board).at(-1)?.fatal).toBeUndefined();
    expect(life.hub.connectedDevices()).toHaveLength(1);
  });

  test("the lifeline still signs in: a bad signature is refused as ever", async () => {
    const e = await setup({ trustHub: false });
    const hash = crypto.getRandomValues(new Uint8Array(32));
    const sent: string[] = [];
    const handle = e.hub.connect({
      send: (t) => sent.push(t),
      sendBinary: () => {},
      close: () => {},
      secure: { hash },
    });
    const h = signedHelloV3(e.key, e.hub.hubId, new Uint8Array(32), { v: 9, device: "board" });
    handle.receive(encode(h));
    e.clock.advance(5_000);
    expect(sent.some((t) => t.includes('"sign-in"') && t.includes('"fatal":true'))).toBe(true);
    expect(sent.some((t) => t.includes('"lifeline"'))).toBe(false);
  });

  test("how the firmware is shown", () => {
    expect(firmwareLine({ version: "0.3.0", sha256: "5c25cc2" + "0".repeat(57) })).toBe(
      "OpenShrimp 0.3.0 · firmware 5c25cc2",
    );
    expect(firmwareLine({ version: "", sha256: "5c25cc2" + "0".repeat(57) })).toBe(
      "firmware 5c25cc2",
    );
    expect(firmwareLine({ firmware: "0.2.4+fcc375f" })).toBe('firmware "0.2.4+fcc375f"');
  });
});

// ---------- review of #197 (failing tests: each names what it guards) ----------

describe("review #197", () => {
  /** The hub's firmware on a hub that signs it, and a shrimp that runs something newer. */
  async function newerShrimp(o: { v?: number; loads?: { n: number } } = {}) {
    const fw = hubFirmwareDir({ version: "0.2.0", order: 0 });
    const running = { order: 3, sha256: "11".repeat(32) };
    const e = await setup({
      running,
      helloExtra: {
        ...(o.v !== undefined ? { v: o.v } : {}),
        image: running.sha256,
        order: running.order,
      },
      hubFirmware: (k) => {
        fw.sign(k.seed);
        const hf = new HubFirmware(fw.dir, () => ({ release: [], hub: k.public }));
        const images = hf.images.bind(hf);
        // Count how often the hub reads and hashes the image itself.
        hf.images = () =>
          images().map((i) => ({
            ...i,
            load: () => {
              if (o.loads) o.loads.n++;
              return i.load();
            },
          }));
        return hf;
      },
    });
    return { e, fw };
  }

  test("update-request from a shrimp the hub serves fully is refused: the owner's Yes exists only on the lifeline", async () => {
    // ADR 0015, section 2: downgrades only by the CLI or "the explicit Yes of 'Your hub is
    // older'"; that screen exists only on the lifeline. A fully served shrimp has no such Yes,
    // yet the hub turns its `update-request` into an `origin: owner` downgrade offer.
    const { e, fw } = await newerShrimp();
    expect(lifelineOf(e.board)).toEqual([]);
    e.board.deaf = true;
    e.board.sayRaw({ t: "update-request", image: fw.sha256 });
    await settle(20);
    expect(e.board.fromHub.some((m) => m.t === "update")).toBe(false);
  });

  test("a shrimp on the lifeline is not online for asks or a hand-over: it shows none of them", async () => {
    // The phone app lists an approval as also showing on `desk`, and allows a hand-over to it,
    // while the lifeline keeps every widget and ask off its screen.
    const e = await setup({ trustHub: false, helloExtra: { v: PROTOCOL_VERSION + 2 } });
    expect(e.hub.connectedDevices()).toMatchObject([{ name: "desk", lifeline: true }]);
    const state = new OwnerState({ hub: e.hub } as unknown as StateSources);
    expect(state.onlineShrimps()).toEqual([]);
  });

  test("update-request spam from one shrimp makes the hub read and hash its image once, not per message", async () => {
    const loads = { n: 0 };
    const { e, fw } = await newerShrimp({ v: PROTOCOL_VERSION + 2, loads });
    e.board.deaf = true; // the first offer stays under way
    for (let i = 0; i < 20; i++) e.board.sayRaw({ t: "update-request", image: fw.sha256 });
    await settle(30);
    expect(e.board.fromHub.filter((m) => m.t === "update")).toHaveLength(1);
    expect(loads.n).toBeLessThanOrEqual(1);
  });
  // After the review: what the five tests above do not pin.
  test("every refusal of update-request reaches the shrimp in words, for its screen", async () => {
    const full = await newerShrimp();
    full.e.board.sayRaw({ t: "update-request", image: full.fw.sha256 });
    await settle(5);
    expect(errorsOf(full.e.board).at(-1)).toEqual({
      t: "error",
      code: "update",
      message: ONLY_NEWER,
    });
    expect(full.e.log.at(-1)).toContain("refused, it is served fully");
    // On the lifeline but older than the hub: it hears no image, and may not ask for one.
    const older = await setup({ trustHub: false, helloExtra: { v: OLDEST_FULL_VERSION - 1 } });
    expect(lifelineOf(older.board).at(-1)?.firmware).toEqual([]);
    older.board.sayRaw({ t: "update-request", image: "22".repeat(32) });
    await settle(5);
    expect(errorsOf(older.board).at(-1)?.message).toBe(ONLY_NEWER);
  });

  test("a shrimp that does not trust the hub's key hears none of its images, and its ask says why", async () => {
    const fw = hubFirmwareDir({ version: "0.2.0", order: 0 });
    const e = await setup({
      trustHub: false,
      running: { order: 3, sha256: "11".repeat(32) },
      helloExtra: { v: PROTOCOL_VERSION + 2, image: "11".repeat(32), order: 3 },
      hubFirmware: (k) => {
        fw.sign(k.seed);
        return new HubFirmware(fw.dir, () => ({ release: [], hub: k.public }));
      },
    });
    expect(lifelineOf(e.board).map((m) => m.firmware)).toEqual([[]]);
    e.board.sayRaw({ t: "update-request", image: fw.sha256 });
    await settle(5);
    expect(errorsOf(e.board).at(-1)?.message).toBe(REFUSED.untrusted);
    expect(e.board.fromHub.some((m) => m.t === "update")).toBe(false);
  });

  test("the hub's firmware folder: no links, sizes before bytes, read once while nothing changes", () => {
    const fw = hubFirmwareDir({ version: "0.2.0" });
    const key = { seed: new Uint8Array(32).fill(7) };
    fw.sign(key.seed);
    const lines: string[] = [];
    const hf = new HubFirmware(
      fw.dir,
      () => ({ release: [publicKeyOf(key.seed)], hub: null }),
      (l) => lines.push(l),
    );
    const first = hf.images();
    expect(first.map((i) => i.sha256)).toEqual([fw.sha256]);
    // Nothing changed: the same entry, not read again.
    expect(hf.images()[0]).toBe(first[0]!);
    // A newer file: read again.
    utimesSync(join(fw.dir, `${BOARD_C6}.manifest`), new Date(), new Date(Date.now() + 5000));
    expect(hf.images()[0]).not.toBe(first[0]!);
    // A manifest that is a link: not followed.
    const real = join(fw.dir, "elsewhere");
    renameSync(join(fw.dir, `${BOARD_C6}.manifest`), real);
    symlinkSync(real, join(fw.dir, `${BOARD_C6}.manifest`));
    expect(hf.images()).toEqual([]);
    expect(lines.at(-1)).toContain("is a symbolic link");
    // A manifest of the wrong size: not read at all.
    rmSync(join(fw.dir, `${BOARD_C6}.manifest`));
    writeFileSync(join(fw.dir, `${BOARD_C6}.manifest`), new Uint8Array(300_000));
    expect(hf.images()).toEqual([]);
    expect(lines.at(-1)).toContain("has 300000 bytes, not the 256 of a manifest");
  });

  test("every refusal fits the line under the headline (the core's WORDS_CHARS)", () => {
    const vectors = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../../crates/shrimp-core/src/update/lifeline-vectors.json"),
        "utf8",
      ),
    );
    expect(REFUSED_CHARS).toBe(vectors.wordsChars);
    for (const w of Object.values(REFUSED)) {
      expect(w.length, w).toBeLessThanOrEqual(REFUSED_CHARS);
      // Plain characters only: the screen shows them as they are.
      expect(w, w).toMatch(/^[A-Za-z0-9 .,:'-]+$/);
    }
  });

  test("what a shrimp says of itself is escaped in device list and the log", () => {
    expect(firmwareLine({ firmware: "0.2\u001b[31m\nOK+fcc375f" })).toBe(
      'firmware "0.2\\u{1b}[31m\\u{a}OK+fcc375f"',
    );
    expect(firmwareLine({ version: "0.3\u0007", sha256: "5c25cc2" + "0".repeat(57) })).toBe(
      "OpenShrimp 0.3\\u{7} · firmware 5c25cc2",
    );
  });

  test("a simulator hears none of the hub's images, and its ask is refused, unless the hub runs with --dev", async () => {
    // "Newer than the hub" is the device's own claim: the owner's builds do not go to a
    // simulator (`firmware` `lab…`) that makes it.
    const fw = hubFirmwareDir({ version: "0.2.0", order: 0 });
    const e = await setup({
      running: { order: 3, sha256: "11".repeat(32) },
      helloExtra: {
        v: PROTOCOL_VERSION + 2,
        firmware: "lab-sim",
        image: "11".repeat(32),
        order: 3,
      },
      hubFirmware: (k) => {
        fw.sign(k.seed);
        return new HubFirmware(fw.dir, () => ({ release: [], hub: k.public }));
      },
    });
    expect(lifelineOf(e.board).every((m) => m.firmware.length === 0)).toBe(true);
    e.board.sayRaw({ t: "update-request", image: fw.sha256 });
    await settle(5);
    expect(errorsOf(e.board).at(-1)?.message).toBe(REFUSED.simulator);
    expect(e.board.fromHub.some((m) => m.t === "update")).toBe(false);
  });

  test("a shrimp that keeps asking hears every refusal, the log says it once a while", async () => {
    const { e, fw } = await newerShrimp();
    const before = e.log.length;
    for (let i = 0; i < 20; i++) e.board.sayRaw({ t: "update-request", image: fw.sha256 });
    await settle(20);
    expect(errorsOf(e.board).filter((m) => m.code === "update")).toHaveLength(20);
    const lines = e.log.slice(before).filter((l) => l.includes("asks for the hub's firmware"));
    expect(lines).toHaveLength(1);
    // After the window: one more line, with how many it left out.
    e.clock.advance(REQUEST_MS);
    e.board.sayRaw({ t: "update-request", image: fw.sha256 });
    await settle(5);
    expect(e.log.at(-1)).toContain("(19 more left out of the log)");
  });

  test("the phone app shows a shrimp on the lifeline as connected for updates only", async () => {
    const e = await setup({ trustHub: false, helloExtra: { v: PROTOCOL_VERSION + 2 } });
    const state = new OwnerState({ hub: e.hub } as unknown as StateSources);
    expect(state.shrimps()).toMatchObject([{ name: "desk", online: false, updatesOnly: true }]);
  });
});
