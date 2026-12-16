import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeImageChunk,
  UPDATE_REASONS,
  type FirmwareKeyOffer,
  type UpdateCancel,
  type UpdateOffer,
} from "@openshrimp/protocol";
import { ManualClock } from "../test-kit.ts";
import { buildTestImage, checkImage } from "./image.ts";
import { manifestFor, signManifest } from "./manifest.ts";
import { cancelCommand, describe as describeEvent, type Caller } from "./cli-update.ts";
import { handleUpdate } from "./update-api.ts";
import {
  ANSWER_MS,
  ASK_ENDED,
  ASK_MS,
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
  const sent: (UpdateOffer | UpdateCancel | FirmwareKeyOffer)[] = [];
  const chunks: { id: number; offset: number; length: number }[] = [];
  const peer = (connection: number): UpdatePeer => ({
    connection,
    key: "desk-key",
    name: "desk",
    model: "shrimp-c6",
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
  return { clock, log, updates, sent, chunks, peer, start, image: img.image, manifest };
}

/** An `--ask` offer to firmware that says its image (it asks "Update?"), on connection 2. */
function asking() {
  const e = setup();
  e.updates.disconnected(1);
  e.updates.connected({ ...e.peer(2), image: "cd".repeat(32), order: 1 });
  const r = e.updates.start("desk", e.image, e.manifest, { ask: true });
  if (!r.ok) throw new Error(r.error);
  return e;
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

  test("how far it is, for the phone (#270): null before a chunk, then the share it has", () => {
    const e = setup();
    expect(e.updates.progress("desk")).toBeNull();
    e.start();
    expect(e.updates.progress("desk")).toBeNull();
    e.updates.state(1, pull(0));
    expect(e.updates.progress("desk")).toBeNull();
    e.updates.state(1, pull(4 * 4096));
    expect(e.updates.progress("desk")).toBe(Math.floor(((4 * 4096) / e.image.size) * 100));
    e.updates.state(1, { t: "update-state", id: 7, state: "verifying" });
    expect(e.updates.progress("desk")).toBe(100);
    expect(e.updates.progress("bedside")).toBeNull();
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

  test("--ask offers `auto`: the shrimp asks on its screen, and the hub waits for the answer", () => {
    // Firmware that knows updates (its `hello` says its image): a day for Update or Later.
    const e = setup();
    e.updates.disconnected(1);
    e.updates.connected({ ...e.peer(2), image: "cd".repeat(32), order: 1 });
    expect(e.updates.start("desk", e.image, e.manifest, { ask: true })).toEqual({
      ok: true,
      id: 7,
    });
    expect(e.sent.at(-1)).toMatchObject({ t: "update", id: 7, origin: "auto" });
    expect(e.updates.session(7)!.events.at(-1)).toMatchObject({ kind: "offered", ask: true });
    e.clock.advance(ANSWER_MS * 10);
    expect(e.updates.session(7)!.phase).toBe("offered");
    // Update on the screen: its first `pull`, as for the owner's own command.
    e.updates.state(2, pull(0));
    expect(e.updates.session(7)!.phase).toBe("sending");

    // Later: `refused` `approval`, in words that say so.
    const later = setup();
    later.updates.disconnected(1);
    later.updates.connected({ ...later.peer(2), image: "cd".repeat(32), order: 1 });
    later.updates.start("desk", later.image, later.manifest, { ask: true });
    later.updates.state(2, { t: "update-state", id: 7, state: "refused", reason: "approval" });
    expect(later.updates.session(7)!.events.at(-1)).toMatchObject({
      kind: "refused",
      reason: "approval",
    });
    expect(reasonText("approval")).toContain("Later");

    // No answer for a day: it ends `no-answer` (the system update offers again on its rhythm).
    const silent = setup();
    silent.updates.disconnected(1);
    silent.updates.connected({ ...silent.peer(2), image: "cd".repeat(32), order: 1 });
    silent.updates.start("desk", silent.image, silent.manifest, { ask: true });
    silent.clock.advance(ASK_MS);
    expect(silent.updates.session(7)!.events.at(-1)).toMatchObject({ reason: "no-answer" });
  });

  test("an ask that ends unanswered is withdrawn: `update-cancel` now, or when it is back", () => {
    // Connected: the cancel goes at once, and the words say what happened.
    const e = asking();
    e.clock.advance(ASK_MS);
    expect(e.updates.session(7)!.events.at(-1)).toMatchObject({
      kind: "failed",
      reason: "no-answer",
      message: ASK_ENDED.unanswered,
    });
    expect(e.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });
    expect(describeEvent(e.updates.session(7)!.events.at(-1)!, "desk")).toContain(
      'nobody answered "Update?"',
    );
    expect(describeEvent(e.updates.session(7)!.events.at(-1)!, "desk")).not.toContain("USB");

    // Away when the day ends: the cancel waits for its return (as the owner's cancel does).
    const away = asking();
    away.updates.disconnected(2);
    away.clock.advance(ASK_MS);
    expect(away.updates.session(7)!.events.at(-1)).toMatchObject({ reason: "no-answer" });
    expect(away.sent.filter((m) => m.t === "update-cancel")).toEqual([]);
    away.updates.connected({ ...away.peer(3), image: "cd".repeat(32), order: 1 });
    expect(away.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });
  });

  test("an ask waits out its day while the shrimp is away, from the first offer", () => {
    const e = asking();
    // Away 11 minutes: an ask that is not answered yet is not `gone` (the question waits).
    e.updates.disconnected(2);
    e.clock.advance(AWAY_MS + 60_000);
    expect(e.updates.session(7)!.phase).toBe("offered");
    // Back: offered again, but the day still counts from the first offer.
    e.updates.connected({ ...e.peer(3), image: "cd".repeat(32), order: 1 });
    e.clock.advance(ASK_MS / 2);
    e.updates.disconnected(3);
    e.updates.connected({ ...e.peer(4), image: "cd".repeat(32), order: 1 });
    e.clock.advance(ASK_MS / 2 - AWAY_MS - 60_000 - 1);
    expect(e.updates.session(7)!.phase).toBe("offered");
    e.clock.advance(1);
    expect(e.updates.session(7)!.events.at(-1)).toMatchObject({ reason: "no-answer" });
    expect(e.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });
  });

  test("Update below the power rule: a pull of no chunks; a day later the words say so", () => {
    const e = asking();
    e.updates.state(2, pull(0, 0));
    const s = e.updates.session(7)!;
    expect(s.phase).toBe("offered");
    expect(s.events.at(-1)).toEqual({ kind: "approved", n: s.events.length });
    expect(e.chunks).toEqual([]);
    expect(describeEvent(s.events.at(-1)!, "desk")).toContain("plugged in");
    // Said again after a reconnect: one event.
    e.updates.state(2, pull(0, 0));
    expect(s.events.filter((x) => x.kind === "approved")).toHaveLength(1);
    // The cable never came: the day ends with its own words.
    e.clock.advance(ASK_MS);
    expect(s.events.at(-1)).toMatchObject({
      reason: "no-answer",
      message: ASK_ENDED.unplugged,
    });
    expect(e.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });
    // Plugged in in time: the real pull starts the transfer.
    const plugged = asking();
    plugged.updates.state(2, pull(0, 0));
    plugged.clock.advance(ASK_MS - 1);
    plugged.updates.state(2, pull(0));
    expect(plugged.updates.session(7)!.phase).toBe("sending");
    expect(plugged.chunks.length).toBeGreaterThan(0);
  });

  test("away too long mid-transfer: `gone`, and the shrimp hears `update-cancel` when back", () => {
    const e = setup();
    e.start();
    e.updates.state(1, pull(0));
    e.updates.disconnected(1);
    e.clock.advance(AWAY_MS);
    expect(e.updates.session(7)!.events.at(-1)).toMatchObject({ reason: "gone" });
    expect(e.sent.filter((m) => m.t === "update-cancel")).toEqual([]);
    e.updates.connected(e.peer(2));
    expect(e.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });
  });

  test("a pull for an update this hub does not run (ended, or before a restart): cancelled", () => {
    // A hub that restarted knows no update: the shrimp's pull (a Yes, or one of no chunks)
    // gets `update-cancel`, and its question or its receiver goes.
    const fresh = setup();
    fresh.updates.state(1, { t: "update-state", id: 41, state: "pull", offset: 0, credit: 0 });
    expect(fresh.sent.at(-1)).toEqual({ t: "update-cancel", id: 41 });
    fresh.updates.state(1, { t: "update-state", id: 42, state: "pull", offset: 0, credit: 8 });
    expect(fresh.sent.at(-1)).toEqual({ t: "update-cancel", id: 42 });
    expect(fresh.chunks).toEqual([]);
    // An update that ended (a day without an answer): the late Update is cancelled too.
    const e = asking();
    e.clock.advance(ASK_MS);
    e.sent.length = 0;
    e.updates.state(2, pull(0));
    expect(e.sent).toEqual([{ t: "update-cancel", id: 7 }]);
    expect(e.chunks).toEqual([]);
    // Another update under way: a pull for an older id is cancelled, the running one goes on.
    const two = setup();
    two.start();
    two.updates.state(1, { t: "update-state", id: 3, state: "pull", offset: 0, credit: 8 });
    expect(two.sent.at(-1)).toEqual({ t: "update-cancel", id: 3 });
    expect(two.updates.session(7)!.over).toBe(false);
  });

  test("busy with an ask: the 409 says how to withdraw it, and `--cancel <name>` does", async () => {
    const e = asking();
    const again = e.updates.start("desk", e.image, e.manifest, { ask: true });
    expect(again).toMatchObject({ ok: false, status: 409 });
    if (again.ok) throw new Error("not refused");
    expect(again.error).toContain('asking "Update?"');
    expect(again.error).toContain("openshrimp device update --cancel desk");
    // The CLI over the API: finds the update by name, then the existing DELETE.
    const call: Caller = async (path, init) => {
      const res = await handleUpdate(
        new Request(`http://127.0.0.1/api/device-update${path}`, init),
        `/api/device-update${path.split("?")[0]}`.replace(/\/$/, ""),
        e.updates,
        null,
      );
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const out: string[] = [];
    const err: string[] = [];
    expect(
      await cancelCommand({ name: "desk", call, out: (l) => out.push(l), err: (l) => err.push(l) }),
    ).toBe(0);
    expect(out).toEqual(["Cancelled update #7 of desk."]);
    expect(e.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });
    expect(e.updates.session(7)!.phase).toBe("cancelled");
    // Nothing under way any more: said so.
    expect(
      await cancelCommand({ name: "desk", call, out: (l) => out.push(l), err: (l) => err.push(l) }),
    ).toBe(1);
    expect(err.at(-1)).toBe("no update under way for desk");
  });

  test("--ask to firmware that never said its image: the usual 20 s for an answer", () => {
    const e = setup();
    e.updates.start("desk", e.image, e.manifest, { ask: true });
    expect(e.sent.at(-1)).toMatchObject({ origin: "auto" });
    e.clock.advance(ANSWER_MS);
    expect(e.updates.session(7)!.events.at(-1)).toMatchObject({ reason: "no-answer" });
  });

  test("the owner's own command still offers `owner`", () => {
    const e = setup();
    e.start();
    expect(e.sent.at(-1)).toMatchObject({ t: "update", origin: "owner" });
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

  test("a device that missed a chunk fails `gap`: offered again, it starts from byte 0", () => {
    const e = setup();
    e.start();
    e.updates.state(1, pull(0));
    // The chunk at 4096 was dropped on the device; it wrote chunk 0, saw chunk 2 and gave up.
    e.updates.state(1, { t: "update-state", id: 7, state: "failed", reason: "gap" });
    const s = e.updates.session(7)!;
    expect(s.over).toBe(false);
    expect(e.sent.filter((m) => m.t === "update")).toHaveLength(2);
    expect(s.events.at(-2)).toEqual({ kind: "from-start", attempt: 2, n: expect.any(Number) });
    e.chunks.length = 0;
    e.updates.state(1, pull(0));
    expect(e.chunks.map((c) => c.offset)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => i * 4096));
    // Not for ever.
    e.updates.state(1, { t: "update-state", id: 7, state: "failed", reason: "gap" });
    e.updates.state(1, { t: "update-state", id: 7, state: "failed", reason: "gap" });
    expect(s.events.at(-1)).toMatchObject({ kind: "failed", reason: "gap" });
  });

  test("a device short of memory: refused `memory` in words; mid-transfer, offered again", () => {
    const r = setup();
    r.start();
    r.updates.state(1, { t: "update-state", id: 7, state: "refused", reason: "memory" });
    expect(r.updates.session(7)!.events.at(-1)).toMatchObject({
      kind: "refused",
      reason: "memory",
      message: expect.stringContaining("memory for the transfer"),
    });
    const e = setup();
    e.start();
    e.updates.state(1, pull(0));
    e.updates.state(1, { t: "update-state", id: 7, state: "failed", reason: "memory" });
    const s = e.updates.session(7)!;
    expect(s.over).toBe(false);
    expect(e.sent.filter((m) => m.t === "update")).toHaveLength(2);
    expect(s.events.at(-2)).toEqual({ kind: "from-start", attempt: 2, n: expect.any(Number) });
    e.updates.state(1, { t: "update-state", id: 7, state: "failed", reason: "memory" });
    e.updates.state(1, { t: "update-state", id: 7, state: "failed", reason: "memory" });
    expect(s.events.at(-1)).toMatchObject({ kind: "failed", reason: "memory" });
  });

  test("a newer shrimp's words still work: a larger credit, another reason, another state", () => {
    const e = setup();
    e.start();
    e.updates.state(1, pull(0, 16));
    expect(e.chunks).toHaveLength(8); // this hub's window, never more
    e.updates.state(1, { t: "update-state", id: 7, state: "resting" });
    expect(e.log.at(-1)).toContain('says "resting"');
    expect(e.updates.session(7)!.phase).toBe("sending");
    e.updates.state(1, { t: "update-state", id: 7, state: "refused", reason: "thermal" });
    expect(e.updates.session(7)!.events.at(-1)).toMatchObject({
      kind: "refused",
      reason: "thermal",
      message: 'it said "thermal"',
    });
  });

  test("a cancel while the shrimp is away goes out when it is back", () => {
    const e = setup();
    e.start();
    e.updates.state(1, pull(0));
    e.updates.disconnected(1);
    expect(e.updates.cancel(7)).toBe(true);
    expect(e.sent.filter((m) => m.t === "update-cancel")).toHaveLength(0);
    e.updates.connected(e.peer(2));
    expect(e.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });
    e.updates.disconnected(2);
    e.updates.connected(e.peer(3));
    expect(e.sent.filter((m) => m.t === "update-cancel")).toHaveLength(1);
  });

  test("back after `verifying` (its `done` lost): no offer again, the report decides", () => {
    const e = setup();
    e.start();
    e.updates.state(1, pull(0));
    e.updates.state(1, { t: "update-state", id: 7, state: "verifying" });
    e.updates.disconnected(1);
    e.updates.connected(e.peer(2));
    expect(e.sent.filter((m) => m.t === "update")).toHaveLength(1);
    const s = e.updates.session(7)!;
    expect(s.phase).toBe("restarting");
    const image = Buffer.from(s.manifest.sha256).toString("hex");
    e.updates.state(2, { t: "update-state", id: 7, state: "proven", order: 2, image });
    expect(s.events.at(-1)).toMatchObject({ kind: "proven", version: "0.3.0" });
    expect(e.updates.records.get("desk-key")).toMatchObject({ order: 2 });

    // No report within the wait: it says so, not "gone" (the shrimp did come back).
    const quiet = setup();
    quiet.start();
    quiet.updates.state(1, { t: "update-state", id: 7, state: "verifying" });
    quiet.updates.disconnected(1);
    quiet.updates.connected(quiet.peer(2));
    quiet.clock.advance(PROOF_WAIT_MS);
    expect(quiet.updates.session(7)!.events.at(-1)).toMatchObject({
      kind: "failed",
      reason: "unconfirmed",
    });
  });

  test("a report names its offer by id when the shrimp kept it", () => {
    const e = setup();
    e.start();
    e.updates.state(1, { t: "update-state", id: 7, state: "done" });
    const s = e.updates.session(7)!;
    const image = Buffer.from(s.manifest.sha256).toString("hex");
    e.updates.state(1, { t: "update-state", id: 6, state: "proven", order: 2, image });
    expect(s.phase).toBe("restarting");
    e.updates.state(1, { t: "update-state", id: 7, state: "rolled-back", order: 2, image });
    expect(s.events.at(-1)).toMatchObject({ kind: "rolled-back" });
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
