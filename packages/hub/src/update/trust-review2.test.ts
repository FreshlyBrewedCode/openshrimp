import { describe, expect, test } from "bun:test";
import { toBase64url } from "@openshrimp/protocol";
import { ManualClock } from "../test-kit.ts";
import { FirmwareTrustAsks, keyIdHex, memoryTrust, REPLY_MS } from "./trust.ts";

// Second review of #194 (the trust question): what the hub records and says.

const K1 = new Uint8Array(32).fill(1);
const K2 = new Uint8Array(32).fill(2);
const desk = { key: "desk-key", name: "desk" };

function rig() {
  const clock = new ManualClock();
  const log: string[] = [];
  const records = memoryTrust();
  const t = new FirmwareTrustAsks(clock, (l) => log.push(l), records);
  const peer = { connection: 1, ...desk, send: () => {} };
  return { clock, log, t, peer, records };
}

describe("review 2 of #194: the hub's record follows the shrimp", () => {
  // The shrimp's `asking` came late (a slow link, a busy main loop): the ask ended `no-reply`
  // and the CLI told the owner the firmware is too old, while the question stays open on the
  // shrimp. The person says Yes, the shrimp keeps the key and says `trusted` over the pinned
  // link, and the hub ignores it: `device update` then refuses this hub's builds for a shrimp
  // that trusts the key.
  test("review2: a Yes after the 15 s no-reply still makes the hub's record", () => {
    const r = rig();
    r.t.ask(r.peer, K1);
    r.clock.advance(REPLY_MS);
    expect(r.t.get(1)!.state).toBe("no-reply");
    r.t.answer(desk, {
      t: "firmware-trust",
      key: toBase64url(K1),
      state: "asking",
    });
    r.t.answer(desk, {
      t: "firmware-trust",
      key: toBase64url(K1),
      state: "trusted",
    });
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("yes");
  });

  // A No to a NEW key keeps the old one on the shrimp (open point 2): firmware the old key
  // signs still installs. The hub says the shrimp "keeps the release keys only".
  test("review2: after a No to a new key, the hub does not say release keys only", () => {
    const r = rig();
    r.records.set(desk.key, keyIdHex(K1));
    r.t.ask(r.peer, K2);
    r.t.answer(desk, {
      t: "firmware-trust",
      key: toBase64url(K2),
      state: "declined",
    });
    expect(r.t.trusts(desk.key, keyIdHex(K1))).toBe("yes");
    expect(r.log.join("\n")).not.toContain("release keys only");
  });
});
