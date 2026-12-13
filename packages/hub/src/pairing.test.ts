import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkSync } from "@openshrimp/link/bun";
import {
  fromBase64url,
  PAIRING_CONTEXT,
  parsePairHubMessage,
  PROTOCOL_VERSION,
  signInPayload,
  toBase64url,
  type PairHubMessage,
} from "@openshrimp/protocol";
import { z } from "zod";
import { deviceCommand } from "./device-cli.ts";
import { DeviceStore } from "./devices.ts";
import { loadLinkKey } from "./link-key.ts";
import { FLOW_IDLE_MS } from "./pair-api.ts";
import {
  MAX_FAILURES,
  Pairing,
  STEP_TIMEOUT_MS,
  WINDOW_MS,
  type NewDevice,
  type PairingEvent,
  type PairingFlow,
  type PairingSecret,
} from "./pairing.ts";
import { serve, type ServeOptions } from "./server.ts";
import { deviceKey, ManualClock, ReferenceDevice, SecureDevice, waitFor } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";
import { FirmwareTrustAsks, keyFingerprint, keyIdHex } from "./update/trust.ts";

// The pairing core (#125) on its own, with a scripted flow and the device's side of the PAKE
// from the same WebAssembly the simulator runs; then the hub's rules around it (--dev, the
// local key, the loopback API) over real sockets; then the device store's rollback promise.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** A flow whose secret and name the test hands over. */
class ScriptedFlow implements PairingFlow {
  readonly events: PairingEvent[] = [];
  secrets: ((s: PairingSecret) => void)[] = [];
  names: ((n: string) => void)[] = [];
  secret(): Promise<PairingSecret> {
    return new Promise((r) => this.secrets.push(r));
  }
  name(_d: NewDevice): Promise<string> {
    return new Promise((r) => this.names.push(r));
  }
  report(e: PairingEvent) {
    this.events.push(e);
  }
  kinds = () => this.events.map((e) => e.kind);
}

function rig(
  paired: Map<string, string> = new Map(),
  extra: Pick<ConstructorParameters<typeof Pairing>[0], "firmwareKey" | "onFirmwareKey"> = {},
) {
  const clock = new ManualClock();
  const lines: string[] = [];
  const hubId = new Uint8Array(randomBytes(16));
  const pairing = new Pairing({
    hubId,
    lookup: (k) => (paired.has(k) ? { name: paired.get(k)! } : null),
    clock,
    log: (l) => lines.push(l),
    ...extra,
  });
  const flow = new ScriptedFlow();
  /** A device in pair mode: the channel the transport would hand over, and its side. */
  const device = () => {
    const hash = new Uint8Array(randomBytes(32));
    const sent: PairHubMessage[] = [];
    let closed = false;
    const slot = pairing.claim("loopback, from 127.0.0.1");
    if (!slot) return null;
    const session = slot.start({
      hash,
      where: "loopback, from 127.0.0.1",
      send: (m) => sent.push(m),
      close: () => (closed = true),
    });
    const code = linkSync().drawCode();
    const key = deviceKey();
    let pake: ReturnType<ReturnType<typeof linkSync>["DevicePake"]["reply"]> | null = null;
    return {
      hash,
      sent,
      code,
      key,
      session,
      closed: () => closed,
      last: () => sent.at(-1),
      /** Answer the hub's pake-start with this device's code. */
      reply(withCode = code) {
        const start = sent.find((m) => m.t === "pake-start")!;
        if (start.t !== "pake-start") throw new Error("no pake-start");
        pake = linkSync().DevicePake.reply(
          "code",
          new TextEncoder().encode(withCode),
          hash,
          fromBase64url(start.m)!,
        );
        session.receive(
          JSON.stringify({
            t: "pake-reply",
            m: toBase64url(pake.message),
            mac: toBase64url(pake.mac),
          }),
        );
      },
      /** Check the hub's mac, then say who it is (signed over h with the pairing separator). */
      identify(o: { context?: string; hash?: Uint8Array } = {}) {
        const confirm = sent.find((m) => m.t === "pake-confirm");
        if (confirm?.t === "pake-confirm") pake!.confirm(fromBase64url(confirm.mac)!);
        const payload = signInPayload({
          v: PROTOCOL_VERSION,
          hubId,
          nonce: o.hash ?? hash,
          key: fromBase64url(key.key)!,
          context: (o.context ?? PAIRING_CONTEXT) as typeof PAIRING_CONTEXT,
        });
        session.receive(
          JSON.stringify({
            t: "pair",
            v: PROTOCOL_VERSION,
            device: "lab-sim-1",
            profile: "square-240",
            firmware: "lab-sim",
            key: key.key,
            sig: toBase64url(key.sign(payload)),
          }),
        );
      },
    };
  };
  return { clock, lines, pairing, flow, device, hubId, paired };
}

/** Let promise callbacks run. */
const tick = () => Bun.sleep(1);

describe("the pairing core: the window, the session, the limits", () => {
  test("no window: a pair-mode connection gets no slot (the transport refuses it silently)", () => {
    const { device } = rig();
    expect(device()).toBeNull();
  });

  test("the right code: pake-start, the device's mac, pake-confirm, then pair; stored, paired; the window closes", async () => {
    const r = rig();
    r.pairing.open(r.flow);
    const d = r.device()!;
    expect(r.flow.kinds()).toEqual(["open", "asking"]);
    r.flow.secrets[0]!({ via: "code", digits: d.code });
    await tick();
    expect(d.last()).toMatchObject({ t: "pake-start", via: "code" });
    expect(r.flow.kinds().at(-1)).toBe("checking");
    d.reply();
    expect(d.last()?.t).toBe("pake-confirm");
    d.identify();
    const matched = r.flow.events.at(-1)!;
    expect(matched).toMatchObject({
      kind: "matched",
      device: {
        key: d.key.key,
        fingerprint: d.key.fingerprint,
        firmware: "lab-sim",
        via: "code",
      },
    });
    // The flow stores it (the CLI writes devices.json), then names it.
    r.paired.set(d.key.key, "desk");
    r.flow.names[0]!("desk");
    await tick();
    expect(d.last()).toEqual({ t: "paired", name: "desk" });
    expect(r.flow.kinds().slice(-2)).toEqual(["paired", "closed"]);
    expect(r.pairing.isOpen).toBe(false);
    // The hub closes the link a moment later if the device does not.
    r.clock.advance(5000);
    expect(d.closed()).toBe(true);
    // The code is never logged.
    expect(r.lines.join("\n")).not.toContain(d.code);
  });

  test("paired carries the hub's firmware key, inside the channel, and the hub expects the answer", async () => {
    const fw = new Uint8Array(32).fill(5);
    const offered: [string, string, Uint8Array | null][] = [];
    const r = rig(new Map(), {
      firmwareKey: () => fw,
      onFirmwareKey: (k, n, key) => offered.push([k, n, key]),
    });
    r.pairing.open(r.flow);
    const d = r.device()!;
    r.flow.secrets[0]!({ via: "code", digits: d.code });
    await tick();
    d.reply();
    d.identify();
    r.paired.set(d.key.key, "desk");
    r.flow.names[0]!("desk");
    await tick();
    expect(d.last()).toEqual({
      t: "paired",
      name: "desk",
      fwkey: toBase64url(fw),
    });
    expect(parsePairHubMessage(JSON.stringify(d.last())).ok).toBe(true);
    expect(offered).toEqual([[d.key.key, "desk", fw]]);
    // The CLI prints the key's fingerprint, the same the shrimp's question shows.
    expect(r.flow.events.find((e) => e.kind === "paired")).toMatchObject({
      firmwareKey: keyFingerprint(fw),
    });
    // Nothing before both confirmations: a wrong code never hears the key.
    const r2 = rig(new Map(), { firmwareKey: () => fw });
    r2.pairing.open(r2.flow);
    const d2 = r2.device()!;
    r2.flow.secrets[0]!({
      via: "code",
      digits: d2.code === "000000" ? "111111" : "000000",
    });
    await tick();
    d2.reply();
    expect(d2.sent.some((m) => m.t === "paired")).toBe(false);
    expect(JSON.stringify(d2.sent)).not.toContain(toBase64url(fw));
  });

  // Second review of #194: the hub forgets what a shrimp said about its firmware key only when
  // `paired` carried a key (`onFirmwareKey`). A pairing while the hub has no key to hand (no
  // secret store at that moment, the key not read yet) writes a new pin on the shrimp, which drops
  // its kept key (`store::save`), but the hub's record still says "trusted": `device update` then
  // passes the hub's check and the owner hears nothing about trusting again.
  test("review2: pairing again while the hub has no firmware key still forgets what the shrimp said", async () => {
    const asks = new FirmwareTrustAsks(new ManualClock(), () => {});
    const fw = new Uint8Array(32).fill(5);
    const r = rig(new Map(), {
      firmwareKey: () => null,
      onFirmwareKey: (k, n, key) => asks.offeredAtPairing(k, n, key),
    });
    r.pairing.open(r.flow);
    const d = r.device()!;
    // The shrimp said Yes to the hub's key in an earlier binding.
    asks.records.set(d.key.key, keyIdHex(fw));
    r.flow.secrets[0]!({ via: "code", digits: d.code });
    await tick();
    d.reply();
    d.identify();
    r.paired.set(d.key.key, "desk");
    r.flow.names[0]!("desk");
    await tick();
    expect(d.last()).toEqual({ t: "paired", name: "desk" });
    expect(asks.trusts(d.key.key, keyIdHex(fw))).toBe("none");
  });

  test("one at a time: a second shrimp gets no slot until the first one's session ends", async () => {
    const r = rig();
    r.pairing.open(r.flow, { keepOpen: true });
    const a = r.device()!;
    expect(r.device()).toBeNull();
    a.session.closed();
    expect(r.flow.kinds().at(-1)).toBe("dropped");
    expect(r.device()).not.toBeNull();
  });

  test("a wrong code: pake-fail, one attempt gone; three close the window", async () => {
    const r = rig();
    r.pairing.open(r.flow);
    for (let i = 1; i <= MAX_FAILURES; i++) {
      const d = r.device()!;
      r.flow.secrets.at(-1)!({ via: "code", digits: d.code });
      await tick();
      // The device drew another code than the one typed.
      d.reply(String((Number(d.code) + 1) % 1e6).padStart(6, "0"));
      expect(d.last()).toEqual({ t: "pake-fail" });
      expect(d.closed()).toBe(true);
      expect(r.flow.events.find((e) => e.kind === "wrong-code" && e.failures === i)).toMatchObject({
        left: MAX_FAILURES - i,
      });
    }
    expect(r.flow.events.at(-1)).toEqual({
      kind: "closed",
      reason: "failures",
    });
    expect(r.pairing.isOpen).toBe(false);
    expect(r.device()).toBeNull();
  });

  test("the identity must be signed over this link's h with the pairing separator", async () => {
    for (const bad of [
      { context: "openshrimp/device-sign-in" },
      { hash: new Uint8Array(randomBytes(32)) },
    ]) {
      const r = rig();
      r.pairing.open(r.flow);
      const d = r.device()!;
      r.flow.secrets[0]!({ via: "code", digits: d.code });
      await tick();
      d.reply();
      d.identify(bad);
      expect(d.last()).toEqual({ t: "pake-fail" });
      expect(r.flow.kinds()).toContain("wrong-code");
      expect(r.flow.kinds()).not.toContain("matched");
    }
  });

  test("out of order (pair before pake-confirm) ends the attempt without counting it", async () => {
    const r = rig();
    r.pairing.open(r.flow);
    const d = r.device()!;
    d.identify();
    expect(d.closed()).toBe(true);
    expect(r.flow.kinds()).toEqual(["open", "asking", "dropped"]);
    expect(r.pairing.isOpen).toBe(true);
  });

  test("a device that does not answer pake-start in time is dropped, not counted", async () => {
    const r = rig();
    r.pairing.open(r.flow);
    const d = r.device()!;
    r.flow.secrets[0]!({ via: "code", digits: d.code });
    await tick();
    r.clock.advance(STEP_TIMEOUT_MS + 1);
    expect(d.closed()).toBe(true);
    expect(r.flow.kinds().at(-1)).toBe("dropped");
  });

  test("the name must be the one in the store before the device hears paired", async () => {
    const r = rig();
    r.pairing.open(r.flow);
    const d = r.device()!;
    r.flow.secrets[0]!({ via: "code", digits: d.code });
    await tick();
    d.reply();
    d.identify();
    r.flow.names[0]!("desk"); // nothing stored
    await tick();
    expect(d.sent.some((m) => m.t === "paired")).toBe(false);
    expect(d.closed()).toBe(true);
  });

  test("the window: five minutes, its session ends with it; kept open after a pairing with keepOpen", async () => {
    const r = rig();
    r.pairing.open(r.flow);
    const d = r.device()!;
    r.clock.advance(WINDOW_MS);
    expect(r.flow.events.at(-1)).toEqual({ kind: "closed", reason: "time" });
    expect(d.closed()).toBe(true);
    const k = rig();
    k.pairing.open(k.flow, { keepOpen: true });
    const e = k.device()!;
    k.flow.secrets[0]!({ via: "code", digits: e.code });
    await tick();
    e.reply();
    e.identify();
    k.paired.set(e.key.key, "a");
    k.flow.names[0]!("a");
    await tick();
    expect(k.pairing.isOpen).toBe(true);
    expect(k.device()).not.toBeNull();
  });

  test("one window at a time", () => {
    const r = rig();
    expect(r.pairing.open(r.flow).ok).toBe(true);
    expect(r.pairing.open(new ScriptedFlow())).toEqual({
      ok: false,
      error: "a pairing window is open already",
    });
  });
});

// ---------- the hub around it ----------

function hub(opts: Partial<ServeOptions> = {}) {
  const config = mkdtempSync(join(tmpdir(), "openshrimp-pairing-"));
  const data = mkdtempSync(join(tmpdir(), "openshrimp-pairing-data-"));
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  const lines: string[] = [];
  const devices = new DeviceStore(config);
  const serving = serve({
    port: 0,
    tokens: new TokenStore(config),
    devices,
    linkKey: loadLinkKey(config),
    dataDir: data,
    builtins: false,
    log: (l) => lines.push(l),
    version: "test",
    signInFailDelayMs: 10,
    ...opts,
  });
  cleanups.push(() => serving.stop());
  const key = readFileSync(join(data, "brain", "say.key"), "utf8").trim();
  const api = (path: string, method: string, body?: unknown, token: string | null = key) =>
    fetch(`${serving.url}/api/pair${path}`, {
      method,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    serving,
    devices,
    lines,
    key,
    api,
    url: `ws://127.0.0.1:${serving.port}/device`,
  };
}

describe("without --dev every device pairs (the simulator too)", () => {
  test("an unsigned version 2 device is refused on loopback; under --dev it gets in", async () => {
    const h = hub();
    const r = await ReferenceDevice.connect(h.url, null);
    cleanups.push(() => r.device.close());
    expect(r.verdict).toMatchObject({
      t: "error",
      code: "sign-in",
      fatal: true,
    });
    expect((r.verdict as { message: string }).message).toContain("openshrimp device pair");
    const dev = hub({ dev: true });
    const ok = await ReferenceDevice.connect(dev.url, null);
    cleanups.push(() => ok.device.close());
    expect(ok.verdict).toMatchObject({ t: "welcome" });
  });

  test("an unpaired version 3 key on loopback is not-paired; GET /link-key gives no key", async () => {
    const h = hub();
    const r = await SecureDevice.connect(h.url, h.serving.linkKey.public, deviceKey());
    cleanups.push(() => r.device.close());
    expect(r.verdict).toMatchObject({
      t: "error",
      code: "not-paired",
      fatal: true,
    });
    expect(await (await fetch(`${h.serving.url}/link-key`)).json()).toEqual({
      v: 3,
      dev: false,
    });
  });

  test("a tool on this machine with the local key (voice say) gets in unsigned; a wrong key does not", async () => {
    const h = hub();
    const ok = await ReferenceDevice.connect(h.url, null, {
      headers: { Authorization: `Bearer ${h.key}` },
    });
    cleanups.push(() => ok.device.close());
    expect(ok.verdict).toMatchObject({ t: "welcome" });
    const no = await ReferenceDevice.connect(h.url, null, {
      headers: { Authorization: "Bearer osh_say_nope" },
    });
    cleanups.push(() => no.device.close());
    expect(no.verdict).toMatchObject({ t: "error", code: "sign-in" });
  });

  test("a pairing message on a connect link is fatal", async () => {
    const h = hub();
    const k = deviceKey();
    h.devices.add("desk", k.key);
    const r = await SecureDevice.connect(h.url, h.serving.linkKey.public, k);
    cleanups.push(() => r.device.close());
    expect(r.verdict).toMatchObject({ t: "welcome" });
    r.device.sendFrame(r.device.link!.sealText(JSON.stringify({ t: "pair" })));
    const e = await r.device.until((m) => m.t === "error");
    expect(e).toMatchObject({ code: "invalid", fatal: true });
  });

  test("pair mode: silent while no window is open; a window lets one shrimp in and sends the hub's key", async () => {
    const h = hub();
    const none = await SecureDevice.open(h.url, { mode: "pair" });
    cleanups.push(() => none.close());
    expect(none.intro).toBeNull();
    expect(await h.api("", "POST", {}).then((r) => r.status)).toBe(200);
    const a = await SecureDevice.open(h.url, { mode: "pair" });
    cleanups.push(() => a.close());
    expect(a.intro).toMatchObject({ t: "hub", v: 3 });
    // A second shrimp while the first holds the slot: no reply.
    const b = await SecureDevice.open(h.url, { mode: "pair" });
    cleanups.push(() => b.close());
    expect(b.intro).toBeNull();
    // The first goes away (a page reloaded): the slot is free for the next.
    await a.close();
    // The close reaches the hub over the socket: wait for it, not for a fixed time.
    await waitFor(
      () => h.lines.includes("pairing: the attempt ended (the link closed)"),
      "the hub to see the close",
    );
    const c = await SecureDevice.open(h.url, { mode: "pair" });
    cleanups.push(() => c.close());
    expect(c.intro).toMatchObject({ t: "hub" });
  });
});

describe("the window notice (#132): a board paired the old way learns that it may pair", () => {
  test("signed version 2 devices hear the window open and close, also after a welcome; encrypted ones do not", async () => {
    const h = hub();
    const desk = deviceKey();
    const sim = deviceKey();
    h.devices.add("desk", desk.key);
    h.devices.add("simulator", sim.key);
    const v2 = await ReferenceDevice.connect(h.url, desk);
    cleanups.push(() => v2.device.close());
    expect(v2.verdict).toMatchObject({ t: "welcome", v: 2 });
    const v3 = await SecureDevice.connect(h.url, h.serving.linkKey.public, sim);
    cleanups.push(() => v3.device.close());
    expect(v3.verdict).toMatchObject({ t: "welcome", v: 3 });
    expect(v2.device.messages.some((m) => m.t === "pairing")).toBe(false);

    expect((await h.api("", "POST", {})).status).toBe(200);
    expect(await v2.device.until((m) => m.t === "pairing")).toEqual({
      t: "pairing",
      open: true,
    });
    // A version 2 board that connects while the window is open hears it after its welcome.
    await v2.device.close();
    const again = await ReferenceDevice.connect(h.url, desk);
    cleanups.push(() => again.device.close());
    const after = await again.device.until((m) => m.t === "pairing");
    expect(after).toEqual({ t: "pairing", open: true });
    const order = again.device.messages.map((m) => m.t);
    expect(order.indexOf("welcome")).toBeLessThan(order.indexOf("pairing"));

    expect((await h.api("", "DELETE")).status).toBe(200);
    expect(await again.device.until((m) => m.t === "pairing" && !m.open, 2000)).toEqual({
      t: "pairing",
      open: false,
    });
    // The encrypted device is paired already: nothing to hear.
    await Bun.sleep(20);
    expect(v3.device.messages.some((m) => m.t === "pairing")).toBe(false);
  });

  test("an unsigned version 2 device (the dev simulator) hears nothing", async () => {
    const h = hub({ dev: true });
    const r = await ReferenceDevice.connect(h.url, null);
    cleanups.push(() => r.device.close());
    expect(r.verdict).toMatchObject({ t: "welcome" });
    expect((await h.api("", "POST", {})).status).toBe(200);
    await Bun.sleep(30);
    expect(r.device.messages.some((m) => m.t === "pairing")).toBe(false);
  });
});

describe("paired by code: the encrypted link only (no way back to clear text)", () => {
  const info = {
    via: "code" as const,
    device: "desk",
    profile: "square-240",
    firmware: "0.1.0",
  };

  test("a key paired by code is refused on version 2 (loopback and LAN) as an unknown key is; version 3 gets in", async () => {
    const h = hub({ lan: { hostname: "127.0.0.1", port: 0 } });
    const desk = deviceKey();
    const stranger = deviceKey();
    h.devices.pair("desk", desk.key, info);
    for (const url of [h.url, h.serving.lanUrl!]) {
      const r = await ReferenceDevice.connect(url, desk);
      cleanups.push(() => r.device.close());
      // Exactly what a key the hub has never seen hears: nothing tells it apart.
      const unknown = await ReferenceDevice.connect(url, stranger);
      cleanups.push(() => unknown.device.close());
      expect(r.verdict).toEqual({
        t: "error",
        code: "not-paired",
        message: `not paired: key ${desk.fingerprint}`,
        fatal: true,
      });
      expect(unknown.verdict).toMatchObject({
        t: "error",
        code: "not-paired",
        fatal: true,
      });
      const v3 = await SecureDevice.connect(url, h.serving.linkKey.public, desk);
      cleanups.push(() => v3.device.close());
      expect(v3.verdict).toMatchObject({ t: "welcome", v: 3, name: "desk" });
      await v3.device.close();
    }
    // One line per refused connection, naming the device; the whole key is never logged.
    const refused = h.lines.filter((l) =>
      l.includes("desk: paired for the encrypted link; the old link is refused"),
    );
    expect(refused).toHaveLength(2);
    expect(refused[0]).toContain("loopback");
    expect(refused[1]).toContain("LAN");
    for (const l of h.lines) expect(l).not.toContain(desk.key);
  });

  test("a key added by hand keeps version 2 (the old way), on loopback and the LAN", async () => {
    const h = hub({ lan: { hostname: "127.0.0.1", port: 0 } });
    const desk = deviceKey();
    h.devices.add("desk", desk.key);
    for (const url of [h.url, h.serving.lanUrl!]) {
      const r = await ReferenceDevice.connect(url, desk);
      cleanups.push(() => r.device.close());
      expect(r.verdict).toMatchObject({ t: "welcome", v: 2, name: "desk" });
      await r.device.close();
    }
    expect(h.lines.some((l) => l.includes("the old link is refused"))).toBe(false);
  });

  test("a board paired the old way, then by code (the desk board): version 2 ends with the pairing", async () => {
    const h = hub();
    const desk = deviceKey();
    h.devices.add("desk", desk.key);
    const before = await ReferenceDevice.connect(h.url, desk);
    cleanups.push(() => before.device.close());
    expect(before.verdict).toMatchObject({ t: "welcome", v: 2 });
    await before.device.close();
    expect(h.devices.pair("other", desk.key, info)).toMatchObject({
      again: true,
      record: { name: "desk", via: "code" },
    });
    const after = await ReferenceDevice.connect(h.url, desk);
    cleanups.push(() => after.device.close());
    expect(after.verdict).toMatchObject({ t: "error", code: "not-paired" });
    // `device remove` and `device add` by hand (a firmware rolled back to version 2 only) opens it again.
    h.devices.remove("desk");
    h.devices.add("desk", desk.key);
    const back = await ReferenceDevice.connect(h.url, desk);
    cleanups.push(() => back.device.close());
    expect(back.verdict).toMatchObject({ t: "welcome", v: 2 });
  });

  test("nothing new is written: the deployed hub's schema reads the file, and `device list` says which link", () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-devices-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DeviceStore(dir);
    const board = deviceKey();
    const hand = deviceKey();
    store.pair("desk", board.key, info);
    store.trust("desk", false);
    store.add("old", hand.key);
    /** The record schema of the hub deployed before this change (PR #144's head), unchanged. */
    const Deployed = z.object({
      version: z.literal(1),
      devices: z.array(
        z.strictObject({
          name: z.string(),
          key: z.string(),
          fingerprint: z.string(),
          added: z.string(),
          lastSeen: z.string().nullable().optional(),
          via: z.enum(["code", "qr"]).optional(),
          pairedAt: z.string().optional(),
          device: z.string().optional(),
          profile: z.string().optional(),
          firmware: z.string().optional(),
          trusted: z.boolean().optional(),
        }),
      ),
    });
    // Strict: not one field the deployed hub does not know.
    const file = Deployed.parse(JSON.parse(readFileSync(store.file, "utf8")));
    expect(file.devices.map((d) => [d.name, d.via ?? "hand"])).toEqual([
      ["desk", "code"],
      ["old", "hand"],
    ]);
    expect(store.lookup(board.key)).toMatchObject({
      name: "desk",
      encryptedOnly: true,
    });
    expect(store.lookup(hand.key)?.encryptedOnly).toBeUndefined();
    const lines: string[] = [];
    deviceCommand(store, "list", undefined, [], (l) => lines.push(l));
    expect(lines[0]).toContain("paired by code");
    expect(lines[0]).toContain("encrypted link only");
    expect(lines[1]).toContain("added by hand");
    expect(lines[1]).toContain("old link allowed");
    // What a shrimp runs, as the hub last heard it (ADR 0015, 5.5): its release and short hash.
    const fw: string[] = [];
    deviceCommand(
      store,
      "list",
      undefined,
      [],
      (l) => fw.push(l),
      (key) =>
        key === board.key
          ? { order: 7, sha256: `5c25cc2${"0".repeat(57)}`, version: "0.3.0" }
          : null,
    );
    expect(fw[0]).toContain("  OpenShrimp 0.3.0 · firmware 5c25cc2  key ");
    expect(fw[1]).not.toContain("firmware");
  });
});

describe("the CLI's way in: /api/pair on loopback with the local key", () => {
  test("/health behind an --allow-host name says only that this is a hub", async () => {
    const h = hub({ allowHosts: ["shrimp.example.ts.net"] });
    const far = await (
      await fetch(`${h.serving.url}/health`, {
        headers: { Host: "shrimp.example.ts.net" },
      })
    ).json();
    expect(far).toEqual({
      ok: true,
      service: "openshrimp-hub",
      version: "test",
    });
    const near = (await (await fetch(`${h.serving.url}/health`)).json()) as Record<string, unknown>;
    expect(near).toMatchObject({
      service: "openshrimp-hub",
      connections: [],
      talk: "idle",
    });
  });

  test("a request through a proxy may not open the window, even with the local key and Host 127.0.0.1", async () => {
    const h = hub({ allowHosts: ["shrimp.example.ts.net"] });
    const proxies: Record<string, string>[] = [
      { Host: "shrimp.example.ts.net" },
      { "X-Forwarded-For": "100.64.0.9" },
      { "Tailscale-User-Login": "someone@example.com" },
    ];
    for (const headers of proxies) {
      const r = await fetch(`${h.serving.url}/api/pair`, {
        method: "POST",
        headers: { Authorization: `Bearer ${h.key}`, ...headers },
        body: "{}",
      });
      expect(r.status).toBe(403);
    }
    expect(h.serving.pairing.isOpen).toBe(false);
  });

  test("no key or a token: 403; one window at a time; codes are six digits; nobody asks yet: 409", async () => {
    const h = hub();
    expect((await h.api("", "POST", {}, null)).status).toBe(403);
    const { token } = new TokenStore(mkdtempSync(join(tmpdir(), "osh-t-"))).create("x");
    expect((await h.api("", "POST", {}, token)).status).toBe(403);
    const opened = await h.api("", "POST", {});
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({
      hubId: toBase64url(h.serving.hub.hubId),
    });
    expect((await h.api("", "POST", {})).status).toBe(409);
    expect((await h.api("/code", "POST", { code: "12345" })).status).toBe(400);
    expect((await h.api("/code", "POST", { code: "123 456" })).status).toBe(409);
    expect((await h.api("", "DELETE")).status).toBe(200);
    expect(h.serving.pairing.isOpen).toBe(false);
    expect(h.lines).toContain("pairing: window closed (ended)");
  });

  test("the window closes when the CLI stops asking (it died)", async () => {
    const clock = new ManualClock(Date.now());
    const h = hub({ clock });
    expect((await h.api("", "POST", {})).status).toBe(200);
    clock.advance(FLOW_IDLE_MS - 1000);
    expect(h.serving.pairing.isOpen).toBe(true);
    const ev = (await (await h.api("/events?after=0&wait=0", "GET")).json()) as {
      events: { kind: string }[];
    };
    expect(ev.events.map((e) => e.kind)).toEqual(["open"]);
    clock.advance(FLOW_IDLE_MS - 1000);
    expect(h.serving.pairing.isOpen).toBe(true);
    clock.advance(2000);
    expect(h.serving.pairing.isOpen).toBe(false);
  });
});

describe("devices.json: paired devices of both kinds, and a rollback reads it", () => {
  /** The record schema of the hub before pairing (#121's), copied here unchanged. */
  const Before = z.object({
    version: z.literal(1),
    devices: z.array(
      z.object({
        name: z.string(),
        key: z.string(),
        fingerprint: z.string(),
        added: z.string(),
        lastSeen: z.string().nullable().optional(),
      }),
    ),
  });

  test("a device paired by code is a record with optional fields the previous hub skips", () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-devices-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DeviceStore(dir);
    const board = deviceKey();
    const sim = deviceKey();
    store.add("desk", board.key);
    const info = {
      via: "code" as const,
      device: "lab-sim-1",
      profile: "square-240",
      firmware: "lab-sim",
    };
    expect(store.pair("simulator", sim.key, info).again).toBe(false);
    const file = JSON.parse(readFileSync(store.file, "utf8")) as unknown;
    // The previous hub's schema reads both, and sees both keys as paired.
    const old = Before.parse(file);
    expect(old.devices.map((d) => [d.name, d.key])).toEqual([
      ["desk", board.key],
      ["simulator", sim.key],
    ]);
    // The board's record, paired by hand, is byte-for-byte what it was (no new fields).
    expect((file as { devices: object[] }).devices[0]).toEqual({
      name: "desk",
      key: board.key,
      fingerprint: board.fingerprint,
      added: expect.any(String),
    });
    // Pairing the same key again keeps its name and gets a new pairedAt.
    const again = store.pair("other", sim.key, info, new Date(Date.now() + 60_000));
    expect(again).toMatchObject({ again: true, record: { name: "simulator" } });
    expect(store.list().map((d) => d.name)).toEqual(["desk", "simulator"]);
    expect(store.freeName("simulator")).toBe("simulator-2");
    // A file the previous hub (or its CLI) rewrote, without the new fields, still reads.
    writeFileSync(store.file, JSON.stringify(old));
    expect(store.list().map((d) => d.via ?? "hand")).toEqual(["hand", "hand"]);
  });
});

/** Parse a hub's pairing message (keeps the import honest for the wire schema). */
test("the pairing messages parse as the protocol defines them", () => {
  const m = toBase64url(new Uint8Array(33));
  expect(parsePairHubMessage(JSON.stringify({ t: "pake-start", via: "code", m })).ok).toBe(true);
  expect(parsePairHubMessage(JSON.stringify({ t: "pake-fail" })).ok).toBe(true);
  expect(parsePairHubMessage(JSON.stringify({ t: "pake-start", via: "pin", m })).ok).toBe(false);
});
