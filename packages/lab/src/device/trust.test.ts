import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DeviceStore,
  firmwareKey,
  loadLinkKey,
  loopbackCaller,
  MemorySecretStore,
  pairCommand,
  serve,
  TokenStore,
  trustFirmwareCommand,
} from "@openshrimp/hub";
import { linkSync } from "@openshrimp/link/bun";
import { toBase64url } from "@openshrimp/protocol";
import { DeviceClient } from "./client.ts";
import { pinStore, simulatorSeed, type SeedStorage } from "./secure.ts";
import type { DeviceState } from "./state.ts";
import { answerKey, offerKey, plainHub, TRUST_ID, trustDefine, type TrustBound } from "./trust.ts";

// "Trust firmware from <hub>?" in the simulator (ADR 0015; epic #174's task 4): the rules are
// the core's (crates/shrimp-core/src/update/trust.rs), the question is the core's widget, and
// the whole flow runs against a real hub over real sockets: pairing carries the key, the
// simulator asks, a press answers, and `device trust-firmware` asks a paired simulator again.

const K1 = toBase64url(new Uint8Array(32).fill(1));
const K2 = toBase64url(new Uint8Array(32).fill(2));
const den: TrustBound = { hubId: "hub-den", hub: "Den", kept: null };

describe("the rules (the core's)", () => {
  test("only the pinned hub is heard", () => {
    expect(offerKey(null, "other", den, K1)).toEqual({ question: null, reply: null });
    expect(offerKey(null, "pinned", null, K1)).toEqual({ question: null, reply: null });
    const r = offerKey(null, "pairing", den, K1);
    expect(r.question).toEqual({ hubId: "hub-den", hub: "Den", key: K1, changed: false });
    expect(r.reply).toEqual({ t: "firmware-trust", key: K1, state: "asking" });
  });

  test("Yes keeps the key for the hub that asked; No keeps nothing; a late Yes for another hub nothing", () => {
    const q = offerKey(null, "pinned", den, K1).question;
    expect(answerKey(q, true, den)).toEqual({
      keep: K1,
      reply: { t: "firmware-trust", key: K1, state: "trusted" },
    });
    expect(answerKey(q, false, den)).toEqual({
      keep: null,
      reply: { t: "firmware-trust", key: K1, state: "declined" },
    });
    expect(answerKey(q, true, { ...den, hubId: "another" })).toEqual({ keep: null, reply: null });
    expect(answerKey(null, true, den)).toEqual({ keep: null, reply: null });
  });

  test("a changed key asks again as new; a kept key is trusted at once; one question at a time", () => {
    const kept = { ...den, kept: K1 };
    expect(offerKey(null, "pinned", kept, K1)).toEqual({
      question: null,
      reply: { t: "firmware-trust", key: K1, state: "trusted" },
    });
    const q = offerKey(null, "pinned", kept, K2).question!;
    expect(q.changed).toBe(true);
    expect(offerKey(q, "pinned", kept, K2).reply?.state).toBe("asking");
    expect(offerKey(q, "pinned", den, K1).reply?.state).toBe("busy");
    expect(offerKey(q, "pinned", den, K1).question).toBe(q);
  });

  test("the question is the core's widget", () => {
    const core = readFileSync(
      join(import.meta.dir, "../../../../crates/shrimp-core/src/control.rs"),
      "utf8",
    );
    expect(core).toContain('pub const TRUST: &str = "~trust-firmware";');
    expect(core).toContain('format!("Trust the new firmware key from {hub}?")');
    expect(core).toContain('format!("Trust firmware from {hub}?")');
    expect(core).toContain('{{"label":"No","value":"no"}},{{"label":"Yes","value":"yes"}}');
    const d = trustDefine("Den", false);
    expect(d.id).toBe(TRUST_ID);
    expect(d.elements.map((e) => e.type)).toEqual(["Label", "Headline", "Choice"]);
    expect(JSON.stringify(trustDefine("Den", true))).toContain(
      "Trust the new firmware key from Den?",
    );
    expect(plainHub('{"x"}')).toBe("x");
    expect(plainHub("")).toBe("your hub");
    expect(plainHub("OpenShrimp hub on the desk")).toBe("OpenShrimp hub on the…");
  });
});

// ---------- against a real hub ----------

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function temp(what: string) {
  const dir = mkdtempSync(join(tmpdir(), `openshrimp-trust-${what}-`));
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

async function rig() {
  const dirs = { config: temp("config"), data: temp("data") };
  const lines: string[] = [];
  const secrets = new MemorySecretStore();
  const store = new DeviceStore(dirs.config);
  const serving = serve({
    port: 0,
    tokens: new TokenStore(dirs.config),
    devices: store,
    linkKey: loadLinkKey(dirs.config),
    dataDir: dirs.data,
    secrets,
    builtins: false,
    log: (l) => lines.push(l),
    version: "test",
    signInFailDelayMs: 10,
  });
  cleanups.push(() => serving.stop());
  const url = `ws://127.0.0.1:${serving.port}/device`;
  const storage = memoryStorage();
  const pins = pinStore(storage);
  const client = new DeviceClient({
    url,
    backoff: [30],
    secure: { link: linkSync, seed: simulatorSeed(storage), pins, lookingMs: 30, pairedMs: 20 },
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
        reject(new Error(`timed out waiting for ${what}`));
      }, ms);
      check();
    });
  // Pair it as a person does: the six digits off its screen.
  const paired = pairCommand({
    port: serving.port,
    dataDir: dirs.data,
    store,
    ask: async (q) => {
      if (q.startsWith("Name it")) return "desk-sim";
      const s = await until("a code", (x) => x.pairing?.step === "code");
      return s.pairing?.step === "code" ? s.pairing.code : null;
    },
    out: () => {},
    err: () => {},
    pollMs: 50,
  });
  expect(await paired).toBe(0);
  const hubKey = (await firmwareKey(secrets))!.key;
  const call = loopbackCaller(serving.port, dirs.data);
  if (typeof call === "string") throw new Error(call);
  const trust = (out: string[]) =>
    trustFirmwareCommand({
      name: "desk-sim",
      openStore: async () => secrets,
      call,
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
      pollMs: 50,
    });
  return { serving, lines, client, pins, url, until, hubKey, trust, secrets };
}

describe("the simulator against a real hub", () => {
  test("pairing brings the key; Yes on the simulator keeps it with the pin; the hub hears it", async () => {
    const r = await rig();
    const s = await r.until("the question", (x) => x.trust !== null && x.link === "connected");
    expect(s.trust).toMatchObject({ hub: "OpenShrimp hub", changed: false });
    expect(s.trust!.key).toBe(toBase64url(r.hubKey.public));
    // Nothing is kept before the press.
    expect(r.pins.get(r.url)?.fwkey).toBeUndefined();
    r.client.answerTrust(true);
    expect(r.client.getState().trust).toBeNull();
    expect(r.pins.get(r.url)?.fwkey).toBe(toBase64url(r.hubKey.public));
    await Bun.sleep(100);
    expect(r.lines.some((l) => l.includes(`desk-sim trusts key id ${r.hubKey.id}`))).toBe(true);
    // Asked again by the owner: it keeps the key already, answers at once, asks nothing.
    const out: string[] = [];
    expect(await r.trust(out)).toBe(0);
    expect(r.client.getState().trust).toBeNull();
    // Forget hub: the key goes with the pin.
    r.client.forgetHub();
    expect(r.pins.get(r.url)).toBeNull();
  });

  test("No at pairing: nothing kept; the owner asks again later and Yes works", async () => {
    const r = await rig();
    await r.until("the question", (x) => x.trust !== null && x.link === "connected");
    r.client.answerTrust(false);
    expect(r.pins.get(r.url)?.fwkey).toBeUndefined();
    await Bun.sleep(100);
    expect(r.lines.some((l) => l.includes("desk-sim said No"))).toBe(true);
    // `device trust-firmware desk-sim`: the question again; Yes on the simulator.
    const out: string[] = [];
    const asking = r.trust(out);
    await r.until("asked again", (x) => x.trust !== null);
    r.client.answerTrust(true);
    expect(await asking).toBe(0);
    expect(out.at(-1)).toContain("desk-sim trusts this hub's firmware key");
    expect(r.pins.get(r.url)?.fwkey).toBe(toBase64url(r.hubKey.public));
  });
});
