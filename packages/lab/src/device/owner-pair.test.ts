import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DeviceStore,
  loadLinkKey,
  phoneCommand,
  serve,
  TokenStore,
  type Serving,
} from "@openshrimp/hub";
import { linkSync } from "@openshrimp/link/bun";
import { enrol, identityOf, newPhoneKey, OwnerLink } from "@openshrimp/owner-client";
import {
  enrolUrl,
  linkUrl,
  parseJoin,
  type OwnerEvent,
  type ShrimpItem,
} from "@openshrimp/protocol";
import { DeviceClient } from "./client.ts";
import { pinStore, simulatorSeed, type SeedStorage } from "./secure.ts";

/**
 * Pairing a shrimp from the phone (ADR 0010's PWA flows, ADR 0014; #156): the simulator's own
 * client (what the page runs) is the shrimp; the phone is the owner client over the real link,
 * enrolled by `openshrimp device invite`'s own code. The phone opens the window and relays what the
 * person scanned (the pairing address of the QR code) or typed (the six digits); the hub stores
 * the shrimp in `devices.json` itself. Real sockets on 127.0.0.1, port 0, temp dirs, no --dev.
 */

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function temp(what: string) {
  const dir = mkdtempSync(join(tmpdir(), `osh-owner-pair-${what}-`));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function memoryStorage(): SeedStorage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

async function until(what: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

async function setup() {
  const config = temp("config");
  const data = temp("data");
  const store = new DeviceStore(config);
  const serving: Serving = serve({
    port: 0,
    tokens: new TokenStore(config),
    devices: store,
    linkKey: loadLinkKey(config),
    dataDir: data,
    builtins: false,
    log: () => {},
    version: "test",
    signInFailDelayMs: 10,
  });
  cleanups.push(() => serving.stop());
  const origin = `http://127.0.0.1:${serving.port}`;
  // The phone: `openshrimp device invite`, then the app's enrolment with a WebCrypto key.
  const out: string[] = [];
  const done = phoneCommand({
    port: serving.port,
    dataDir: data,
    store,
    name: "pixel",
    qr: false,
    pollMs: 200,
    ask: async () => "pixel",
    out: (l) => out.push(l),
    err: () => {},
  });
  await until(() => out.some((l) => l.includes("#join=")));
  const join_ = parseJoin(out.find((l) => l.includes("#join="))!.trim())!;
  const identity = await identityOf(await newPhoneKey());
  const { pin } = await enrol({
    url: enrolUrl(origin),
    link: linkSync,
    identity,
    secret: join_.secret,
    app: "openshrimp-app/test",
  });
  expect(await done).toBe(0);
  const phone = new OwnerLink({
    url: linkUrl(origin),
    link: linkSync,
    identity,
    pin,
    app: "test",
    backoff: [50],
  });
  phone.start();
  cleanups.push(() => phone.stop());
  await until(() => phone.state.get().kind === "connected");
  const events: OwnerEvent[] = [];
  phone.on((e) => events.push(e));
  return { serving, store, origin, phone, events };
}

function simulator(url: string) {
  const storage = memoryStorage();
  const client = new DeviceClient({
    url,
    backoff: [30],
    secure: {
      link: linkSync,
      seed: simulatorSeed(storage),
      pins: pinStore(storage),
      lookingMs: 30,
      failurePauseMs: 60,
      pairedMs: 20,
    },
  });
  client.start();
  cleanups.push(() => client.stop());
  return client;
}

describe("pairing a shrimp from the phone", () => {
  test("the scanned QR code: the phone relays the pairing address, the hub stores the shrimp", async () => {
    const s = await setup();
    const shrimps = s.phone.topic<ShrimpItem[]>("shrimps");
    cleanups.push(shrimps.subscribe(() => {}));
    const opened = await s.phone.request("pair-open", {});
    const sim = simulator(`ws://127.0.0.1:${s.serving.port}/device`);
    await until(() => sim.getState().pairing?.step === "code");
    const shown = sim.getState().pairing;
    if (shown?.step !== "code") throw new Error("no code");
    // What the phone's camera reads off the shrimp's screen.
    const r = await s.phone.request("pair-submit", {
      session: opened.session,
      proof: { kind: "qr", address: shown.address },
    });
    expect(r).toEqual({ ok: true, shrimp: "simulator" });
    // The simulator pinned the hub and signs in over the encrypted link.
    await until(() => sim.getState().link === "connected");
    const stored = JSON.parse(readFileSync(s.store.file, "utf8")).devices;
    expect(stored.find((d: { name: string }) => d.name === "simulator")).toMatchObject({
      via: "qr",
    });
    expect(s.serving.pairing.isOpen).toBe(false);
    await until(() => shrimps.get()?.some((x) => x.name === "simulator" && x.online) === true);
    expect(s.events.map((e) => (e.kind === "pairing" ? e.step : e.kind))).toContain("paired");
    await s.phone.request("hand-over", { shrimp: "simulator" });
  });

  test("the typed code: a wrong one costs a try (the shrimp shows a new one), the right one pairs", async () => {
    const s = await setup();
    const opened = await s.phone.request("pair-open", {});
    const sim = simulator(`ws://127.0.0.1:${s.serving.port}/device`);
    await until(() => sim.getState().pairing?.step === "code");
    const first = sim.getState().pairing;
    if (first?.step !== "code") throw new Error("no code");
    const wrong = String((Number(first.code) + 1) % 1_000_000).padStart(6, "0");
    const r1 = await s.phone.request("pair-submit", {
      session: opened.session,
      proof: { kind: "code", code: wrong },
    });
    expect(r1).toEqual({ ok: false, reason: "wrong-code", triesLeft: 2 });
    // The shrimp asks again with a new code.
    await until(() => {
      const p = sim.getState().pairing;
      return p?.step === "code" && p.code !== first.code;
    });
    const second = sim.getState().pairing;
    if (second?.step !== "code") throw new Error("no code");
    const r2 = await s.phone.request("pair-submit", {
      session: opened.session,
      proof: { kind: "code", code: second.code },
    });
    expect(r2).toEqual({ ok: true, shrimp: "simulator" });
    await until(() => sim.getState().link === "connected");
  });

  test("a code with no shrimp asking finds none; a QR code of another shrimp does not pair this one", async () => {
    const s = await setup();
    const opened = await s.phone.request("pair-open", {});
    const sim = simulator(`ws://127.0.0.1:${s.serving.port}/device`);
    await until(() => sim.getState().pairing?.step === "code");
    const shown = sim.getState().pairing;
    if (shown?.step !== "code") throw new Error("no code");
    // Another shrimp's code: the right secret's shape, another key and secret.
    const other =
      "openshrimp:pair?v=1&k=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8&s=AAECAwQFBgcICQoLDA0ODw";
    const r = await s.phone.request("pair-submit", {
      session: opened.session,
      proof: { kind: "qr", address: other },
    });
    expect(r).toMatchObject({ ok: false });
    expect(s.store.list().map((d) => d.name)).toEqual(["pixel"]);
  });
});
