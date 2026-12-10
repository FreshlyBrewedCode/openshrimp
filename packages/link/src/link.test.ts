import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KIND, linkSync, MODE, SecureLink } from "./bun.ts";
import { repoRoot, sourceHash } from "./stamp.ts";

const link = linkSync();
const vectors = JSON.parse(
  readFileSync(join(repoRoot, "crates/shrimp-link/tests/vectors.json"), "utf8"),
) as Record<string, string>;
const hex = (s: string) => Uint8Array.from(Buffer.from(s, "hex"));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("the checked-in WebAssembly build", () => {
  test("was built from the current sources (else: bun run link:build)", () => {
    const stamp = JSON.parse(
      readFileSync(join(repoRoot, "packages/link/generated/stamp.json"), "utf8"),
    ) as { sources: string };
    expect(stamp.sources).toBe(sourceHash());
  });

  test("gives every byte of the test vectors", () => {
    expect(JSON.parse(link.testVectors())).toEqual(vectors);
  });

  test("the pairing address (#147): the crate's vector, and a fresh secret per session", () => {
    const key = hex(vectors["device public key"]!);
    const counting = Uint8Array.from({ length: 16 }, (_, i) => i);
    expect(link.pairingAddress(key, counting)).toBe(
      "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw",
    );
    const a = link.drawQrSecret();
    expect(a.length).toBe(16);
    expect(toHex(a)).not.toBe(toHex(link.drawQrSecret()));
    expect(() => link.pairingAddress(key, new Uint8Array(15))).toThrow();
    expect(link.pairingAddress(key, a).length).toBe(90);
  });

  test("the vector's values through the public functions", () => {
    expect(toHex(link.hubPublicKey(hex(vectors["hub static private"]!)))).toBe(
      vectors["hub static public"]!,
    );
    const seed = hex(vectors["device seed"]!);
    expect(toHex(link.devicePublicKey(seed))).toBe(vectors["device public key"]!);
    const hubId = hex(vectors["hub id"]!);
    const h = hex(vectors["nk h"]!);
    expect(toHex(link.signedPayload(MODE.connect, hubId, h, link.devicePublicKey(seed)))).toBe(
      vectors["nk signed payload"]!,
    );
    expect(toHex(link.sign(seed, MODE.connect, hubId, h))).toBe(vectors["nk signature"]!);
    expect(toHex(link.sign(seed, MODE.pair, hubId, hex(vectors["nx h"]!)))).toBe(
      vectors["pair signature"]!,
    );
    // The hub reads the vector's frame 1 with its key, and not with another.
    const hs = link.HubHandshake.accept(
      hex(vectors["hub static private"]!),
      hex(vectors["nk frame 1"]!),
    );
    expect(hs.mode).toBe(MODE.connect);
    expect(() =>
      link.HubHandshake.accept(link.generateHubKey().subarray(0, 32), hex(vectors["nk frame 1"]!)),
    ).toThrow("noise message did not verify");
  });
});

function connect(mode: "connect" | "pair") {
  const key = link.generateHubKey();
  const [priv, pub] = [key.subarray(0, 32), key.subarray(32)];
  const dev = mode === "connect" ? link.DeviceHandshake.connect(pub) : link.DeviceHandshake.pair();
  const hub = link.HubHandshake.accept(priv, dev.frame1);
  const payload = new TextEncoder().encode('{"t":"hub"}');
  const hubSide = hub.respond(payload);
  const devSide = dev.finish(hubSide.frame);
  return { pub, priv, hubSide, devSide };
}

describe("a link between the two sides", () => {
  for (const mode of ["connect", "pair"] as const)
    test(`${mode}: the same h and the hub's key, then frames both ways`, () => {
      const { pub, hubSide, devSide } = connect(mode);
      expect(new TextDecoder().decode(devSide.payload)).toBe('{"t":"hub"}');
      expect(toHex(devSide.hash)).toBe(toHex(hubSide.hash));
      expect(toHex(devSide.hubKey)).toBe(toHex(pub));
      const d = new SecureLink(devSide.takeLink());
      const h = new SecureLink(hubSide.takeLink());
      expect(h.open(d.sealText('{"t":"hello"}'))).toEqual({ kind: "text", text: '{"t":"hello"}' });
      expect(d.open(h.sealBinary(new Uint8Array([1, 2, 3])))).toEqual({
        kind: "binary",
        bytes: new Uint8Array([1, 2, 3]),
      });
    });

  test("frame 1's size and header", () => {
    const { pub } = connect("connect");
    const f = link.DeviceHandshake.connect(pub).frame1;
    expect([f.length, f[0], f[1]]).toEqual([50, 3, MODE.connect]);
    expect(link.DeviceHandshake.pair().frame1.length).toBe(34);
  });

  test("another version, an unknown mode, a text hello: refused", () => {
    const { priv } = connect("connect");
    expect(() => link.HubHandshake.accept(priv, new Uint8Array([2, 1, 0]))).toThrow(
      "protocol version 2, not 3",
    );
    expect(() => link.HubHandshake.accept(priv, new Uint8Array([3, 7, 0]))).toThrow("unknown mode");
    expect(() => link.HubHandshake.accept(priv, new TextEncoder().encode('{"t":"hello"}'))).toThrow(
      "protocol version 123",
    );
  });

  test("a replayed frame fails and closes the link", () => {
    const { hubSide, devSide } = connect("connect");
    const d = new SecureLink(devSide.takeLink());
    const h = new SecureLink(hubSide.takeLink());
    const frame = d.sealText('{"t":"event"}');
    h.open(frame);
    expect(() => h.open(frame)).toThrow("noise message did not verify");
    expect(h.closed).toBe(true);
    expect(() => h.open(d.sealText("{}"))).toThrow("link closed");
  });

  test("reordered, truncated and changed frames fail", () => {
    for (const spoil of [
      (a: Uint8Array, b: Uint8Array) => [b, a],
      (a: Uint8Array) => [a.subarray(0, a.length - 1)],
      (a: Uint8Array) => [Uint8Array.from(a, (x, i) => (i === 3 ? x ^ 1 : x))],
    ]) {
      const { hubSide, devSide } = connect("connect");
      const d = new SecureLink(devSide.takeLink());
      const h = new SecureLink(hubSide.takeLink());
      const frames = spoil(d.sealText('{"a":1}'), d.sealText('{"b":2}'));
      expect(() => h.open(frames[0]!)).toThrow();
    }
  });

  test("an unknown kind is reported, not fatal", () => {
    const { hubSide, devSide } = connect("connect");
    const raw = devSide.takeLink();
    const h = new SecureLink(hubSide.takeLink());
    expect(h.open(raw.seal(9, new Uint8Array()))).toEqual({ kind: "other", byte: 9 });
    expect(h.open(raw.seal(KIND.text, new TextEncoder().encode("{}")))).toEqual({
      kind: "text",
      text: "{}",
    });
  });
});

describe("the pairing code's PAKE (the seam)", () => {
  const code = new TextEncoder().encode("481516");
  const h = new Uint8Array(32).fill(7);

  test("the right code confirms both ways", () => {
    const hub = link.HubPake.start("code", code, h);
    expect(hub.message.length).toBe(33);
    const dev = link.DevicePake.reply("code", code, h, hub.message);
    const hubMac = hub.finish(dev.message, dev.mac);
    expect(() => dev.confirm(hubMac)).not.toThrow();
  });

  test("a wrong code fails at the hub", () => {
    const hub = link.HubPake.start("code", code, h);
    const dev = link.DevicePake.reply("code", new TextEncoder().encode("481517"), h, hub.message);
    expect(() => hub.finish(dev.message, dev.mac)).toThrow("confirmation did not match");
  });

  test("a code is six digits", () => {
    expect(link.drawCode()).toMatch(/^\d{6}$/);
    expect(() => link.HubPake.start("code", new TextEncoder().encode("12345"), h)).toThrow(
      "not a pairing secret",
    );
  });
});
