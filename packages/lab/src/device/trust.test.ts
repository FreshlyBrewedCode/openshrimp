import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DeviceStore,
  firmwareKey,
  keyFingerprint as hubKeyFingerprint,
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
import {
  accepts,
  answerKey,
  keyFingerprint,
  offerKey,
  plainHub,
  QUESTION_GUARD_MS,
  TRUST_ID,
  TRUST_NAME_REFUSED,
  QUESTION_YES_BY_TAP,
  trustDefine,
  trustHubName,
  type TrustBound,
  type TrustState,
  type TrustVia,
} from "./trust.ts";

// "Trust firmware from <hub>?" in the simulator (ADR 0015; epic #174's task 4): the rules are
// the core's (crates/shrimp-core/src/update/trust.rs), the question is the core's widget, and
// the whole flow runs against a real hub over real sockets: pairing carries the key, the
// simulator asks, a press answers, and `device trust-firmware` asks a paired simulator again.

const K1 = toBase64url(new Uint8Array(32).fill(1));

describe("the rules (the core's)", () => {
  // The core's recorded trust exchange (crates/shrimp-core/src/update/trust-exchange.json),
  // played through the simulator's functions with the binding as the simulator keeps it (the pin
  // with its `fwkey`): every step must end as the core's did.
  test("end every step of the core's recorded trust exchange as the core did", () => {
    const script = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../../crates/shrimp-core/src/update/trust-exchange.json"),
        "utf8",
      ),
    ) as {
      steps: {
        do: string;
        via?: TrustVia;
        key?: string;
        yes?: boolean;
        says: unknown[];
        question: { key: string; changed: boolean } | null;
        kept: string | null;
      }[];
    };
    let t: TrustState = { question: null, declined: null };
    let pinned = true;
    let kept: string | null = null;
    const bound = (): TrustBound | null => (pinned ? { hubId: "hub", hub: "Den", kept } : null);
    for (const step of script.steps) {
      const says: unknown[] = [];
      switch (step.do) {
        case "offer": {
          if (step.via === "pairing") {
            // A pairing writes the pin again: a key kept before goes.
            pinned = true;
            kept = null;
          }
          const r = offerKey(t, step.via!, bound(), step.key!, 0);
          t = { question: r.question, declined: r.declined };
          if (r.reply) says.push(r.reply);
          break;
        }
        case "press": {
          const r = answerKey(t, step.yes!, bound());
          t = { question: r.question, declined: r.declined };
          if (r.keep) kept = r.keep;
          if (r.reply) says.push(r.reply);
          break;
        }
        case "forget":
          t = { question: null, declined: null };
          pinned = false;
          kept = null;
          break;
        case "restart":
          t = { question: null, declined: null };
          break;
        default:
          throw new Error(step.do);
      }
      const question = t.question ? { key: t.question.key, changed: t.question.changed } : null;
      expect({ step: step.do, says, question, kept }).toEqual({
        step: step.do,
        says: step.says,
        question: step.question,
        kept: step.kept,
      });
    }
  });

  test("a press or a touch that began before the question (and its guard) does nothing", () => {
    const den: TrustBound = { hubId: "hub-den", hub: "Den", kept: null };
    const q = offerKey({ question: null, declined: null }, "pinned", den, K1, 1000).question!;
    expect(q.shown).toBe(1000);
    expect(accepts(q, 900)).toBe(false);
    expect(accepts(q, 1000 + QUESTION_GUARD_MS - 1)).toBe(false);
    expect(accepts(q, 1000 + QUESTION_GUARD_MS)).toBe(true);
    const core = readFileSync(
      join(import.meta.dir, "../../../../crates/shrimp-core/src/control.rs"),
      "utf8",
    );
    expect(core).toContain(`pub const QUESTION_GUARD_MS: Ms = ${QUESTION_GUARD_MS};`);
  });

  test("the question is the core's widget, with the key's fingerprint and a plain name", async () => {
    const core = readFileSync(
      join(import.meta.dir, "../../../../crates/shrimp-core/src/control.rs"),
      "utf8",
    );
    expect(core).toContain('pub const TRUST: &str = "~trust-firmware";');
    expect(core).toContain('format!("Trust the new firmware key {fp} from {hub}?")');
    expect(core).toContain('format!("Trust firmware key {fp} from {hub}?")');
    expect(core).toContain('{{"label":"No","value":"no"}},{{"label":"Yes","value":"yes"}}');
    for (const w of TRUST_NAME_REFUSED) expect(core).toContain(`"${w}",`);
    expect(core).toContain("plain_name(hub, 12)");
    const d = trustDefine("Den", false, "5bb8 534e");
    expect(d.id).toBe(TRUST_ID);
    expect(d.elements.map((e) => e.type)).toEqual(["Label", "Headline", "Choice"]);
    expect(JSON.stringify(trustDefine("Den", true, "5bb8 534e"))).toContain(
      "Trust the new firmware key 5bb8 534e from Den?",
    );
    expect(trustHubName("OpenShrimp hub")).toBe("your hub");
    expect(trustHubName("Open-Shrimp Releases")).toBe("your hub");
    expect(trustHubName("Den hub on the desk by the window")).toBe("Den hub on…");
    expect(plainHub('{"x"}')).toBe("x");
    expect(plainHub("")).toBe("your hub");
    expect(plainHub("OpenShrimp hub on the desk")).toBe("OpenShrimp hub on the…");
    // The fingerprint is the hub's (the CLI prints the same).
    const key = new Uint8Array(32).fill(7);
    expect(await keyFingerprint(toBase64url(key))).toBe(hubKeyFingerprint(key));
  });

  // Review 2 of #194, findings 6 and 10: the names and the fingerprints the core checks too.
  test("a hub's name and a key's fingerprint: the core's vectors (trust-vectors.json)", async () => {
    const v = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../../crates/shrimp-core/src/update/trust-vectors.json"),
        "utf8",
      ),
    ) as { names: [string, string][]; fingerprints: { key: string; fingerprint: string }[] };
    for (const [name, shown] of v.names) expect([name, trustHubName(name)]).toEqual([name, shown]);
    for (const f of v.fingerprints) {
      const key = toBase64url(new Uint8Array(Buffer.from(f.key, "hex")));
      expect(await keyFingerprint(key)).toBe(f.fingerprint);
    }
    // The tap rule is the core's.
    const core = readFileSync(
      join(import.meta.dir, "../../../../crates/shrimp-core/src/control.rs"),
      "utf8",
    );
    expect(core).toContain(`pub const QUESTION_YES_BY_TAP: bool = ${QUESTION_YES_BY_TAP};`);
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
  const boot = () => {
    const c = new DeviceClient({
      url,
      backoff: [30],
      secure: { link: linkSync, seed: simulatorSeed(storage), pins, lookingMs: 30, pairedMs: 20 },
    });
    c.start();
    cleanups.push(() => c.stop());
    return c;
  };
  let client = boot();
  /** A reload of the simulator's page: its restart (the same storage, a new client). */
  const reload = () => {
    client.stop();
    client = boot();
    return client;
  };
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
  return {
    serving,
    lines,
    get client() {
      return client;
    },
    reload,
    pins,
    url,
    until,
    hubKey,
    trust,
    secrets,
    store,
    dirs,
  };
}

/** A hold or a tap begun on the question, after its guard. */
const onIt = (s: DeviceState) => s.trust!.shown + QUESTION_GUARD_MS;

describe("the simulator against a real hub", () => {
  test("pairing brings the key; Yes on the simulator keeps it with the pin; the hub hears it", async () => {
    const r = await rig();
    const s = await r.until("the question", (x) => x.trust !== null && x.link === "connected");
    expect(s.trust).toMatchObject({ hub: "OpenShrimp hub", changed: false });
    expect(s.trust!.key).toBe(toBase64url(r.hubKey.public));
    // The question shows the fingerprint the CLI prints.
    const fp = await r.until("the fingerprint", (x) => x.trust?.fingerprint !== undefined);
    expect(fp.trust!.fingerprint).toBe(hubKeyFingerprint(r.hubKey.public));
    // Nothing is kept before the press; a press that began before the question does nothing.
    expect(r.pins.get(r.url)?.fwkey).toBeUndefined();
    expect(r.client.answerTrust(true, s.trust!.shown - 1, "hold")).toBe(false);
    expect(r.client.getState().trust).not.toBeNull();
    // A tap never says Yes (QUESTION_YES_BY_TAP): the right button's whole hold does.
    expect(r.client.answerTrust(true, onIt(s), "tap")).toBe(false);
    expect(r.client.getState().trust).not.toBeNull();
    expect(r.client.answerTrust(true, onIt(s), "hold")).toBe(true);
    expect(r.client.getState().trust).toBeNull();
    expect(r.pins.get(r.url)?.fwkey).toBe(toBase64url(r.hubKey.public));
    await Bun.sleep(100);
    expect(r.lines.some((l) => l.includes(`desk-sim trusts key id ${r.hubKey.id}`))).toBe(true);
    // Asked again by the owner: it keeps the key already, answers at once, asks nothing.
    const out: string[] = [];
    expect(await r.trust(out)).toBe(0);
    expect(r.client.getState().trust).toBeNull();
    // `device remove` on the hub: what desk-sim said goes with it (firmware-trust.json).
    const records = join(r.dirs.data, "firmware-trust.json");
    const said = () => Object.keys(JSON.parse(readFileSync(records, "utf8")) as object);
    expect(said()).toHaveLength(1);
    r.store.remove("desk-sim");
    for (let i = 0; i < 100 && said().length > 0; i++) await Bun.sleep(20);
    expect(said()).toEqual([]);
    // Forget hub: the key goes with the pin.
    r.client.forgetHub();
    expect(r.pins.get(r.url)).toBeNull();
  });

  test("No at pairing holds until a restart; then the owner asks again and Yes works", async () => {
    const r = await rig();
    const s = await r.until("the question", (x) => x.trust !== null && x.link === "connected");
    r.client.answerTrust(false, onIt(s), "hold");
    expect(r.pins.get(r.url)?.fwkey).toBeUndefined();
    await Bun.sleep(100);
    expect(r.lines.some((l) => l.includes("desk-sim said No"))).toBe(true);
    // `device trust-firmware desk-sim` at once: not asked again, and the owner hears why.
    const early: string[] = [];
    expect(await r.trust(early)).toBe(1);
    expect(r.client.getState().trust).toBeNull();
    expect(early.at(-1)).toContain("desk-sim did not ask: it was told No earlier");
    // The simulator restarts (a reload); the owner asks again; Yes on the simulator.
    const c = r.reload();
    await r.until("connected again", (x) => x.link === "connected" && x.encrypted === true);
    const out: string[] = [];
    const asking = r.trust(out);
    const again = await r.until("asked again", (x) => x.trust !== null);
    expect(c.answerTrust(true, onIt(again), "hold")).toBe(true);
    expect(await asking).toBe(0);
    expect(out.at(-1)).toContain("desk-sim trusts this hub's firmware key");
    expect(r.pins.get(r.url)?.fwkey).toBe(toBase64url(r.hubKey.public));
  });
});
