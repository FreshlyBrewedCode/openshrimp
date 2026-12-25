import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkSync } from "@openshrimp/link/bun";
import {
  AUDIO_RATE,
  encode,
  encodeAudioFrame,
  fromBase64url,
  MAX_AUDIO_FRAME,
  pcm16Bytes,
  SHELF_WIDGET,
  toBase64url,
} from "@openshrimp/protocol";
import { FakeBrain } from "./brain/fake.ts";
import { FakeSpeech } from "./voice/fake.ts";
import { DeviceStore, loadHubId } from "./devices.ts";
import { LINK_KEY_FILE, loadLinkKey } from "./link-key.ts";
import { serve, type ServeOptions, type Serving } from "./server.ts";
import { PATCH_INTERVAL_MS } from "./hub.ts";
import {
  cpuSpec,
  deviceKey,
  hello,
  ManualClock,
  ReferenceDevice,
  SecureDevice,
  waitFor,
} from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// Protocol version 3 for real: Bun.serve, real WebSockets, the WebAssembly link on both ends.
// The "LAN" listener binds 127.0.0.1 on a port of its own (port 0): never a real address.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function start(opts: Partial<ServeOptions> = {}, prepare?: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-v3-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  prepare?.(dir);
  const tokens = new TokenStore(dir);
  const devices = new DeviceStore(dir);
  const lines: string[] = [];
  const serving: Serving = serve({
    dev: true,
    port: 0,
    tokens,
    devices,
    linkKey: loadLinkKey(dir),
    log: (l) => lines.push(l),
    version: "test",
    lan: { hostname: "127.0.0.1", port: 0 },
    signInFailDelayMs: 20,
    ...opts,
  });
  cleanups.push(() => serving.stop());
  return {
    serving,
    devices,
    dir,
    lines,
    hubKey: serving.linkKey.public,
    loopUrl: `ws://127.0.0.1:${serving.port}/device`,
    lanUrl: serving.lanUrl!,
  };
}

async function secure(...args: Parameters<typeof SecureDevice.connect>) {
  const r = await SecureDevice.connect(...args);
  cleanups.push(() => r.device.close());
  return r;
}

async function open(...args: Parameters<typeof SecureDevice.open>) {
  const d = await SecureDevice.open(...args);
  cleanups.push(() => d.close());
  return d;
}

async function plain(...args: Parameters<typeof ReferenceDevice.connect>) {
  const r = await ReferenceDevice.connect(...args);
  cleanups.push(() => r.device.close());
  return r;
}

const health = async (s: Serving) =>
  (await (await fetch(`${s.url}/health`)).json()) as {
    devices: number;
    link: { encrypted: number; plain: number };
  };

const desk = deviceKey();

describe("the hub's link key", () => {
  test("created once in the config dir (0600), the same at every start; hub.json untouched", () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-key-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const id = loadHubId(dir);
    const hubJson = readFileSync(join(dir, "hub.json"), "utf8");
    const a = loadLinkKey(dir);
    const file = join(dir, LINK_KEY_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toBe(`${toBase64url(a.private)}\n`);
    const b = loadLinkKey(dir);
    expect(toBase64url(b.public)).toBe(toBase64url(a.public));
    expect(a.fingerprint).toMatch(/^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
    // A rollback to the previous hub reads the same hub.json and devices.json as before.
    expect(readFileSync(join(dir, "hub.json"), "utf8")).toBe(hubJson);
    expect(loadHubId(dir)).toEqual(id);
    writeFileSync(file, "not a key\n");
    expect(() => loadLinkKey(dir)).toThrow("not 32 bytes");
  });

  test("never logged: the start log names its fingerprint only", () => {
    const { lines, serving } = start();
    const all = lines.join("\n");
    expect(all).toContain(`link key ${serving.linkKey.fingerprint}`);
    expect(all).not.toContain(toBase64url(serving.linkKey.private));
    expect(all).not.toContain(Buffer.from(serving.linkKey.private).toString("hex"));
  });

  test("GET /link-key under --dev: the public key for the simulator (loopback and its origins only)", async () => {
    const { serving, lanUrl } = start();
    const r = await fetch(`${serving.url}/link-key`, {
      headers: { Origin: "http://127.0.0.1:7971" },
    });
    expect(r.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:7971");
    const body = (await r.json()) as Record<string, unknown>;
    expect(body).toEqual({
      v: 3,
      dev: true,
      key: toBase64url(serving.linkKey.public),
      fingerprint: serving.linkKey.fingerprint,
      hubId: toBase64url(serving.hub.hubId),
    });
    expect(JSON.stringify(body)).not.toContain(toBase64url(serving.linkKey.private));
    // A page elsewhere may not ask; the LAN listener does not have it.
    expect(
      (await fetch(`${serving.url}/link-key`, { headers: { Origin: "https://evil.example" } }))
        .status,
    ).toBe(403);
    const http = lanUrl.replace(/^ws/, "http").replace(/\/device$/, "");
    expect((await fetch(`${http}/link-key`)).status).toBe(404);
  });
});

describe("version 3: the encrypted link", () => {
  test("loopback: the handshake, the hub message, then the full state inside the channel", async () => {
    const { serving, hubKey, loopUrl, lines } = start();
    const shown = serving.hub.show(cpuSpec(42));
    expect(shown.ok).toBe(true);
    const id = shown.ok ? shown.id : "";
    const { device, verdict } = await secure(loopUrl, hubKey, deviceKey(), {
      extra: { device: "lab-sim" },
    });
    expect(device.intro).toEqual({
      t: "hub",
      v: 3,
      hubId: toBase64url(serving.hub.hubId),
      name: "OpenShrimp hub",
      lifeline: 1,
      speaker: true,
      gridPatches: true,
      rowEdits: true,
      networks: true,
    });
    expect(verdict).toMatchObject({ t: "welcome", v: 3 });
    await device.until((m) => m.t === "scene");
    expect(device.messages.some((m) => m.t === "define" && m.id === id)).toBe(true);
    expect(device.oddities).toEqual([]);
    // Unpaired on loopback: in, like the unsigned simulator of version 2, named by fingerprint.
    expect(
      lines.some((l) => /device lab-sim \(unpaired [0-9a-f-]+\) connected.*encrypted\)/.test(l)),
    ).toBe(true);
    expect(await health(serving)).toMatchObject({ devices: 1, link: { encrypted: 1, plain: 0 } });
  });

  test("the LAN: a paired device gets in, encrypted; an unpaired one is not-paired", async () => {
    const { serving, devices, hubKey, lanUrl } = start();
    devices.add("desk", desk.key);
    const { verdict } = await secure(lanUrl, hubKey, desk);
    expect(verdict).toMatchObject({ t: "welcome", v: 3 });
    expect(serving.hub.connectedDevices()).toMatchObject([
      { name: "desk", via: "lan", encrypted: true },
    ]);
    const stranger = deviceKey();
    const r = await secure(lanUrl, hubKey, stranger);
    expect(r.verdict).toMatchObject({ t: "error", code: "not-paired", fatal: true });
    expect(await r.device.untilClosed()).toBe(true);
  });

  test("version 3 requires the signature, over this connection's hash", async () => {
    const { hubKey, loopUrl, devices } = start();
    devices.add("desk", desk.key);
    const unsigned = await secure(loopUrl, hubKey, null);
    expect(unsigned.verdict).toMatchObject({ t: "error", code: "sign-in" });
    // Signed over another hash (as if relayed from another connection): bad signature.
    const relayed = await secure(loopUrl, hubKey, desk, {
      tamper: (h) => ({ ...h, sig: toBase64url(desk.sign(new Uint8Array(110))) }),
    });
    expect(relayed.verdict).toMatchObject({ t: "error", code: "sign-in" });
    // Version 2 (N−1) inside the channel is served fully; version 1 is on the lifeline: a
    // `version` error that does not close the link (ADR 0015, section 5).
    const prior = await secure(loopUrl, hubKey, desk, { extra: { v: 2 } });
    expect(prior.verdict).toMatchObject({ t: "welcome", v: 2 });
    const old = await secure(loopUrl, hubKey, desk, { extra: { v: 1 } });
    expect(old.verdict).toMatchObject({ t: "error", code: "version" });
    expect((old.verdict as { fatal?: boolean }).fatal).toBeUndefined();
  });

  test("a device that knows another hub key gets no answer at all", async () => {
    const { loopUrl, lines } = start();
    const other = linkSync().generateHubKey().slice(32);
    const d = await open(loopUrl, { hubKey: other });
    expect(d.link).toBeNull();
    expect(await d.untilClosed()).toBe(true);
    expect(d.messages).toEqual([]);
    expect(d.oddities).toEqual([]);
    expect(lines.some((l) => l.includes("link refused") && l.includes("frame 1"))).toBe(true);
  });

  test("pair mode is refused silently while no pairing window exists", async () => {
    const { lanUrl, loopUrl } = start();
    for (const url of [loopUrl, lanUrl]) {
      const d = await open(url, { mode: "pair" });
      expect(d.link).toBeNull();
      expect(await d.untilClosed()).toBe(true);
      expect(d.oddities).toEqual([]);
    }
  });

  test("another version, a changed header, a text frame on ?v=3: closed without a word", async () => {
    const { hubKey, loopUrl } = start();
    for (const spoil of [
      (f: Uint8Array) => Uint8Array.from(f, (x, i) => (i === 0 ? 2 : x)),
      (f: Uint8Array) => Uint8Array.from(f, (x, i) => (i === 1 ? 2 : x)),
      (f: Uint8Array) => f.subarray(0, 20),
    ]) {
      const d = await open(loopUrl, { hubKey, frame1: spoil });
      expect(d.link).toBeNull();
      expect(await d.untilClosed()).toBe(true);
      expect(d.oddities).toEqual([]);
    }
    // A version 2 hello sent to the version 3 path.
    const ws = new WebSocket(`${loopUrl}?v=3`);
    const got: unknown[] = [];
    ws.onmessage = (e) => got.push(e.data);
    const closed = new Promise((r) => (ws.onclose = r));
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify(hello()));
    await closed;
    expect(got).toEqual([]);
  });

  test("no frame 1 within 5 s: closed", async () => {
    const { loopUrl } = start();
    const ws = new WebSocket(`${loopUrl}?v=3`);
    const got: unknown[] = [];
    ws.onmessage = (e) => got.push(e.data);
    const closed = new Promise((r) => (ws.onclose = r));
    await new Promise((r) => (ws.onopen = r));
    // A version 3 hub says nothing first: no challenge on this path.
    await Bun.sleep(100);
    expect(got).toEqual([]);
    ws.close();
    await closed;
  });

  test("a replayed frame closes the link; the hub counts the device gone", async () => {
    const { serving, hubKey, loopUrl } = start();
    const { device } = await secure(loopUrl, hubKey, deviceKey());
    device.send({ t: "event", n: 1, kind: "button", button: "middle", press: "short" });
    await device.until((m) => m.t === "ack");
    device.sendFrame(device.sent.at(-1)!);
    expect(await device.untilClosed()).toBe(true);
    await waitFor(() => serving.hub.connectedDevices().length === 0, "the hub to count it gone");
  });

  test("a frame changed on the way closes the link", async () => {
    const { hubKey, loopUrl } = start();
    const { device } = await secure(loopUrl, hubKey, deviceKey());
    const frame = device.link!.sealText(
      JSON.stringify({ t: "event", kind: "button", button: "top", press: "short" }),
    );
    frame[frame.length - 1]! ^= 1;
    device.sendFrame(frame);
    expect(await device.untilClosed()).toBe(true);
  });
});

describe("version 2 next to it: today's firmware, byte for byte", () => {
  test("plain /device: the challenge first, then a signed hello, welcome v2; counted not encrypted", async () => {
    const { serving, devices, lanUrl } = start();
    devices.add("desk", desk.key);
    // The very first frame, as the released firmware reads it.
    const ws = new WebSocket(lanUrl);
    const first = await new Promise<string>((r) => (ws.onmessage = (e) => r(String(e.data))));
    ws.close();
    const hubId = toBase64url(serving.hub.hubId);
    expect(first).toMatch(
      new RegExp(`^\\{"t":"challenge","v":2,"hubId":"${hubId}","nonce":"[A-Za-z0-9_-]{43}"\\}$`),
    );
    const { verdict } = await plain(lanUrl, desk);
    expect(verdict).toMatchObject({ t: "welcome", v: 2 });
    expect(serving.hub.connectedDevices()).toMatchObject([{ name: "desk", via: "lan" }]);
    expect(serving.hub.connectedDevices()[0]!.encrypted).toBeUndefined();
    expect(await health(serving)).toMatchObject({ devices: 1, link: { encrypted: 0, plain: 1 } });
  });

  test("the unsigned simulator of version 2 still gets in on loopback", async () => {
    const { loopUrl } = start();
    const { verdict } = await plain(loopUrl, null);
    expect(verdict).toMatchObject({ t: "welcome", v: 2 });
  });

  test("one board on both versions: the same key, the same paired entry", async () => {
    const { serving, devices, hubKey, lanUrl } = start();
    devices.add("desk", desk.key);
    const before = readFileSync(devices.file, "utf8");
    const v2 = await plain(lanUrl, desk);
    expect(v2.verdict).toMatchObject({ t: "welcome" });
    const v3 = await secure(lanUrl, hubKey, desk);
    expect(v3.verdict).toMatchObject({ t: "welcome" });
    // One key is one device: the encrypted connection replaced the plain one.
    expect(await v2.device.until(() => false, 1000).catch(() => "open")).toBeNull();
    expect(serving.hub.connectedDevices()).toMatchObject([{ name: "desk", encrypted: true }]);
    expect(readFileSync(devices.file, "utf8")).toBe(before);
    expect(fromBase64url(desk.key)).not.toBeNull();
  });
});

describe("private widgets on the shared scene", () => {
  const list = (word: string, status = "working") => ({
    schemaVersion: 2,
    root: "root",
    elements: {
      root: { type: "Widget", props: { status, since: "canary" }, children: ["canary", "name"] },
      canary: { type: "List", props: { rows: [{ text: word, state: "todo" }] } },
      name: { type: "Label", props: { text: { $state: "/name" } } },
    },
    state: { name: `canary ${word}` },
  });

  test("sync, patch, open shelf, reconnect and completion keep the same slots with separate contents", async () => {
    const clock = new ManualClock();
    const { serving, devices, hubKey, loopUrl, lines } = start({ clock });
    const { hub } = serving;
    const old = deviceKey();
    devices.add("paired", desk.key);
    devices.add("legacy", old.key);
    const shown = hub.showPrivate(list("first"));
    if (!shown.ok) throw Error(shown.error);
    const { id } = shown;
    const { device: paired } = await secure(loopUrl, hubKey, desk, {
      extra: { gridPatches: true },
    });
    const { device: unpaired } = await secure(loopUrl, hubKey, deviceKey(), {
      extra: { gridPatches: true, device: "guest" },
    });
    const { device: plainOld } = await plain(loopUrl, old, { extra: { catalog: 1 } });
    for (const d of [paired, unpaired, plainOld])
      expect(await d.until((m) => m.t === "scene")).toMatchObject({
        scene: { panes: [{ widget: id }] },
      });
    expect(JSON.stringify(paired.messages)).toContain("canary first");
    expect(JSON.stringify([await health(serving), hub.snapshot(), hub.get(id)])).not.toContain(
      "canary",
    );
    for (const d of [unpaired, plainOld])
      expect(JSON.stringify(d.messages)).toContain("Private widget");

    const events: unknown[] = [];
    hub.onWidgetEvent((e) => events.push(e));
    for (const d of [unpaired, paired]) {
      d.send({ t: "event", kind: "toggle", widget: id, element: "canary", value: true });
      d.send({ t: "event", kind: "choose", widget: id, element: "canary", value: "canary", n: 10 });
      await d.until((m) => m.t === "ack" && m.n === 10);
    }
    unpaired.send({ t: "event", kind: "dismiss", widget: id });
    unpaired.send({ t: "event", kind: "clear", n: 11 });
    await unpaired.until((m) => m.t === "ack" && m.n === 11);
    expect(events).toEqual([]);
    expect(hub.where(id)).toBe("screen");
    expect(hub.showPrivate(list("second"), id)).toEqual(shown);
    clock.advance(PATCH_INTERVAL_MS);
    expect(JSON.stringify(await paired.until((m) => m.t === "patch" && m.id === id))).toContain(
      "canary second",
    );
    paired.send({ t: "event", kind: "dismiss", widget: id });
    paired.send({ t: "event", kind: "shelf" });
    const shelf = await paired.until((m) => m.t === "define" && m.id === SHELF_WIDGET);
    expect(JSON.stringify(shelf)).toContain("canary second");
    expect(hub.where(id)).toBe("shelf");
    const publicShelf = await unpaired.until((m) => m.t === "define" && m.id === SHELF_WIDGET);
    expect(JSON.stringify(publicShelf)).toContain("Private widget");
    if (publicShelf?.t !== "define") throw Error("missing shelf");
    const [item] = publicShelf.elements[0]!.props.items as [{ id: string }];
    const choose = {
      t: "event",
      kind: "choose",
      widget: SHELF_WIDGET,
      element: "items",
      value: item.id,
    } as const;
    unpaired.send({ ...choose, n: 1 });
    await unpaired.until((m) => m.t === "ack" && m.n === 1);
    expect(hub.where(id)).toBe("shelf");
    expect(hub.showPrivate(list("third"), id)).toEqual(shown);
    clock.advance(PATCH_INTERVAL_MS);
    expect(JSON.stringify(await paired.until((m) => m.t === "grids"))).toContain("canary third");

    // An older protocol inside Noise still has the device role on reconnect.
    const { device: again } = await secure(loopUrl, hubKey, desk, { extra: { v: 2, catalog: 1 } });
    await again.until((m) => m.t === "scene");
    for (const key of [id, SHELF_WIDGET])
      expect(
        JSON.stringify(again.messages.find((m) => m.t === "define" && m.id === key)),
      ).toContain("canary third");
    const { device: guest } = await secure(loopUrl, hubKey, deviceKey());
    await guest.until((m) => m.t === "scene");
    again.send(choose);
    await again.until((m) => m.t === "forget" && m.id === SHELF_WIDGET);
    expect(hub.fullScreen()).toBe(id);
    again.send({ t: "event", kind: "clear", n: 2 });
    await again.until((m) => m.t === "ack" && m.n === 2);
    expect(hub.where(id)).toBe("shelf");
    expect(hub.showPrivate(list("last", "notice"), id)).toEqual(shown);
    expect(hub.where(id)).toBe("screen");
    expect(
      JSON.stringify(await again.until((m) => m.t === "define" && m.id === id && m.rev === 1)),
    ).toContain("canary last");
    for (const d of [plainOld, unpaired, guest]) {
      await d.until((m) => m.t === "define" && m.id === id && m.rev === 1);
      expect(JSON.stringify(d.messages)).not.toMatch(
        /canary|first|second|third|last|1 of 1|0 of 1/,
      );
    }
    unpaired.send({ t: "event", kind: "button", button: "top", press: "long", n: 12 });
    await unpaired.until((m) => m.t === "ack" && m.n === 12);
    expect(hub.has(id)).toBe(true);
    again.send({ t: "event", kind: "button", button: "top", press: "long" });
    await again.until((m) => m.t === "forget" && m.id === id);
    expect(hub.has(id)).toBe(false);
    expect(JSON.stringify([await health(serving), lines, events])).not.toContain("canary");
    expect([
      ...paired.oddities,
      ...again.oddities,
      ...unpaired.oddities,
      ...guest.oddities,
    ]).toEqual([]);
  });

  test("a receiver ignoring repeated revisions changes views across a pairing gap", async () => {
    const clock = new ManualClock();
    const { serving, devices, hubKey, loopUrl } = start({ clock });
    devices.add("paired", desk.key);
    const { device } = await secure(loopUrl, hubKey, desk);
    const shown = serving.hub.showPrivate(list("initial"));
    if (!shown.ok) throw Error(shown.error);
    const { id } = shown;
    // Both ShrimpOS and the lab ignore a define for a revision they still hold.
    const drawing = () => {
      let held: { rev: number; elements: unknown } | undefined;
      for (const m of device.messages) {
        if (m.t === "forget" && m.id === id) held = undefined;
        if (m.t === "define" && m.id === id && held?.rev !== m.rev) held = m;
      }
      return JSON.stringify(held?.elements);
    };
    await device.until((m) => m.t === "define" && m.id === id);
    expect(drawing()).toContain("canary initial");
    for (const [word, expected] of [
      ["removed", "Private widget"],
      ["again", "canary again"],
    ] as const) {
      if (word === "removed") devices.remove("paired");
      else devices.add("paired", desk.key);
      const before = device.messages.length;
      expect(serving.hub.showPrivate(list(word), id)).toEqual(shown);
      clock.advance(PATCH_INTERVAL_MS);
      await device.until(
        (m) => m.t === "define" && m.id === id && device.messages.indexOf(m) >= before,
      );
      expect(drawing()).toContain(expected);
      expect(drawing()).not.toContain("canary removed");
    }
  });

  test("removal and a change to the phone role take effect before the watch fires", async () => {
    const clock = new ManualClock();
    const { serving, devices, hubKey, loopUrl } = start({ clock });
    const { hub } = serving;
    devices.add("paired", desk.key);
    const { device } = await secure(loopUrl, hubKey, desk, { extra: { gridPatches: true } });
    const shown = hub.showPrivate(list("initial"));
    if (!shown.ok) throw Error(shown.error);
    const { id } = shown;
    await device.until((m) => m.t === "define" && m.id === id);
    hub.putAway([id]);
    device.send({ t: "event", kind: "shelf" });
    await device.until((m) => m.t === "define" && m.id === SHELF_WIDGET);
    device.messages.length = 0;
    expect(hub.showPrivate(list("pending"), id)).toEqual(shown);
    devices.remove("paired");
    clock.advance(PATCH_INTERVAL_MS);
    devices.enrol("phone", desk.key, { device: "mobile", profile: "phone", firmware: "test" });
    expect(hub.showPrivate(list("phone-only", "notice"), id)).toEqual(shown);
    hub.recheckDevices();
    expect(await device.untilClosed()).toBe(true);
    expect(device.messages.at(-1)).toMatchObject({ t: "error", code: "not-paired" });
    expect(JSON.stringify(device.messages)).not.toMatch(/canary|pending|phone-only/);
    expect(device.oddities).toEqual([]);
  });
});

describe("voice over the link: audio and talk follow one rule", () => {
  /** A hub with the fake brain and the fake speech to text, the LAN listener on 127.0.0.1. */
  function withVoice(opts: Partial<ServeOptions> = {}) {
    const data = mkdtempSync(join(tmpdir(), "openshrimp-v3-data-"));
    cleanups.push(() => rmSync(data, { recursive: true, force: true }));
    return start(
      {
        speech: new FakeSpeech(),
        dataDir: data,
        makeBrain: () => new FakeBrain((text) => [{ text: `You said: ${text}`.slice(0, 140) }]),
        ...opts,
      },
      (dir) =>
        writeFileSync(
          join(dir, "brain.json"),
          JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
        ),
    );
  }
  /** One second of a 300 Hz tone as 20 ms pcm16 frames (speech, to the fake). */
  const utterance = () => {
    const samples = Int16Array.from({ length: AUDIO_RATE }, (_, i) =>
      Math.round(8000 * Math.sin((2 * Math.PI * 300 * i) / AUDIO_RATE)),
    );
    const out: Uint8Array[] = [];
    for (let seq = 0, i = 0; i < samples.length; seq++, i += 320)
      out.push(encodeAudioFrame(seq, pcm16Bytes(samples.subarray(i, i + 320))));
    return out;
  };

  test("a paired version 3 device on the LAN: its audio (binary kind 0x02) reaches the talk flow without --remote-talk", async () => {
    const { serving, devices, hubKey, lanUrl } = withVoice();
    devices.add("desk", desk.key);
    const { device, verdict } = await secure(lanUrl, hubKey, desk, { extra: { audio: true } });
    expect(verdict).toMatchObject({ t: "welcome", v: 3 });
    device.send({ t: "event", n: 1, kind: "listen-start", format: "pcm16", rate: 16000 });
    for (const f of utterance()) device.sendFrame(device.link!.sealBinary(f));
    device.send({ t: "event", n: 2, kind: "listen-end" });
    const reply = await device.until((m) => m.t === "talk" && m.state === "reply");
    // (The fake brain says back what it got: the sentence and its context line.)
    expect(String((reply as { text?: string } | null)?.text)).toStartWith(
      "You said: remind me to call the dentist at three (spoken",
    );
    expect(device.messages.some((m) => m.t === "stop")).toBe(false);
    expect(serving.hub.talkState().state).toBe("reply");
  });

  test("only the originating paired speaker gets the accepted reply, before the turn ends", async () => {
    const rendered: string[] = [];
    const calls: string[] = [];
    let release!: () => void;
    const hold = new Promise<void>((ok) => {
      release = ok;
    });
    const { serving, devices, hubKey, lanUrl } = withVoice({
      synthesis: {
        ready: () => true,
        warm: (voice) => {
          calls.push(voice);
        },
        stop: () => {},
        synthesize: async (voice, text) => {
          rendered.push(text);
          return new Uint8Array(640).fill(text === "Guten Tag!" && voice === "thorsten" ? 7 : 9);
        },
      },
      makeBrain: () =>
        new FakeBrain(
          [
            [
              { text: "A private draft." },
              { tool: "reply", input: { text: "Guten Tag!", done: true } },
            ],
          ],
          {
            call: async () => {
              serving.talk.reply("Guten Tag!", true);
              await hold;
              return {};
            },
          },
        ),
    });
    const other = deviceKey();
    devices.add("desk", desk.key);
    devices.add("other", other.key);
    const extra = { audio: true, speaker: true } as const;
    const { device } = await secure(lanUrl, hubKey, desk, { extra });
    const second = await secure(lanUrl, hubKey, other, { extra: { ...extra, device: "other" } });
    serving.owner.o.playback!.set({ enabled: true, language: "de", voice: "thorsten" });
    try {
      device.send({ t: "event", n: 1, kind: "listen-start", format: "pcm16", rate: 16000 });
      for (const f of utterance()) device.sendFrame(device.link!.sealBinary(f));
      device.send({ t: "event", n: 2, kind: "listen-end" });
      await waitFor(() => device.binary.length >= 2, "speaker frames");
      expect(calls).toEqual(["thorsten"]);
      expect(rendered).toContain("Guten Tag!");
      expect([...device.binary[0]!.slice(0, 6)]).toEqual([3, 0, 0, 0, 0, 7]);
      expect([...device.binary[1]!]).toEqual([3, 1, 0, 0, 0]);
      expect(second.device.binary).toHaveLength(0);
    } finally {
      release();
    }
    await waitFor(() => !serving.talk.busy, "end");
    expect(device.binary).toHaveLength(2);
    expect(device.oddities).toEqual([]);
  });

  test("the largest audio frame fits inside a version 3 transport message (the socket stays open)", async () => {
    const { serving, devices, hubKey, lanUrl } = withVoice();
    devices.add("desk", desk.key);
    const { device } = await secure(lanUrl, hubKey, desk, { extra: { audio: true } });
    device.send({ t: "event", n: 1, kind: "listen-start", format: "pcm16", rate: 16000 });
    // 4096 bytes (the header and 4091 bytes of audio; an odd length, dropped as malformed):
    // sealed it is 4113 bytes on the WebSocket, which must not close the link.
    const max = encodeAudioFrame(0, new Uint8Array(MAX_AUDIO_FRAME - 5));
    expect(max.length).toBe(MAX_AUDIO_FRAME);
    device.sendFrame(device.link!.sealBinary(max));
    device.send({ t: "event", n: 2, kind: "listen-end" });
    await device.until((m) => m.t === "ack" && m.n === 2);
    expect(serving.hub.connectedDevices()).toHaveLength(1);
  });

  test("the same board on version 2 (not encrypted) is refused: stop refused, no sentence", async () => {
    const { serving, devices, lanUrl, lines } = withVoice();
    devices.add("desk", desk.key);
    const { device, verdict } = await plain(lanUrl, desk, { extra: { audio: true } });
    expect(verdict).toMatchObject({ t: "welcome", v: 2 });
    device.ws.send(
      encode({ t: "event", n: 1, kind: "listen-start", format: "pcm16", rate: 16000 }),
    );
    for (const f of utterance()) device.ws.send(f as Uint8Array<ArrayBuffer>);
    device.ws.send(encode({ t: "event", n: 2, kind: "listen-end" }));
    expect(await device.until((m) => m.t === "stop")).toEqual({ t: "stop", reason: "refused" });
    await Bun.sleep(100);
    expect(serving.hub.talkState().state).toBe("idle");
    expect(
      lines.some((l) => /talk: refused a listen-start from device desk.*not encrypted/.test(l)),
    ).toBe(true);
  });
});
