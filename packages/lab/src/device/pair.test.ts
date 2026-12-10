import { afterEach, describe, expect, test } from "bun:test";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DeviceStore,
  LINK_KEY_FILE,
  loadLinkKey,
  pairCommand,
  serve,
  TokenStore,
  type Serving,
} from "@openshrimp/hub";
import { linkSync } from "@openshrimp/link/bun";
import {
  fromBase64url,
  PLAIN_PROTOCOL_VERSION,
  signInPayload,
  toBase64url,
} from "@openshrimp/protocol";
import { SCHEMA_VERSION } from "@openshrimp/schema";
import { DeviceClient } from "./client.ts";
import { pinStore, simulatorSeed, type SeedStorage } from "./secure.ts";
import type { DeviceState } from "./state.ts";

/**
 * Pairing end to end (#125, ADR 0010 section 3): the simulator's own client (the code the page
 * runs) against a real hub **without** `--dev`, and `openshrimp device pair` (the CLI's code,
 * with the terminal replaced by a function that reads the code off the simulator's screen, as a
 * person would). Everything over real sockets on 127.0.0.1, port 0, temp dirs.
 */

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function temp(what: string) {
  const dir = mkdtempSync(join(tmpdir(), `openshrimp-pair-${what}-`));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A hub as `openshrimp serve` runs it (no --dev): config dir, data dir, the link key on disk. */
function hub(dirs = { config: temp("config"), data: temp("data") }, port = 0) {
  const lines: string[] = [];
  const store = new DeviceStore(dirs.config);
  const serving: Serving = serve({
    port,
    tokens: new TokenStore(dirs.config),
    devices: store,
    linkKey: loadLinkKey(dirs.config),
    dataDir: dirs.data,
    builtins: false,
    log: (l) => lines.push(l),
    version: "test",
    signInFailDelayMs: 10,
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await serving.stop();
  };
  cleanups.push(stop);
  return { serving, store, lines, dirs, stop, url: `ws://127.0.0.1:${serving.port}/device` };
}

function memoryStorage(): SeedStorage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

/** The simulator as the page runs it, with short waits (the board's pause is 10 s). */
function simulator(url: string, storage = memoryStorage()) {
  const pins = pinStore(storage);
  const codes: string[] = [];
  const client = new DeviceClient({
    url,
    backoff: [30],
    secure: {
      link: linkSync,
      seed: simulatorSeed(storage),
      pins,
      lookingMs: 30,
      failurePauseMs: 60,
      pairedMs: 20,
    },
  });
  client.subscribe(() => {
    const p = client.getState().pairing;
    if (p?.step === "code" && codes.at(-1) !== p.code) codes.push(p.code);
  });
  client.start();
  cleanups.push(() => client.stop());
  const until = (what: string, pred: (s: DeviceState) => boolean, ms = 5000) =>
    new Promise<DeviceState>((resolve, reject) => {
      const check = () => {
        if (!pred(client.getState())) return;
        clearTimeout(timer);
        off();
        resolve(client.getState());
      };
      const off = client.subscribe(check);
      const timer = setTimeout(() => {
        off();
        reject(
          new Error(
            `timed out waiting for ${what}: ${JSON.stringify(client.getState().pairing)} ${client.getState().link}`,
          ),
        );
      }, ms);
      check();
    });
  return { client, pins, codes, storage, until, url };
}

/** A signed version 2 sign-in with this seed's key (what an old firmware does); the hub's verdict. */
async function plainSignIn(url: string, seed: Uint8Array): Promise<Record<string, unknown>> {
  const priv = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });
  const key = new Uint8Array(
    createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12),
  );
  const ws = new WebSocket(url);
  cleanups.push(() => ws.close());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no verdict")), 3000);
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as Record<string, unknown>;
      if (m.t === "challenge") {
        const payload = signInPayload({
          v: PLAIN_PROTOCOL_VERSION,
          hubId: fromBase64url(m.hubId as string)!,
          nonce: fromBase64url(m.nonce as string)!,
          key,
        });
        const hello = {
          t: "hello",
          v: PLAIN_PROTOCOL_VERSION,
          device: "old-firmware",
          profile: "square-240",
          catalog: SCHEMA_VERSION,
          touch: false,
          audio: false,
          buttons: 3,
          firmware: "0.1.0",
          key: toBase64url(key),
          sig: toBase64url(new Uint8Array(sign(null, payload, priv))),
        };
        ws.send(JSON.stringify(hello));
        return;
      }
      clearTimeout(timer);
      resolve(m);
    };
  });
}

type Sim = ReturnType<typeof simulator>;

/** A wrong code: the shown one plus one. */
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

/**
 * The person at the terminal: reads the six digits off whichever simulator shows a code (with
 * a space, as it is shown), or types a wrong one when `answers` says so; names from `names`.
 */
function person(sims: Sim[], answers: ("right" | "wrong")[] = [], names: string[] = []) {
  const asked: string[] = [];
  const typed: string[] = [];
  const ask = async (q: string): Promise<string | null> => {
    asked.push(q);
    if (q.startsWith("Name it")) return names.shift() ?? "";
    const deadline = Date.now() + 5000;
    for (;;) {
      const shown = sims.map((s) => s.client.getState().pairing).find((p) => p?.step === "code");
      if (shown?.step === "code") {
        const code = (answers.shift() ?? "right") === "right" ? shown.code : wrong(shown.code);
        typed.push(code);
        return `${code.slice(0, 3)} ${code.slice(3)}`;
      }
      if (Date.now() > deadline) throw new Error("no simulator shows a code");
      await Bun.sleep(5);
    }
  };
  return { ask, asked, typed };
}

function cli(
  h: ReturnType<typeof hub>,
  p: ReturnType<typeof person>,
  extra: { keepOpen?: boolean; name?: string } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const done = pairCommand({
    port: h.serving.port,
    dataDir: h.dirs.data,
    store: h.store,
    ask: p.ask,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    pollMs: 200,
    ...extra,
  });
  return { done, out, err };
}

describe("pairing the simulator by the typed code (no --dev)", () => {
  test("the right code: paired, stored, the hub pinned, then connected with NK; nothing logs the code", async () => {
    const h = hub();
    const sim = simulator(h.url);
    // Before any window: it keeps looking, and the hub does not let it in.
    await sim.until("looking", (s) => s.pairing?.step === "looking");
    await Bun.sleep(100);
    expect(sim.client.getState().link).not.toBe("connected");

    const p = person([sim], ["right"], ["desk-sim"]);
    const run = cli(h, p);
    expect(await run.done).toBe(0);
    expect(run.out).toContain("Pairing is open for 5 minutes. Waiting for a shrimp to ask…");
    expect(
      run.out.some((l) => l.startsWith("A shrimp is asking to pair (loopback, from 127.0.0.1")),
    ).toBe(true);
    expect(p.asked).toEqual([
      "Type the six digits it shows (Ctrl-C if it shows none): ",
      "Name it [simulator]: ",
    ]);
    const [record] = h.store.list();
    expect(record).toMatchObject({ name: "desk-sim", via: "code", firmware: "lab-sim" });
    expect(run.out).toContain(`Paired: desk-sim (${record!.fingerprint})`);

    // The simulator pinned the hub's key and comes back over NK, as a paired device.
    const s = await sim.until("connected", (x) => x.link === "connected");
    expect(s).toMatchObject({ encrypted: true, pairing: null });
    expect(sim.pins.get(h.url)).toMatchObject({
      hub: "OpenShrimp hub",
      name: "desk-sim",
      key: Buffer.from(h.serving.linkKey.public).toString("base64url"),
    });
    expect(h.serving.hub.connectedDevices()).toMatchObject([{ name: "desk-sim", encrypted: true }]);
    expect(h.serving.pairing.isOpen).toBe(false);

    // The typed code is nowhere in the hub's log or the CLI's output.
    const code = p.typed[0]!;
    for (const l of [...h.lines, ...run.out, ...run.err]) {
      expect(l).not.toContain(code);
      expect(l).not.toContain(`${code.slice(0, 3)} ${code.slice(3)}`);
    }
    expect(h.lines.some((l) => l.startsWith("pairing: paired desk-sim"))).toBe(true);
  });

  test("a wrong code: the hub says so, the simulator shows a new code after its pause, the right one pairs", async () => {
    const h = hub();
    const sim = simulator(h.url);
    const p = person([sim], ["wrong", "right"], [""]);
    const run = cli(h, p);
    expect(await run.done).toBe(0);
    expect(run.out).toContain(
      "That code did not match. Type the new code your shrimp shows (2 tries left).",
    );
    // One attempt per code: two codes shown, the second new.
    expect(sim.codes.length).toBe(2);
    expect(sim.codes[1]).not.toBe(sim.codes[0]);
    expect(h.store.list()[0]).toMatchObject({ name: "simulator" });
    await sim.until("connected", (x) => x.link === "connected");
  });

  test("three wrong codes close the window; the simulator stops and a press tries again", async () => {
    const h = hub();
    const sim = simulator(h.url);
    const p = person([sim], ["wrong", "wrong", "wrong"]);
    const run = cli(h, p);
    expect(await run.done).toBe(1);
    expect(run.err).toContain(
      "Pairing closed: 3 codes did not match; something else may be answering.",
    );
    expect(new Set(sim.codes).size).toBe(3);
    await sim.until("stopped", (x) => x.pairing?.step === "stopped");
    expect(h.serving.pairing.isOpen).toBe(false);
    expect(h.store.list()).toEqual([]);
    expect(h.lines.filter((l) => l.startsWith("pairing: the code did not match"))).toHaveLength(3);
    // A press: it asks again (no window now, so it keeps looking).
    sim.client.press("middle", "short");
    await sim.until("looking again", (x) => x.pairing?.step === "looking");
  });

  test("a second device: one at a time in a kept-open window; both connected afterwards", async () => {
    const h = hub();
    const a = simulator(h.url);
    const b = simulator(h.url);
    const p = person([a, b], [], ["", ""]);
    const run = cli(h, p, { keepOpen: true });
    // Two pairings, then the person ends the command (Ctrl-C closes the window the same way).
    const deadline = Date.now() + 8000;
    while (run.out.filter((l) => l.startsWith("Paired:")).length < 2 && Date.now() < deadline)
      await Bun.sleep(20);
    h.serving.pairing.close("ended");
    expect(await run.done).toBe(0);
    expect(
      h.store
        .list()
        .map((d) => d.name)
        .sort(),
    ).toEqual(["simulator", "simulator-2"]);
    await a.until("a connected", (x) => x.link === "connected");
    await b.until("b connected", (x) => x.link === "connected");
    expect(
      h.serving.hub
        .connectedDevices()
        .map((d) => d.name)
        .sort(),
    ).toEqual(["simulator", "simulator-2"]);
  });

  test("a device removed: the hub closes it, it is not-paired, forgets the hub and looks again", async () => {
    const h = hub();
    const sim = simulator(h.url);
    expect(await cli(h, person([sim], [], ["gone"])).done).toBe(0);
    await sim.until("connected", (x) => x.link === "connected");
    h.store.remove("gone");
    await sim.until("looking", (x) => x.pairing?.step === "looking", 5000);
    expect(sim.pins.get(h.url)).toBeNull();
  });

  test("Forget on the shrimp: its key cannot come back in clear text; it pairs again by code, same name", async () => {
    const h = hub();
    const storage = memoryStorage();
    const sim = simulator(h.url, storage);
    expect(await cli(h, person([sim], [], ["desk-sim"])).done).toBe(0);
    await sim.until("connected", (x) => x.link === "connected" && x.encrypted === true);
    sim.client.forgetHub();
    await sim.until("looking", (x) => x.pairing?.step === "looking");
    expect(sim.pins.get(h.url)).toBeNull();
    // Something holding its key tries the old link (version 2, signed): refused as unknown.
    expect(await plainSignIn(h.url, simulatorSeed(storage))).toMatchObject({
      t: "error",
      code: "not-paired",
      fatal: true,
    });
    expect(
      h.lines.some((l) =>
        l.includes("desk-sim: paired for the encrypted link; the old link is refused"),
      ),
    ).toBe(true);
    // The person pairs it again: the hub knows the key and keeps its name.
    const again = cli(h, person([sim], [], ["ignored"]));
    expect(await again.done).toBe(0);
    expect(again.out).toContain('This shrimp was paired before as "desk-sim": paired again.');
    expect(h.store.list().map((d) => [d.name, d.via])).toEqual([["desk-sim", "code"]]);
    await sim.until("connected again", (x) => x.link === "connected" && x.encrypted === true);
    expect(h.serving.hub.connectedDevices()).toMatchObject([{ name: "desk-sim", encrypted: true }]);
  });

  test("a hub restart: the simulator comes back over NK without pairing", async () => {
    const h = hub();
    const sim = simulator(h.url);
    expect(await cli(h, person([sim], [], ["sim"])).done).toBe(0);
    await sim.until("connected", (x) => x.link === "connected");
    await h.stop();
    await sim.until("lost", (x) => x.link !== "connected");
    const again = hub(h.dirs, h.serving.port);
    await sim.until("connected again", (x) => x.link === "connected" && x.pairing === null);
    expect(again.serving.hub.connectedDevices()).toMatchObject([{ name: "sim", encrypted: true }]);
  });

  test('a hub whose key was replaced: "Can\'t verify the hub"; it never unpins by itself', async () => {
    const h = hub();
    const sim = simulator(h.url);
    expect(await cli(h, person([sim], [], ["sim"])).done).toBe(0);
    await sim.until("connected", (x) => x.link === "connected");
    await h.stop();
    rmSync(join(h.dirs.config, LINK_KEY_FILE));
    const other = hub(h.dirs, h.serving.port);
    expect(other.serving.linkKey.public).not.toEqual(h.serving.linkKey.public);
    const s = await sim.until("can't verify", (x) => x.pairing?.step === "cant-verify");
    expect(s.pairing).toEqual({ step: "cant-verify", hub: "OpenShrimp hub" });
    expect(sim.pins.get(h.url)).not.toBeNull();
    // Forget hub (the panel's button): it pairs again.
    sim.client.forgetHub();
    await sim.until("looking", (x) => x.pairing?.step === "looking");
  });

  test("no window open: refused silently; the CLI's code reaches nothing", async () => {
    const h = hub();
    const sim = simulator(h.url);
    await sim.until("looking", (x) => x.pairing?.step === "looking");
    await Bun.sleep(150);
    expect(sim.codes).toEqual([]);
    const key = readFileSync(join(h.dirs.data, "brain", "say.key"), "utf8").trim();
    const r = await fetch(`${h.serving.url}/api/pair/code`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: JSON.stringify({ code: "123456" }),
    });
    expect(r.status).toBe(409);
    expect(h.lines.some((l) => l.includes("pair mode: no pairing window is open"))).toBe(true);
  });
});
