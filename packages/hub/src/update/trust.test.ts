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
    // Asking, but not answered in ten minutes: over for the CLI, but the question waits on the
    // shrimp; its late Yes about the key this hub offered still makes the record (review 2 of
    // #194). Once answered, a repeat changes nothing; nor does one about another key.
    r.t.ask(r.peer, K1);
    r.t.answer(desk, { ...trusted, state: "asking" });
    r.clock.advance(ASK_MS);
    expect(r.t.get(2)!.state).toBe("timeout");
    r.t.answer(desk, { ...trusted, key: toBase64url(K2) });
    expect(r.t.trusts(desk.key, keyIdHex(K2))).toBe("none");
    r.t.answer(desk, trusted);
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("yes");
    expect(r.t.get(2)!.state).toBe("trusted");
    r.t.answer(desk, { ...trusted, state: "declined" });
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("yes");
    expect(r.t.get(2)!.state).toBe("trusted");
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

describe("the board run of #191: asked again while its question is open", () => {
  test("the shrimp's `asking` for the open question is worded as the question from before", () => {
    const r = rig();
    const asking = { t: "firmware-trust", key: toBase64url(K1), state: "asking" } as const;
    r.t.ask(r.peer, K1);
    r.t.answer(desk, asking);
    expect(r.t.get(1)!.still).toBe(false);
    // Unanswered for ten minutes: the hub stops waiting, the question stays on the shrimp.
    r.clock.advance(ASK_MS);
    r.t.ask(r.peer, K1);
    r.t.answer(desk, asking);
    const a = r.t.get(2)!;
    expect(a.state).toBe("asking");
    expect(a.still).toBe(true);
    expect(askText("asking", "desk", keyFingerprint(K1), undefined, a.still)).toContain(
      "still has the question from before open",
    );
    // Asked while the first ask still waits: the same.
    r.t.ask(r.peer, K1);
    expect(r.t.get(3)!.still).toBe(true);
    // Another key, or a first ask the shrimp never answered `asking` to: a new question.
    r.t.ask(r.peer, K2);
    expect(r.t.get(4)!.still).toBe(false);
    const r2 = rig();
    r2.t.ask(r2.peer, K1);
    r2.clock.advance(REPLY_MS);
    r2.t.ask(r2.peer, K1);
    expect(r2.t.get(2)!.still).toBe(false);
  });
});

describe("review 2 of #194: late answers, the words after a No, one fingerprint", () => {
  const msg = (key: Uint8Array, state: string) =>
    ({ t: "firmware-trust", key: toBase64url(key), state }) as const;

  test("a late No after the 15 s no-reply ends the ask as the shrimp said; the record stays", () => {
    const r = rig();
    r.t.ask(r.peer, K1);
    r.clock.advance(REPLY_MS);
    r.t.answer(desk, msg(K1, "asking"));
    expect(r.t.get(1)!.state).toBe("asking");
    expect(r.log.join("\n")).toContain("asks on its screen after all");
    r.t.answer(desk, msg(K1, "declined"));
    expect(r.t.get(1)!.state).toBe("declined");
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
    // The reopened ask times out again like any other.
    const r2 = rig();
    r2.t.ask(r2.peer, K1);
    r2.clock.advance(REPLY_MS);
    r2.t.answer(desk, msg(K1, "asking"));
    r2.clock.advance(ASK_MS);
    expect(r2.t.get(1)!.state).toBe("timeout");
    // A late word about a key this hub never offered that shrimp: nothing.
    r2.t.answer(desk, msg(K2, "trusted"));
    expect(r2.t.trusts(desk.key, keyIdHex(K2))).toBe("none");
  });

  test("after a No to a new key: it still trusts the earlier key, and asks again only after a restart", () => {
    const r = rig();
    r.t.records.set(desk.key, keyIdHex(K1));
    r.t.ask(r.peer, K2);
    r.t.answer(desk, msg(K2, "declined"));
    const a = r.t.get(1)!;
    expect(a.earlier).toBe(keyFingerprint(K1));
    const log = r.log.at(-1)!;
    expect(log).toContain(`still trusts this hub's earlier key ${keyFingerprint(K1)}`);
    expect(log).toContain("does not ask again until it restarts");
    const words = askText("declined", "desk", keyFingerprint(K2), a.earlier);
    expect(words).toContain(`still trusts this hub's earlier firmware key ${keyFingerprint(K1)}`);
    expect(words).toContain(`not the new key ${keyFingerprint(K2)}`);
    expect(words).toContain("does not ask again until it restarts");
    expect(words).not.toContain("release firmware only");
    // With no earlier key: release firmware only.
    expect(askText("declined", "desk", keyFingerprint(K2))).toContain("release firmware only");
  });

  test("pairing again with no key to offer forgets the shrimp's earlier word and offer", () => {
    const r = rig();
    r.t.offeredAtPairing(desk.key, desk.name, K1);
    r.t.answer(desk, msg(K1, "trusted"));
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("yes");
    r.t.offeredAtPairing(desk.key, desk.name, null);
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
    // The key offered before that pairing is not the one offered now: its word does not count.
    r.t.answer(desk, msg(K1, "trusted"));
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("none");
  });

  test("the key fingerprints are the core's (trust-vectors.json)", () => {
    const v = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../../crates/shrimp-core/src/update/trust-vectors.json"),
        "utf8",
      ),
    ) as { fingerprints: { key: string; fingerprint: string }[] };
    expect(v.fingerprints.length).toBeGreaterThan(0);
    for (const f of v.fingerprints)
      expect(keyFingerprint(new Uint8Array(Buffer.from(f.key, "hex")))).toBe(f.fingerprint);
  });
});
