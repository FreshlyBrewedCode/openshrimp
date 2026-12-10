import { describe, expect, test } from "bun:test";
import { fromBase64url, signInPayload, toBase64url } from "@openshrimp/protocol";
import {
  isSmallOrderKey,
  memoryDirectory,
  SIGN_IN_FAIL_DELAY_MS,
  type DeviceDirectory,
} from "./device-auth.ts";
import { Hub } from "./hub.ts";
import { deviceKey, FakeDevice, hello, ManualClock, signedHello } from "./test-kit.ts";

// The sign-in in the hub's core, on in-memory links and a manual clock. Keys are generated per
// test (nothing real); `deviceKey` / `signedHello` are the reference for the firmware.

function setup(
  opts: { paired?: { name: string; key: string }[]; lanAllowUnsigned?: boolean } = {},
) {
  const clock = new ManualClock();
  const lines: string[] = [];
  const base = memoryDirectory(opts.paired ?? []);
  const paired = new Map((opts.paired ?? []).map((p) => [p.key, p.name]));
  const seen: string[] = [];
  const directory: DeviceDirectory = {
    hubId: base.hubId,
    lookup: (key) => (paired.has(key) ? base.lookup(key) : null),
    seen: (key) => void seen.push(key),
  };
  const hub = new Hub({
    dev: true,
    clock,
    log: (l) => lines.push(l),
    devices: directory,
    lanAllowUnsigned: opts.lanAllowUnsigned,
  });
  return { clock, hub, lines, directory, paired, seen };
}

const desk = deviceKey();
const stranger = deviceKey();

describe("the challenge", () => {
  test("opens every connection: this hub's id and a fresh 32-byte nonce", () => {
    const { hub, directory } = setup();
    const a = new FakeDevice(hub);
    const b = new FakeDevice(hub);
    expect(a.challenge).toMatchObject({
      t: "challenge",
      v: 2,
      hubId: toBase64url(directory.hubId),
    });
    expect(fromBase64url(a.challenge!.nonce, 32)).not.toBeNull();
    expect(a.challenge!.nonce).not.toBe(b.challenge!.nonce);
    expect(a.received).toEqual([]);
  });
});

describe("the same key signing in again (a Wi-Fi drop)", () => {
  test("closes the older connection first and logs it; its late close is not a second drop", () => {
    const { hub, lines } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const first = new FakeDevice(hub, { lan: true });
    first.signIn(desk);
    expect(first.closed).toBeNull();
    // The board is back before the hub noticed the old socket died.
    const second = new FakeDevice(hub, { lan: true });
    second.signIn(desk);
    expect(first.closed).toEqual({ code: 4001, reason: "replaced" });
    expect(second.closed).toBeNull();
    expect(second.take()[0]).toMatchObject({ t: "welcome" });
    expect(hub.connectedDevices()).toHaveLength(1);
    // The old socket's close arrives late.
    first.handle.closed();
    const log = lines.join("\n");
    expect(log).toContain(`device desk (${desk.fingerprint}) connected (connection #1`);
    expect(log).toContain(`device desk (${desk.fingerprint}) connected (connection #2`);
    expect(log).toContain("signed in again (connection #2): closing its earlier connection #1");
    expect(log).not.toContain("disconnected");
    // The live one still counts: its own close is logged, with its number.
    second.handle.closed();
    expect(lines.at(-1)).toBe(`device desk (${desk.fingerprint}) disconnected (connection #2)`);
    expect(hub.connectedDevices()).toEqual([]);
  });

  test("another key, or an unsigned device, does not close anything", () => {
    const other = deviceKey();
    const { hub } = setup({
      paired: [
        { name: "desk", key: desk.key },
        { name: "shelf", key: other.key },
      ],
    });
    const a = new FakeDevice(hub, { lan: true });
    a.signIn(desk);
    const b = new FakeDevice(hub, { lan: true });
    b.signIn(other);
    expect(a.closed).toBeNull();
    expect(b.closed).toBeNull();
    expect(hub.connectedDevices()).toHaveLength(2);
  });
});

describe("a signed hello", () => {
  test("a paired key with a good signature gets in, by name", () => {
    const { hub, lines, seen } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const d = new FakeDevice(hub, { lan: true });
    d.signIn(desk);
    expect(d.take()[0]).toMatchObject({ t: "welcome" });
    expect(hub.connectedDevices()).toEqual([
      expect.objectContaining({
        device: "test-device",
        name: "desk",
        fingerprint: desk.fingerprint,
        key: desk.key,
        via: "lan",
      }),
    ]);
    expect(lines.some((l) => l.startsWith(`device desk (${desk.fingerprint}) connected`))).toBe(
      true,
    );
    expect(seen).toEqual([desk.key]);
  });

  test("an unknown key with a good signature: not-paired, with its fingerprint only", () => {
    const { hub, clock, lines } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const d = new FakeDevice(hub);
    d.signIn(stranger);
    expect(d.received).toEqual([]); // nothing until the delay is over
    clock.advance(SIGN_IN_FAIL_DELAY_MS);
    expect(d.received).toEqual([
      {
        t: "error",
        code: "not-paired",
        message: `not paired: key ${stranger.fingerprint}`,
        fatal: true,
      },
    ]);
    expect(d.closed?.code).toBe(4000);
    expect(hub.connectedDevices()).toEqual([]);
    expect(lines.join("\n")).toContain(stranger.fingerprint);
    expect(lines.join("\n")).not.toContain(stranger.key);
  });

  test("a bad signature: sign-in, after the delay, and nothing else is answered meanwhile", () => {
    const { hub, clock, lines } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const d = new FakeDevice(hub);
    const h = signedHello(desk, d.challenge!);
    d.send({ ...h, sig: signedHello(stranger, d.challenge!).sig });
    d.send(hello());
    d.send({ t: "event", kind: "button", button: "top", press: "short" });
    expect(d.received).toEqual([]);
    clock.advance(SIGN_IN_FAIL_DELAY_MS);
    expect(d.received).toEqual([
      { t: "error", code: "sign-in", message: "bad signature", fatal: true },
    ]);
    expect(d.closed?.code).toBe(4000);
    expect(lines.join("\n")).toContain(`bad signature for key ${desk.fingerprint}`);
    expect(lines.join("\n")).not.toContain(desk.key);
  });

  test("a replayed hello (another connection's signature) does not get in", () => {
    const { hub, clock } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const first = new FakeDevice(hub);
    const recorded = signedHello(desk, first.challenge!);
    first.send(recorded);
    expect(first.take()[0]).toMatchObject({ t: "welcome" });
    const replay = new FakeDevice(hub);
    replay.send(recorded);
    clock.advance(SIGN_IN_FAIL_DELAY_MS);
    expect(replay.received).toEqual([expect.objectContaining({ code: "sign-in", fatal: true })]);
  });

  test("a signature made for another hub (another hub id) does not get in", () => {
    const { hub, clock } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const d = new FakeDevice(hub);
    const c = d.challenge!;
    const payload = signInPayload({
      v: 2,
      hubId: new Uint8Array(16).fill(7),
      nonce: fromBase64url(c.nonce)!,
      key: fromBase64url(desk.key)!,
    });
    d.send({ ...hello(), key: desk.key, sig: toBase64url(desk.sign(payload)) });
    clock.advance(SIGN_IN_FAIL_DELAY_MS);
    expect(d.received).toEqual([expect.objectContaining({ code: "sign-in" })]);
  });

  test("a small-order key, whose signatures anyone can forge, never verifies (even if paired)", () => {
    // R = the identity point, S = 0: "verifies" for any payload under a small-order key.
    const identity = toBase64url(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 1 : 0)));
    const forged = toBase64url(Uint8Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0)));
    const { hub, clock } = setup({ paired: [{ name: "weak", key: identity }] });
    const d = new FakeDevice(hub, { lan: true });
    d.send({ ...hello(), key: identity, sig: forged });
    clock.advance(SIGN_IN_FAIL_DELAY_MS);
    expect(d.received).toEqual([
      { t: "error", code: "sign-in", message: "bad signature", fatal: true },
    ]);
    expect(hub.connectedDevices()).toEqual([]);
  });

  test("every small-order encoding is caught, with either sign bit; real keys are not", () => {
    const hex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
    const small = [
      "0000000000000000000000000000000000000000000000000000000000000000",
      "0100000000000000000000000000000000000000000000000000000000000000",
      "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
      "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
      "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
      "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
      "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    ];
    for (const h of small) {
      const k = hex(h);
      expect(isSmallOrderKey(k)).toBe(true);
      k[31]! ^= 0x80;
      expect(isSmallOrderKey(k)).toBe(true);
    }
    for (const k of [desk, stranger, deviceKey()])
      expect(isSmallOrderKey(fromBase64url(k.key)!)).toBe(false);
  });

  test("key without sig, or sig without key: sign-in", () => {
    const { hub, clock } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const a = new FakeDevice(hub);
    a.send(hello({ key: desk.key }));
    const b = new FakeDevice(hub);
    b.send(hello({ sig: signedHello(desk, b.challenge!).sig }));
    clock.advance(SIGN_IN_FAIL_DELAY_MS);
    for (const d of [a, b])
      expect(d.received).toEqual([
        expect.objectContaining({
          code: "sign-in",
          message: "a signed hello carries both key and sig",
        }),
      ]);
  });

  test("the version is checked first (it is part of what is signed)", () => {
    const { hub } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const d = new FakeDevice(hub);
    d.signIn(desk, { v: 1 });
    expect(d.received).toEqual([expect.objectContaining({ code: "version", fatal: true })]);
  });

  test("a later hello on the same connection can't change the key", () => {
    const { hub, clock } = setup({
      paired: [
        { name: "desk", key: desk.key },
        { name: "other", key: stranger.key },
      ],
    });
    const d = new FakeDevice(hub);
    d.signIn(desk);
    d.take();
    d.signIn(desk);
    expect(d.take()[0]).toMatchObject({ t: "welcome" });
    d.signIn(stranger);
    clock.advance(SIGN_IN_FAIL_DELAY_MS);
    expect(d.take()).toEqual([expect.objectContaining({ code: "sign-in" })]);
  });
});

describe("an unsigned hello", () => {
  test("gets in on loopback (the simulator, until it pairs)", () => {
    const { hub } = setup();
    const d = new FakeDevice(hub);
    d.send(hello());
    expect(d.take()[0]).toMatchObject({ t: "welcome" });
    expect(hub.connectedDevices()[0]).toMatchObject({ name: null, key: null, via: "loopback" });
  });

  test("is refused on the LAN listener", () => {
    const { hub, clock } = setup();
    const d = new FakeDevice(hub, { lan: true });
    d.send(hello());
    clock.advance(SIGN_IN_FAIL_DELAY_MS);
    expect(d.received).toEqual([expect.objectContaining({ code: "sign-in", fatal: true })]);
  });

  test("gets in on the LAN with --lan-allow-unsigned, loudly", () => {
    const { hub, lines } = setup({ lanAllowUnsigned: true });
    const d = new FakeDevice(hub, { lan: true });
    d.send(hello());
    expect(d.take()[0]).toMatchObject({ t: "welcome" });
    expect(lines.some((l) => l.includes("UNSIGNED on the LAN"))).toBe(true);
  });
});

describe("who did it", () => {
  test("an answer carries the device that chose; removal closes the device", async () => {
    const { hub, paired, lines } = setup({ paired: [{ name: "desk", key: desk.key }] });
    const d = new FakeDevice(hub);
    d.signIn(desk);
    const { id } = hub.show({
      schemaVersion: 2,
      root: "w",
      elements: {
        w: { type: "Widget", props: { status: "needs-you" }, children: ["q", "c"] },
        q: { type: "Headline", props: { text: "Push?" } },
        c: {
          type: "Choice",
          props: {
            options: [
              { label: "No", value: "no" },
              { label: "Yes", value: "yes" },
            ],
          },
        },
      },
    }) as { id: string };
    const answer = hub.waitForChoice(id, 60_000);
    d.send({ t: "event", kind: "choose", widget: id, element: "c", value: "yes" });
    expect(await answer).toMatchObject({ kind: "chosen", value: "yes", by: { name: "desk" } });
    expect(lines.some((l) => l.includes(`"yes" chosen on device desk`))).toBe(true);

    const unsigned = new FakeDevice(hub);
    unsigned.send(hello({ device: "sim" }));
    paired.delete(desk.key);
    hub.recheckDevices();
    expect(d.of("error").at(-1)).toMatchObject({ code: "not-paired", fatal: true });
    expect(d.closed?.code).toBe(4000);
    expect(unsigned.closed).toBeNull();
    expect(hub.connectedDevices().map((x) => x.device)).toEqual(["sim"]);
  });
});
