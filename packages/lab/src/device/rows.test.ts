import { expect, test } from "bun:test";
import { SecureLink } from "@openshrimp/link";
import { linkSync } from "@openshrimp/link/bun";
import { toBase64url } from "@openshrimp/protocol";
import recording from "../../../protocol/checklist.json";
import { DeviceClient, type Socket } from "./client.ts";
import { pinStore } from "./secure.ts";
import { RowTouch } from "../sim/rows.ts";
import { Recogniser } from "../sim/touch.ts";

const { intro, welcome, define, scene, patch, ack } = recording;
const fresh = { ...scene, rowOffer: { drawing: patch.rowDrawing, offer: "e".repeat(32) } };
const noOffer = { t: "scene", scene: scene.scene };
const tap = { kind: "tap" as const, x: 90, y: 70 };
const down = { ...tap, kind: "down" as const };

// Real NK handshake, in-memory transport. Control the order of every frame and timer.
async function device(paired = true, protocol = 3) {
  const url = "ws://hub.test/device";
  const mod = linkSync();
  const key = mod.generateHubKey();
  const pub = key.slice(32);
  const pins = pinStore(null);
  if (paired)
    pins.set(url, { hubId: intro.hubId, key: toBase64url(pub), hub: "Hub", name: "test" });
  const timers = new Set<() => void>();
  let socket: Socket;
  const sent: Uint8Array[] = [];
  const client = new DeviceClient({
    url,
    protocol,
    secure: { pins, seed: new Uint8Array(32), link: linkSync, devKey: async () => pub },
    open: () =>
      (socket = {
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: (data) => sent.push(data as Uint8Array),
        close: () => socket.onclose?.(),
      }),
    setTimer: (f) => {
      timers.add(f);
      return f;
    },
    clearTimer: (id) => timers.delete(id as () => void),
  });
  const fire = () => {
    const [f] = timers;
    timers.delete(f!);
    f!();
  };
  const connect = async (advertised = true) => {
    await Bun.sleep(0);
    const s = socket;
    s.onopen!();
    const hs = mod.HubHandshake.accept(key.slice(0, 32), sent.shift()!);
    const established = hs.respond(
      new TextEncoder().encode(JSON.stringify({ ...intro, rowEdits: advertised || undefined })),
    );
    const link = new SecureLink(established.takeLink());
    const deliver = (bytes: Uint8Array) => s.onmessage!({ data: bytes.slice().buffer });
    deliver(established.frame);
    established.free();
    const read = () => {
      const m = link.open(sent.shift()!);
      if (m.kind !== "text") throw Error("expected text");
      return JSON.parse(m.text);
    };
    const hello = read();
    const send = (...frames: unknown[]) => {
      for (const f of frames) deliver(link.sealText(JSON.stringify(f)));
    };
    send({ ...welcome, v: protocol });
    const miss = () => {
      link.sealText(JSON.stringify(noOffer));
    };
    return { hello, send, read, miss, drop: () => s.onclose!() };
  };
  client.start();
  const current = () => client.getState().rows;
  const press = () => client.sendRow({ page: current()!.page!, row: 4, done: true });
  return { client, connect, sent, fire, current, press };
}

test("only the pinned advertised v3 connection echoes, including on reconnect", async () => {
  for (const [paired, protocol, advertised] of [
    [true, 3, false],
    [false, 3, true],
    [true, 2, true],
  ] as const) {
    const d = await device(paired, protocol);
    const c = await d.connect(advertised);
    expect(c.hello).not.toHaveProperty("rowEdits");
    c.send(define, scene);
    expect(d.current()).toBeNull();
    d.client.stop();
  }
  const d = await device();
  const c = await d.connect();
  expect(c.hello.rowEdits).toBe(true);
  c.send(define, scene);
  const old = d.current()!.page!;
  d.press();
  expect(c.read()).toEqual({ ...recording.press, n: d.current()!.pending!.n });
  expect(d.client.getState().pending).toEqual([]);
  c.drop();
  expect(d.current()?.feedback?.stale).toBe(false);
  d.fire();
  const next = await d.connect(false);
  expect(next.hello).not.toHaveProperty("rowEdits");
  c.send(scene);
  d.client.sendRow({ page: old, row: 4, done: true });
  expect(d.sent).toEqual([]);
});

test("acknowledgements never draw, pending and spent offers never send twice", async () => {
  const d = await device();
  const c = await d.connect();
  c.send(define, scene);
  const page = d.current()!.page!;
  c.send(define, scene);
  expect(d.current()?.page).toBe(page);
  d.press();
  const { n } = c.read();
  c.send(scene, { ...ack, n: n ^ 1 });
  expect(d.current()?.pending?.n).toBe(n);
  c.send({ ...ack, n });
  expect(d.current()?.page?.rows[4]?.state).toBe("current");
  expect(d.current()?.page?.offer).toBeUndefined();
  d.press();
  expect(d.sent).toEqual([]);
  c.send(patch, fresh);
  expect(d.current()?.page?.rows[4]?.state).toBe("done");
  d.client.sendRow({ page: d.current()!.page!, row: 4, done: false });
  expect(c.read()).toMatchObject({ kind: "set-row", row: 4, done: false });
  const pending = d.current()!.pending!;
  c.send({ ...scene, rowOffer: { drawing: patch.rowDrawing, offer: "f".repeat(32) } });
  d.client.sendRow({ page: d.current()!.page!, row: 4, done: false });
  expect(d.sent).toEqual([]);
  c.send({ t: "ack", n: pending.n });
  expect(d.current()?.feedback?.stale).toBe(false);
  expect(d.current()?.page?.rows[4]?.state).toBe("done");
});

test("resync on malformed or missing drawings and mismatched frames, without partial application", async () => {
  for (const bad of [
    { ...patch, rev: 2 },
    { ...patch, id: "missing" },
    { ...patch, rowDrawing: undefined },
    { ...patch, set: { list: { rows: [] } } },
    { ...patch, set: { list: {} } },
    { ...patch, rowDrawing: define.rowDrawing },
    { ...define, rowDrawing: patch.rowDrawing },
    { ...define, rev: 2, elements: [] },
    { ...scene, rowOffer: { ...scene.rowOffer, drawing: "bad" } },
    fresh,
    {
      ...patch,
      set: {
        list: {
          rows: [
            { text: "A", state: "current" },
            { text: "B", state: "current" },
          ],
        },
      },
    },
    { ...scene, scene: { ...scene.scene, panes: [{ ...scene.scene.panes[0], length: 100 }] } },
    { ...scene, scene: { ...scene.scene, layout: "stack" } },
  ]) {
    const d = await device();
    const c = await d.connect();
    c.send(define, scene, bad);
    expect(d.client.getState().link).toBe("reconnecting");
    expect(d.current()?.page?.offer).toBeUndefined();
    expect(d.client.getState().widgets.w?.define).toMatchObject(define);
  }
});

test("timeout requires a full reconnect and never queues a retry", async () => {
  const d = await device();
  const c = await d.connect();
  c.send(define, scene);
  d.press();
  c.read();
  d.fire();
  expect(d.client.getState().link).toBe("reconnecting");
  expect(d.current()?.feedback?.stale).toBe(false);
  d.fire();
  const next = await d.connect();
  next.send(define, scene);
  expect(d.sent).toEqual([]);
});

test("first page follows checks until focus, then stays through redraws and losing focus", async () => {
  const d = await device();
  const c = await d.connect();
  const rows = patch.set.list.rows.map((r) => ({ ...r, state: "todo" }));
  c.send(define, { ...patch, set: { list: { rows } } }, fresh);
  expect(d.current()?.page?.first).toBe(0);
  c.send(noOffer, { ...patch, rowDrawing: "b".repeat(32) });
  expect(d.current()?.page?.first).toBe(0);
  expect(d.client.stepRows(true)).toBe(true);
  expect(d.client.stepRows(true)).toBe(false);
  expect(d.current()?.page?.first).toBe(4);
  c.send({ t: "scene", scene: { ...scene.scene, panes: [] } }, noOffer);
  expect(d.current()?.page?.first).toBe(4);
  c.send({ t: "forget", id: "w" });
  expect(d.current()?.page).toBeNull();
});

test("a fresh down needs the presented view for 400 ms even across covers and identical pixels", async () => {
  const d = await device();
  const c = await d.connect();
  c.send(define, scene);
  const rows = new RowTouch();
  const page = d.current()!.page!;
  rows.feed(down, d.current(), 0);
  rows.present(page, 1);
  expect(rows.feed(tap, d.current(), 10)).toBe(true);
  rows.feed(down, d.current(), 400);
  expect(rows.feed(tap, d.current(), 410)).toBe(true);
  rows.present(page, 411);
  rows.feed(down, d.current(), 412);
  expect(rows.feed(tap, d.current(), 420)).toMatchObject({ row: 4, done: true });
  rows.feed(down, d.current(), 421);
  rows.present(null, 425);
  rows.present(page, 430);
  expect(rows.feed(tap, d.current(), 445)).toBe(true);
  rows.feed(down, d.current(), 829);
  expect(rows.feed(tap, d.current(), 830)).toBe(true);
  rows.feed(down, d.current(), 831);
  d.client.stepRows(false);
  d.client.stepRows(true);
  expect(rows.feed(tap, d.current(), 845)).toBe(true);
  const before = d.current()!.page!;
  c.send({ ...patch, set: { list: define.elements[0]!.props } }, fresh);
  rows.present(before, 900);
  rows.feed(down, d.current(), 1400);
  expect(rows.feed(tap, d.current(), 1401)).toBe(true);
  rows.present(d.current()!.page!, 1402);
  rows.feed(down, d.current(), 1802);
  c.send(noOffer, fresh);
  expect(rows.feed(tap, d.current(), 1810)).toBe(true);
});

test("cancel, leaving and returning, flicks, byline, and a pending tap across replacement", async () => {
  const d = await device();
  const c = await d.connect();
  c.send(define, scene);
  const rows = new RowTouch();
  rows.present(d.current()!.page!, 0);
  const rec = new Recogniser();
  rec.feed({ ...tap, contacts: 1 }, 0);
  expect(rec.cancel()).toEqual({ kind: "cancel" });
  expect(rec.feed({ ...tap, contacts: 0 }, 20)).toBeNull();
  rows.feed({ ...down, y: 91 }, d.current(), 420);
  rows.move(90, 92);
  rows.move(90, 91);
  expect(rows.feed({ ...tap, y: 91 }, d.current(), 430)).toBe(true);
  rows.feed(down, d.current(), 450);
  expect(rows.feed({ ...tap, kind: "flick", dir: "up", edge: false }, d.current(), 460)).toBe(
    false,
  );
  d.press();
  expect(rows.feed({ ...down, y: 23 }, d.current(), 500)).toBe(false);
  expect(rows.feed({ ...tap, y: 23 }, d.current(), 510)).toBe(false);
  rows.feed(down, d.current(), 520);
  c.send({ t: "forget", id: "w" });
  expect(rows.feed(tap, d.current(), 550)).toBe(true);
});

test("a missing frame, a bare ack without an offer and a second welcome need full definitions", async () => {
  for (const reason of ["loss", "bare", "welcome"]) {
    const d = await device();
    const c = await d.connect();
    c.send(define, scene);
    d.press();
    const { n } = c.read();
    if (reason === "loss") {
      c.miss();
      c.send(patch);
    } else c.send(reason === "bare" ? { t: "ack", n } : welcome);
    expect(d.client.getState().link).toBe("reconnecting");
    expect(d.current()?.feedback?.stale).toBe(false);
    expect(d.current()?.page?.offer).toBeUndefined();
  }
});

test("talk revokes the offer, peeks and unmarked Lists stay read-only", async () => {
  const d = await device();
  const c = await d.connect();
  c.send(define, scene, { t: "talk", state: "thinking" }, { t: "talk", state: "idle" }, scene);
  expect(d.current()?.page?.offer).toBeUndefined();
  c.send({ ...scene, rowOffer: { ...scene.rowOffer, offer: "f".repeat(32) } });
  expect(d.current()?.page?.offer).toBe("f".repeat(32));
  const peek = { widget: "other", edge: "bottom", size: "strip", surface: "white", length: 30 };
  c.send({ ...noOffer, scene: { ...scene.scene, peek } });
  expect(d.current()?.page).toBeNull();
  c.send({ ...define, rev: 2, rowDrawing: undefined }, noOffer);
  expect(d.current()?.page).toBeNull();
  expect(d.client.getState().link).toBe("connected");
});
