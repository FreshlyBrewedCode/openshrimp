import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  compareFirmware,
  decodeImageChunk,
  IMAGE_CHUNK_BYTES,
  parseDeviceMessage,
  parseHubMessage,
  toBase64url,
  type UpdateCancel,
  type UpdateOffer,
  type UpdateState,
} from "@openshrimp/protocol";
import { ManualClock } from "../test-kit.ts";
import { keyFromText, manifestFor, signManifest } from "./signing.ts";
import { buildTestImage, checkImage, type FirmwareImage } from "./image.ts";
import { ANSWER_MS, AWAY_MS, MAX_ATTEMPTS, PROOF_MS, Updates, type UpdatePeer } from "./updates.ts";

// The hub's side of an update (spike #155) against fake peers: what it offers, what it sends for
// each pull, how it resumes, and how it follows the restart to "proven" or "rolled back".

const image = (version = "0.1.1+bbbbbbb", size = 3 * IMAGE_CHUNK_BYTES + 100): FirmwareImage => {
  const r = checkImage(buildTestImage({ version, body: new Uint8Array(size).fill(0x5a) }));
  if (!r.ok) throw new Error(r.error);
  return r.image;
};

/** The image and its manifest, signed by a made-up owner key. */
const OWNER = keyFromText("60".repeat(32));
const im = (i: FirmwareImage) => [i, signManifest(manifestFor(i), OWNER)] as const;

/** A device as the hub sees it: what it was sent, by connection. */
class Peer implements UpdatePeer {
  sent: (UpdateOffer | UpdateCancel)[] = [];
  chunks: { id: number; offset: number; data: Uint8Array }[] = [];
  constructor(
    readonly connection: number,
    readonly firmware = "0.1.0+aaaaaaa",
    readonly key = "desk-key",
    readonly name = "desk",
  ) {}
  send(m: UpdateOffer | UpdateCancel) {
    // Every message is one the protocol allows.
    const r = parseHubMessage(JSON.stringify(m));
    if (!r.ok) throw new Error(r.error);
    this.sent.push(m);
  }
  sendBinary(bytes: Uint8Array) {
    const c = decodeImageChunk(bytes);
    if (!c) throw new Error("not an image chunk");
    this.chunks.push({ ...c, data: c.data.slice() });
  }
}

const state = (m: Omit<UpdateState, "t">): UpdateState => {
  const s = { t: "update-state" as const, ...m };
  const r = parseDeviceMessage(JSON.stringify(s));
  if (!r.ok) throw new Error(r.error);
  return s;
};

function setup() {
  const clock = new ManualClock();
  const lines: string[] = [];
  const u = new Updates(clock, (l) => lines.push(l), 7);
  return { clock, lines, u };
}

/** Pull everything, `credit` chunks a time, the way the board does; returns the bytes. */
function pullAll(u: Updates, p: Peer, id: number, size: number, from = 0, credit = 8): Uint8Array {
  const got = new Uint8Array(size);
  let have = from;
  for (const c of p.chunks) got.set(c.data, c.offset);
  while (have < size) {
    const before = p.chunks.length;
    u.state(p.connection, state({ id, state: "pull", offset: have, credit }));
    for (const c of p.chunks.slice(before)) {
      expect(c.offset).toBe(have);
      got.set(c.data, c.offset);
      have += c.data.length;
    }
    if (p.chunks.length === before) throw new Error(`nothing sent for a pull at ${have}`);
  }
  return got;
}

describe("the offer", () => {
  test("goes to a connected device on the encrypted link, with the image's version, size and hash", () => {
    const { u } = setup();
    const p = new Peer(1);
    u.connected(p);
    const img = image();
    const r = u.start("desk", ...im(img));
    expect(r.ok).toBe(true);
    expect(p.sent).toEqual([
      {
        t: "update",
        id: 7,
        manifest: toBase64url(im(img)[1]),
        chunk: IMAGE_CHUNK_BYTES,
        origin: "owner",
      },
    ]);
  });

  test("refused for a device that is not connected, the same version, an older one", () => {
    const { u } = setup();
    expect(u.start("desk", ...im(image()))).toMatchObject({ ok: false, status: 409 });
    u.connected(new Peer(1, "0.2.0+ccccccc"));
    expect(u.start("desk", ...im(image("0.2.0+ccccccc")))).toMatchObject({
      ok: false,
      error: "desk runs 0.2.0+ccccccc already",
    });
    const older = u.start("desk", ...im(image("0.1.9+ddddddd")));
    expect(older.ok).toBe(false);
    expect(!older.ok && older.error).toContain("--allow-downgrade");
  });

  test("an older version with allowDowngrade says so in the offer; a rebuild of the same version needs no flag", () => {
    const { u } = setup();
    const p = new Peer(1, "0.2.0+ccccccc");
    u.connected(p);
    expect(u.start("desk", ...im(image("0.1.0+aaaaaaa")), { allowDowngrade: true }).ok).toBe(true);
    expect((p.sent[0] as UpdateOffer).downgrade).toBe(true);
    const q = new Peer(2, "0.1.0+aaaaaaa", "other-key", "shelf");
    u.connected(q);
    expect(u.start("shelf", ...im(image("0.1.0+eeeeeee"))).ok).toBe(true);
    expect((q.sent[0] as UpdateOffer).downgrade).toBeUndefined();
  });

  test("one update per device at a time", () => {
    const { u } = setup();
    u.connected(new Peer(1));
    expect(u.start("desk", ...im(image())).ok).toBe(true);
    expect(u.start("desk", ...im(image("0.1.2+fffffff")))).toMatchObject({ ok: false });
  });

  test("no answer within the time: the firmware does not know updates", () => {
    const { u, clock } = setup();
    u.connected(new Peer(1));
    const r = u.start("desk", ...im(image()));
    clock.advance(ANSWER_MS);
    const s = u.session(r.ok ? r.id : 0)!;
    expect(s.phase).toBe("failed");
    expect(s.events.at(-1)).toMatchObject({ kind: "failed", reason: "no-answer" });
  });
});

describe("the transfer", () => {
  test("only what a pull asks for, each chunk once per connection; the bytes arrive whole", () => {
    const { u } = setup();
    const p = new Peer(1);
    u.connected(p);
    const img = image();
    u.start("desk", ...im(img));
    u.state(1, state({ id: 7, state: "pull", offset: 0, credit: 2 }));
    expect(p.chunks.map((c) => c.offset)).toEqual([0, IMAGE_CHUNK_BYTES]);
    // The device asks again after the first chunk: only the third is new.
    u.state(1, state({ id: 7, state: "pull", offset: IMAGE_CHUNK_BYTES, credit: 2 }));
    expect(p.chunks.map((c) => c.offset)).toEqual([0, IMAGE_CHUNK_BYTES, 2 * IMAGE_CHUNK_BYTES]);
    const got = pullAll(u, p, 7, img.size, 3 * IMAGE_CHUNK_BYTES);
    expect(createHash("sha256").update(got).digest("hex")).toBe(img.sha256);
    expect(p.chunks.length).toBe(4);
  });

  test("a pull for another offer's id, or from another device, is ignored", () => {
    const { u } = setup();
    const p = new Peer(1);
    const q = new Peer(2, "0.1.0+aaaaaaa", "other-key", "shelf");
    u.connected(p);
    u.connected(q);
    u.start("desk", ...im(image()));
    u.state(1, state({ id: 99, state: "pull", offset: 0, credit: 4 }));
    u.state(2, state({ id: 7, state: "pull", offset: 0, credit: 4 }));
    expect(p.chunks.length + q.chunks.length).toBe(0);
  });

  test("the device drops off and comes back: offered again, resumed where it was", () => {
    const { u } = setup();
    const p = new Peer(1);
    u.connected(p);
    const img = image();
    u.start("desk", ...im(img));
    u.state(1, state({ id: 7, state: "pull", offset: 0, credit: 2 }));
    u.disconnected(1);
    const s = u.session(7)!;
    expect(s.events.at(-1)).toMatchObject({ kind: "away" });
    const back = new Peer(2);
    u.connected(back);
    expect(back.sent).toEqual([expect.objectContaining({ t: "update", id: 7 })]);
    // It has both chunks (the same boot): it resumes at the third; nothing is sent twice.
    pullAll(u, back, 7, img.size, 2 * IMAGE_CHUNK_BYTES);
    expect(back.chunks[0]!.offset).toBe(2 * IMAGE_CHUNK_BYTES);
    expect(s.events.some((e) => e.kind === "resumed")).toBe(true);
    expect(s.attempt).toBe(1);
  });

  test("the device restarted mid-transfer: it starts from 0, another attempt, at most a few", () => {
    const { u } = setup();
    u.connected(new Peer(1));
    u.start("desk", ...im(image()));
    u.state(1, state({ id: 7, state: "pull", offset: 0, credit: 2 }));
    u.state(1, state({ id: 7, state: "pull", offset: IMAGE_CHUNK_BYTES, credit: 2 }));
    for (let i = 2; i <= MAX_ATTEMPTS + 1; i++) {
      u.disconnected(i - 1);
      const p = new Peer(i);
      u.connected(p);
      u.state(i, state({ id: 7, state: "pull", offset: 0, credit: 2 }));
      u.state(i, state({ id: 7, state: "pull", offset: IMAGE_CHUNK_BYTES, credit: 2 }));
    }
    const s = u.session(7)!;
    expect(s.phase).toBe("failed");
    expect(s.events.at(-1)).toMatchObject({ kind: "failed", reason: "link" });
  });

  test("away too long during the transfer: failed", () => {
    const { u, clock } = setup();
    u.connected(new Peer(1));
    u.start("desk", ...im(image()));
    u.state(1, state({ id: 7, state: "pull", offset: 0, credit: 2 }));
    u.disconnected(1);
    clock.advance(AWAY_MS);
    expect(u.session(7)!.events.at(-1)).toMatchObject({ kind: "failed", reason: "gone" });
  });

  test("refused or failed on the device: the reason, in words", () => {
    const { u } = setup();
    u.connected(new Peer(1));
    u.start("desk", ...im(image()));
    u.state(1, state({ id: 7, state: "refused", reason: "battery" }));
    expect(u.session(7)!.events.at(-1)).toMatchObject({
      kind: "refused",
      message: "the battery is too low to start (plug the device in)",
    });
  });

  test("cancel before the restart sends update-cancel; after `done` it is too late", () => {
    const { u } = setup();
    const p = new Peer(1);
    u.connected(p);
    u.start("desk", ...im(image()));
    expect(u.cancel(7)).toBe(true);
    expect(p.sent.at(-1)).toEqual({ t: "update-cancel", id: 7 });
    u.start("desk", ...im(image()));
    u.state(1, state({ id: 8, state: "done" }));
    expect(u.cancel(8)).toBe(false);
  });
});

describe("after the restart", () => {
  function sent() {
    const t = setup();
    const p = new Peer(1);
    t.u.connected(p);
    const img = image();
    t.u.start("desk", ...im(img));
    pullAll(t.u, p, 7, img.size);
    t.u.state(1, state({ id: 7, state: "verifying" }));
    t.u.state(1, state({ id: 7, state: "done" }));
    t.u.disconnected(1);
    return { ...t, img };
  }

  test("the device comes back on the new version and says it proved itself", () => {
    const { u, clock } = sent();
    clock.advance(9000);
    const p = new Peer(2, "0.1.1+bbbbbbb");
    u.connected(p);
    expect(p.sent).toEqual([]); // nothing offered again
    u.state(2, state({ state: "proven", firmware: "0.1.1+bbbbbbb" }));
    const s = u.session(7)!;
    expect(s.phase).toBe("proven");
    expect(s.events.map((e) => e.kind)).toEqual([
      "offered",
      "progress",
      "verifying",
      "restarting",
      "back",
      "proven",
    ]);
    expect(s.events.at(-1)).toMatchObject({ seconds: 9 });
  });

  test("the device comes back on the old version and says it rolled back", () => {
    const { u } = sent();
    u.connected(new Peer(2, "0.1.0+aaaaaaa"));
    u.state(2, state({ state: "rolled-back", firmware: "0.1.1+bbbbbbb", reason: "timeout" }));
    expect(u.session(7)!.events.at(-1)).toMatchObject({
      kind: "rolled-back",
      firmware: "0.1.1+bbbbbbb",
      reason: "timeout",
    });
  });

  test("no word within the proof time: failed, said plainly", () => {
    const { u, clock } = sent();
    clock.advance(PROOF_MS);
    expect(u.session(7)!.events.at(-1)).toMatchObject({ kind: "failed", reason: "gone" });
  });

  test("a report with no update waiting is only logged", () => {
    const { u, lines } = setup();
    u.connected(new Peer(1, "0.1.1+bbbbbbb"));
    u.state(1, state({ state: "proven", firmware: "0.1.1+bbbbbbb" }));
    expect(lines.at(-1)).toContain("proven");
  });
});

describe("versions", () => {
  test("compared by the semver core; the build orders nothing", () => {
    expect(compareFirmware("0.1.1+b", "0.1.0+a")).toBe(1);
    expect(compareFirmware("0.1.0+b", "0.1.0+a")).toBe(0);
    expect(compareFirmware("0.0.9", "0.1.0+a")).toBe(-1);
    expect(compareFirmware("0.10.0", "0.9.0")).toBe(1);
    expect(compareFirmware("lab", "0.1.0")).toBeNull();
  });
});
