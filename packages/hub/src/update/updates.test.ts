import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeImageChunk,
  UPDATE_REASONS,
  type UpdateCancel,
  type UpdateOffer,
} from "@openshrimp/protocol";
import { ManualClock } from "../test-kit.ts";
import { buildTestImage, checkImage } from "./image.ts";
import { manifestFor, signManifest } from "./manifest.ts";
import {
  AWAY_MS,
  fileRecords,
  PROOF_WAIT_MS,
  reasonText,
  STALL_MS,
  Updates,
  memoryRecords,
  type UpdatePeer,
} from "./updates.ts";

// The hub's update sessions with a scripted peer: the timers, the words for every reason, and
// the records of what each device runs.

function setup() {
  const clock = new ManualClock();
  const log: string[] = [];
  const updates = new Updates(clock, (l) => log.push(l), memoryRecords(), 7);
  const sent: (UpdateOffer | UpdateCancel)[] = [];
  const chunks: { id: number; offset: number; length: number }[] = [];
  const peer = (connection: number): UpdatePeer => ({
    connection,
    key: "desk-key",
    name: "desk",
    firmware: "0.2.3",
    send: (m) => sent.push(m),
    sendBinary: (b) => {
      const c = decodeImageChunk(b)!;
      chunks.push({ id: c.id, offset: c.offset, length: c.data.length });
    },
  });
  updates.connected(peer(1));
  const img = checkImage(buildTestImage({ body: new Uint8Array(40_000) }));
  if (!img.ok) throw new Error(img.error);
  const fields = manifestFor(img.image, { version: "0.3.0", order: 2 });
  if (!fields.ok) throw new Error(fields.error);
  const manifest = signManifest(fields.fields, new Uint8Array(32).fill(5));
  const start = () => updates.start("desk", img.image, manifest);
  return { clock, log, updates, sent, chunks, peer, start, image: img.image };
}

const pull = (offset: number, credit = 8) =>
  ({ t: "update-state", id: 7, state: "pull", offset, credit }) as const;

describe("the hub's update sessions", () => {
  test("every reason the device may give has words", () => {
    for (const r of UPDATE_REASONS) expect(reasonText(r)).not.toBe(r);
  });

  test("the window: each chunk at most once per connection, never more than a pull asked", () => {
    const e = setup();
    expect(e.start()).toEqual({ ok: true, id: 7 });
    e.updates.state(1, pull(0));
    expect(e.chunks.map((c) => c.offset)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => i * 4096));
    e.updates.state(1, pull(4 * 4096));
    expect(e.chunks).toHaveLength(10); // the 9th and 10th chunks (the image is 10 chunks long)
    expect(e.chunks.at(-1)!.length).toBe(e.image.size - 9 * 4096);
    e.updates.state(1, pull(8 * 4096));
    expect(e.chunks).toHaveLength(10);
  });

  test("a device refusal or failure ends it with the device's reason, in words", () => {
    for (const [state, reason, phase] of [
      ["refused", "downgrade", "refused"],
      ["refused", "sideways", "refused"],
      ["failed", "hash", "failed"],
    ] as const) {
      const e = setup();
      e.start();
      e.updates.state(1, { t: "update-state", id: 7, state, reason });
      const s = e.updates.session(7)!;
      expect(s.phase).toBe(phase);
      expect(s.events.at(-1)).toMatchObject({ kind: phase, reason, message: reasonText(reason) });
    }
  });

  test("away too long, a stalled transfer, no word after the restart: each ends in words", () => {
    const away = setup();
    away.start();
    away.updates.state(1, pull(0));
    away.updates.disconnected(1);
    away.clock.advance(AWAY_MS);
    expect(away.updates.session(7)!.events.at(-1)).toMatchObject({
      kind: "failed",
      reason: "gone",
    });

    const stalled = setup();
    stalled.start();
    stalled.updates.state(1, pull(0));
    stalled.clock.advance(STALL_MS);
    expect(stalled.updates.session(7)!.events.at(-1)).toMatchObject({ reason: "stalled" });
    expect(stalled.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });

    const silent = setup();
    silent.start();
    silent.updates.state(1, { t: "update-state", id: 7, state: "done" });
    silent.updates.disconnected(1);
    silent.clock.advance(PROOF_WAIT_MS);
    expect(silent.updates.session(7)!.events.at(-1)).toMatchObject({ reason: "gone" });
  });

  test("a restart mid-transfer counts; the fourth start from 0 gives up", () => {
    const e = setup();
    e.start();
    for (let attempt = 1; attempt <= 3; attempt++) {
      e.updates.state(attempt, pull(0));
      e.updates.state(attempt, pull(4 * 4096));
      e.updates.disconnected(attempt);
      e.updates.connected(e.peer(attempt + 1));
    }
    e.updates.state(4, pull(0));
    const s = e.updates.session(7)!;
    expect(s.events.filter((x) => x.kind === "from-start").map((x) => x.kind)).toHaveLength(2);
    expect(s.events.at(-1)).toMatchObject({ kind: "failed", reason: "restarts" });
  });

  test("a report for an image this hub did not send is logged, not taken", () => {
    const e = setup();
    e.start();
    e.updates.state(1, { t: "update-state", id: 7, state: "done" });
    e.updates.state(1, { t: "update-state", state: "proven", image: "ab".repeat(32) });
    expect(e.updates.session(7)!.phase).toBe("restarting");
    expect(e.log.at(-1)).toContain("no update of this hub waits for it");
    expect(e.updates.records.get("desk-key")).toBeNull();
  });

  test("the records survive in the data dir", () => {
    const dir = mkdtempSync(join(tmpdir(), "openshrimp-fwrec-"));
    try {
      const path = join(dir, "firmware.json");
      fileRecords(path).set("k", { order: 3, sha256: "aa".repeat(32), version: "0.3.0" });
      expect(fileRecords(path).get("k")).toEqual({
        order: 3,
        sha256: "aa".repeat(32),
        version: "0.3.0",
      });
      expect(fileRecords(join(dir, "none.json")).get("k")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
