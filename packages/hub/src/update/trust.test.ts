import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toBase64url, type FirmwareKeyOffer } from "@openshrimp/protocol";
import { ManualClock } from "../test-kit.ts";
import {
  ASK_MS,
  askText,
  fileTrust,
  FirmwareTrustAsks,
  keyFingerprint,
  keyIdHex,
  memoryTrust,
  REPLY_MS,
} from "./trust.ts";

// The hub's side of trusting its firmware key (epic #174's task 4): only answers it asked for
// count, pairing starts over, and what each shrimp said is kept.

const K1 = new Uint8Array(32).fill(1);
const K2 = new Uint8Array(32).fill(2);
const desk = { key: "desk-key", name: "desk" };

function rig() {
  const clock = new ManualClock();
  const log: string[] = [];
  const t = new FirmwareTrustAsks(clock, (l) => log.push(l));
  const sent: FirmwareKeyOffer[] = [];
  const peer = { connection: 1, ...desk, send: (m: FirmwareKeyOffer) => sent.push(m) };
  return { clock, log, t, sent, peer };
}

describe("the hub's asks about its firmware key", () => {
  test("at pairing: the answer over the first encrypted link counts", () => {
    const r = rig();
    r.t.offeredAtPairing(desk.key, desk.name, K1);
    r.t.answer(desk, { t: "firmware-trust", key: toBase64url(K1), state: "asking" });
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
    r.t.answer(desk, { t: "firmware-trust", key: toBase64url(K1), state: "trusted" });
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("yes");
    expect(r.t.trusts(desk.key, keyIdHex(K2))).toBe("other");
  });

  test("pairing again forgets what the shrimp said (its key went with the binding)", () => {
    const r = rig();
    r.t.ask(r.peer, K1);
    r.t.answer(desk, { t: "firmware-trust", key: toBase64url(K1), state: "trusted" });
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("yes");
    r.t.paired(desk.key);
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
  });

  test("the owner's ask sends firmware-key; a state it does not know changes nothing", () => {
    const r = rig();
    const a = r.t.ask(r.peer, K1);
    expect(a).toEqual({ ok: true, id: 1, keyId: keyIdHex(K1), fingerprint: keyFingerprint(K1) });
    expect(keyFingerprint(K1)).toBe(`${keyIdHex(K1).slice(0, 4)} ${keyIdHex(K1).slice(4, 8)}`);
    expect(r.sent).toEqual([{ t: "firmware-key", key: toBase64url(K1) }]);
    r.t.answer(desk, { t: "firmware-trust", key: toBase64url(K1), state: "later" });
    expect(r.t.get(1)!.state).toBe("sent");
    expect(r.log.at(-1)).toContain('says "later"');
  });

  test("unsolicited, replayed, another device's, or after the time: nothing", () => {
    const r = rig();
    const trusted = { t: "firmware-trust", key: toBase64url(K1), state: "trusted" } as const;
    // No ask open.
    r.t.answer(desk, trusted);
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
    // Another shrimp's answer to desk's ask.
    r.t.ask(r.peer, K1);
    r.t.answer({ key: "other", name: "other" }, trusted);
    expect(r.t.trusts("other", keyIdHex(K1))).toBe("none");
    // Declined, then a "trusted" again (replayed): nothing.
    r.t.answer(desk, { ...trusted, state: "declined" });
    r.t.answer(desk, trusted);
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
    // Asking, but not answered in ten minutes: over; a late answer is unsolicited.
    r.t.ask(r.peer, K1);
    r.t.answer(desk, { ...trusted, state: "asking" });
    r.clock.advance(ASK_MS);
    expect(r.t.get(2)!.state).toBe("timeout");
    r.t.answer(desk, trusted);
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
  });

  test("a shrimp too old to know firmware-key: no reply at all ends the ask at once, in words", () => {
    const r = rig();
    r.t.ask(r.peer, K1);
    r.clock.advance(REPLY_MS - 1);
    expect(r.t.get(1)!.state).toBe("sent");
    r.clock.advance(1);
    expect(r.t.get(1)!.state).toBe("no-reply");
    expect(askText("no-reply", "desk")).toContain("its firmware is likely older");
    // A shrimp that knows it answers at once: the reply timer does not end its ask.
    r.t.ask(r.peer, K1);
    r.t.answer(desk, { t: "firmware-trust", key: toBase64url(K1), state: "asking" });
    r.clock.advance(REPLY_MS * 2);
    expect(r.t.get(2)!.state).toBe("asking");
  });

  test("a No earlier: the shrimp says so, and the owner hears how to be asked again", () => {
    const r = rig();
    r.t.ask(r.peer, K1);
    r.t.answer(desk, { t: "firmware-trust", key: toBase64url(K1), state: "declined-earlier" });
    expect(r.t.get(1)!.state).toBe("declined-earlier");
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
    expect(askText("declined-earlier", "desk")).toContain("asks again only after a restart");
  });

  test("a device's words reach the log quoted, on one line", () => {
    const r = rig();
    r.t.answer(desk, { t: "firmware-trust", key: toBase64url(K1), state: "x\nfake: line" });
    expect(r.log.at(-1)).toContain('says "x\\nfake: line"');
    expect(r.log.every((l) => !l.includes("\n"))).toBe(true);
  });

  test("device remove drops what the device said (prune)", () => {
    const records = memoryTrust();
    const t = new FirmwareTrustAsks(new ManualClock(), () => {}, records);
    records.set("desk-key", "aa");
    records.set("lab-key", "bb");
    t.prune((k) => k === "lab-key");
    expect(records.keys()).toEqual(["lab-key"]);
  });

  test("the records are kept in a file, mode 0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-trust-"));
    try {
      const path = join(dir, "firmware-trust.json");
      const a = fileTrust(path);
      a.set(desk.key, "abcd");
      expect(fileTrust(path).get(desk.key)).toBe("abcd");
      a.set(desk.key, null);
      expect(fileTrust(path).get(desk.key)).toBeNull();
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
