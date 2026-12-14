import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildTestImage,
  checkImage,
  DeviceStore,
  firmwareKey,
  loadLinkKey,
  manifestFor,
  MemorySecretStore,
  pairCommand,
  serve,
  signManifest,
  TokenStore,
} from "@openshrimp/hub";
import { linkSync } from "@openshrimp/link/bun";
import {
  BOARD_C6,
  OLDEST_FULL_VERSION,
  PROTOCOL_VERSION,
  type Lifeline,
} from "@openshrimp/protocol";
import { DeviceClient } from "./client.ts";
import {
  answerOlder,
  GO_BACK_MS,
  goBackDefine,
  helloVersion,
  olderVersions,
  olderWord,
  lapseOlder,
  olderDetail,
  olderHeadline,
  olderOf,
  olderQuestion,
  outgoing,
  plainVersion,
  plainWords,
  refusedOlder,
  type OlderShown,
} from "./lifeline.ts";
import { firstLayer, LAYERS } from "../sim/screen.ts";
import { pinStore, simulatorSeed, type SeedStorage } from "./secure.ts";
import { QUESTION_GUARD_MS } from "./trust.ts";
import type { DeviceState } from "./state.ts";

// Versions and the lifeline in the simulator (ADR 0015, section 5; epic #174's task 5): the rules
// and the two screens are the core's (crates/shrimp-core/src/update/lifeline.rs and control.rs),
// and the whole flow runs against a real hub over real sockets: a simulator that speaks a newer
// protocol is kept on the lifeline, shows "Your hub is older …", and its Yes asks for the hub's
// firmware.

/** A file the core's tests write (crates/shrimp-core/src/update/). */
const core = (name: string) =>
  JSON.parse(
    readFileSync(join(import.meta.dir, "../../../../crates/shrimp-core/src/update", name), "utf8"),
  );

const image = (version: string, b: number) => ({
  board: BOARD_C6,
  version,
  order: 4,
  image: b.toString(16).padStart(2, "0").repeat(32),
});
const lifeline = (v: number, firmware = [image("0.2.0", 1)]): Lifeline => ({
  t: "lifeline",
  v,
  oldest: v - 1,
  hub: "0.2.0",
  firmware,
});

describe("the rules (the core's)", () => {
  test("hello says the hub's version when it is this shrimp's N−1, else its own", () => {
    expect(helloVersion(3, 3)).toBe(3);
    expect(helloVersion(2, 3)).toBe(2);
    expect(helloVersion(1, 3)).toBe(3);
    expect(helloVersion(9, 3)).toBe(3);
    expect(helloVersion(PROTOCOL_VERSION)).toBe(PROTOCOL_VERSION);
  });

  test("a hub older than the shrimp: the card stands, its pill asks, and only a whole hold says Yes", () => {
    const run = (release: string | null, image: string | null = null) => ({
      board: BOARD_C6,
      image,
      release,
      floor: 0,
    });
    const o = olderOf(lifeline(3), 5, run("0.3.0"));
    expect(olderHeadline(o)).toBe("Your hub is older (0.2.0) than this shrimp (0.3.0)");
    expect([olderWord(o), olderDetail(o), olderVersions(o)]).toEqual([
      "Older hub",
      "Update your hub",
      "hub 0.2.0 · shrimp 0.3.0",
    ]);
    const shown = { view: o, page: "older" as const, shown: 0, since: 0 };
    // The card stands: the left, the middle, a tap off the pill, leaving: nothing.
    for (const input of [
      { by: "hold" as const, yes: false, began: 1 },
      { by: "press" as const, yes: false, began: 1 },
      { by: "tap" as const, yes: false, began: 1 },
      { by: "leave" as const, yes: false, began: 1 },
    ])
      expect(answerOlder(shown, input, 2).took).toBe(false);
    // The pill (a tap on it, or a short right) at 10 000: the question, its guard from there.
    const d = answerOlder(shown, { by: "tap", yes: true, began: 10_000 }, 10_000);
    expect(d).toEqual({
      next: { view: o, page: "go-back", shown: 10_000, since: 10_000 },
      request: null,
      took: true,
    });
    const asked = d.next!;
    // The second tap of a double tap, a hold begun before it appeared, a short right: nothing.
    for (const input of [
      { by: "tap" as const, yes: true, began: 10_050 },
      { by: "hold" as const, yes: true, began: 9_000 },
      { by: "hold" as const, yes: true, began: 10_499 },
      { by: "press" as const, yes: true, began: 11_000 },
    ])
      expect(answerOlder(asked, input, 12_000).took).toBe(false);
    // A tap never says Yes; a tap on Cancel, the left hold, a short middle or leaving: the card.
    expect(answerOlder(asked, { by: "tap", yes: true, began: 11_000 }, 11_100).took).toBe(false);
    for (const input of [
      { by: "tap" as const, yes: false, began: 11_000 },
      { by: "hold" as const, yes: false, began: 11_000 },
      { by: "press" as const, yes: false, began: 11_000 },
      { by: "leave" as const, yes: true, began: 11_000 },
    ])
      expect(answerOlder(asked, input, 12_000)).toEqual({
        next: { view: o, page: "older", shown: 12_000, since: 12_000 },
        request: null,
        took: true,
      });
    // 20 s without a press: the card again.
    expect(lapseOlder(asked, 29_999)).toBeNull();
    expect(lapseOlder(asked, 30_000)?.page).toBe("older");
    // A press that does nothing starts the 20 s again (`Control::press`): counted from it.
    const pressed = answerOlder(asked, { by: "press", yes: true, began: 25_000 }, 25_000);
    expect([pressed.took, pressed.next?.page, pressed.next?.since]).toEqual([
      false,
      "go-back",
      25_000,
    ]);
    expect(lapseOlder(pressed.next, 30_000)).toBeNull();
    expect(lapseOlder(pressed.next, 45_000)?.page).toBe("older");
    // Yes: the right button's whole hold, begun a guard after the question appeared.
    expect(answerOlder(asked, { by: "hold", yes: true, began: 10_500 }, 11_300)).toEqual({
      next: null,
      request: { t: "update-request", image: "01".repeat(32) },
      took: true,
    });
    // No way back: the card has no pill, and nothing opens a question.
    const none = {
      view: olderOf(lifeline(3, []), 5, run(null)),
      page: "older" as const,
      shown: 0,
      since: 0,
    };
    expect(olderHeadline(none.view)).toBe("Your hub is older (0.2.0) than this shrimp");
    expect(olderVersions(none.view)).toBe("hub 0.2.0");
    expect(answerOlder(none, { by: "tap", yes: true, began: 1 }, 1).took).toBe(false);
    // Below the floor: "no way back to 0.2.0".
    expect(olderVersions(olderOf(lifeline(3), 5, { ...run("0.3.0"), floor: 5 }))).toBe(
      "no way back to 0.2.0",
    );
    expect(goBackDefine(none.view)).toBeNull();
    // Only an image for this board, at or above the floor, not the one running.
    const other = { ...image("0.2.0", 1), board: "s3-other" };
    expect(olderOf(lifeline(3, [other]), 5, run("0.3.0")).back).toBeNull();
    expect(olderOf(lifeline(3), 5, { ...run("0.3.0"), floor: 5 }).back).toBeNull();
    expect(olderOf(lifeline(3), 5, run("0.3.0", "01".repeat(32))).back).toBeNull();
    expect(olderOf(lifeline(3, [other, image("0.2.1", 2)]), 5, run("0.3.0")).back?.version).toBe(
      "0.2.1",
    );
    // A shrimp older than its hub: its hub updates it, nothing to go back to.
    const behind = olderOf(lifeline(9), 3, run("0.1.0"));
    expect(olderHeadline(behind)).toBe("This shrimp (0.1.0) is older than your hub (0.2.0)");
    expect(behind.back).toBeNull();
    expect(plainVersion("0.3.0-rc.1+build.77")).toBe("0.3.0-rc.1");
    expect(plainVersion('<b>"x"</b>')).toBe("bxb");
  });

  // The core's vectors (crates/shrimp-core/src/update/lifeline-vectors.json): the version said
  // in hello, versions and the hub's words for the screen, the order of the full screens, and
  // the screen for each lifeline. Written by the core's test; the lab's mirror must agree.
  test("the rules are the core's (lifeline-vectors.json)", () => {
    const v = core("lifeline-vectors.json");
    expect(v.messagesVersion).toBe(PROTOCOL_VERSION);
    for (const [hub, said] of v.helloVersion) expect([hub, helloVersion(hub)]).toEqual([hub, said]);
    for (const [x, y] of v.plainVersion) expect([x, plainVersion(x)]).toEqual([x, y]);
    for (const [x, y] of v.plainWords) expect([x, plainWords(x)]).toEqual([x, y]);
    // What may go out in which link state: every case of the core's `outgoing::gate`.
    expect(v.outgoing.length).toBe(5 * 3 * 4);
    for (const [link, encrypted, pinned, m, gate] of v.outgoing)
      expect([link, encrypted, pinned, m, outgoing(link, { encrypted, pinned }, m)]).toEqual([
        link,
        encrypted,
        pinned,
        m,
        gate,
      ]);
    expect(v.order).toEqual([...LAYERS]);
    for (const [wanted, first] of v.fullScreen)
      expect([wanted, firstLayer(wanted)]).toEqual([wanted, first]);
    for (const c of v.screens) {
      const o = olderOf(c.lifeline, c.spoken, c.running);
      expect({
        headline: olderHeadline(o),
        detail: olderDetail(o),
        word: olderWord(o),
        versions: olderVersions(o),
        question: olderQuestion(o),
        back: o.back?.image ?? null,
      }).toEqual({
        headline: c.headline,
        detail: c.detail,
        word: c.word,
        versions: c.versions,
        question: c.question,
        back: c.back,
      });
      // The question carries these words in the core's elements.
      if (c.question)
        expect(goBackDefine(o)!.elements.map((e) => e.type)).toEqual([
          "Label",
          "Headline",
          "Choice",
        ]);
    }
  });

  // The core's recorded exchange (crates/shrimp-core/src/update/lifeline-exchange.json): the
  // lifeline, the panel's inputs (with the question's guard), the Yes and its request, and the
  // hub's words when it turns a Yes down. The simulator installs nothing: the offer's steps
  // leave its screen as it was.
  test("end every step of the core's recorded lifeline exchange as the core did", () => {
    const x = core("lifeline-exchange.json");
    // The question's 20 s are the core's (`control::GO_BACK_MS`), not a copy that may drift.
    expect(GO_BACK_MS).toBe(x.goBackMs);
    const running = {
      board: x.device.board,
      image: x.device.running.sha256,
      release: x.device.release,
      floor: x.device.floor,
    };
    let s = null as OlderShown | null;
    let asked = null as OlderShown | null;
    for (const step of x.steps) {
      let says: unknown[] = [];
      switch (step.do) {
        case "lifeline": {
          // A different screen replaces the one on display, from its statement (the client's
          // rule); the same again changes nothing.
          const view = olderOf(step.message, x.device.spoken, running);
          if (JSON.stringify(s?.view) !== JSON.stringify(view))
            s = { view, page: "older", shown: step.at, since: step.at };
          break;
        }
        case "input": {
          const r = answerOlder(s, { by: step.by, yes: step.yes, began: step.began }, step.at);
          if (r.request) {
            says = [r.request];
            asked = s;
          }
          s = r.next;
          break;
        }
        case "lapse":
          s = lapseOlder(s, step.at) ?? s;
          break;
        case "refused":
          if (asked) {
            s = {
              view: refusedOlder(asked.view, step.words),
              page: "older",
              shown: step.at,
              since: step.at,
            };
            asked = null;
          }
          break;
        case "offer":
        case "chunk":
          says = step.says; // the receiver's, not the screen's
          break;
        default:
          throw new Error(step.do);
      }
      const screen =
        s === null
          ? null
          : s.page === "older"
            ? {
                page: "older",
                headline: olderHeadline(s.view),
                detail: olderDetail(s.view),
                word: olderWord(s.view),
                versions: olderVersions(s.view),
                back: s.view.back?.image ?? null,
              }
            : {
                page: "go-back",
                question: olderQuestion(s.view),
                back: s.view.back?.image ?? null,
              };
      expect({ step: step.do, at: step.at, screen, says }).toEqual({
        step: step.do,
        at: step.at,
        screen: step.screen,
        says: step.says,
      });
    }
  });
});

// ---------- against a real hub ----------

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function temp(what: string) {
  const dir = mkdtempSync(join(tmpdir(), `openshrimp-lifeline-${what}-`));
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

/** A hub with its own firmware for the C6 board (signed with its firmware key), and a simulator
 * that speaks `protocol`, paired with it as a person pairs. */
async function rig(protocol: number, o: { dev?: boolean } = {}) {
  const dirs = { config: temp("config"), data: temp("data") };
  const lines: string[] = [];
  const secrets = new MemorySecretStore();
  const key = (await firmwareKey(secrets, { create: true }))!.key;
  const bytes = buildTestImage({ body: new Uint8Array(4096 + 7).fill(5) });
  const img = checkImage(bytes);
  if (!img.ok) throw new Error(img.error);
  const fields = manifestFor(img.image, { version: "0.2.0", order: 4 });
  if (!fields.ok) throw new Error(fields.error);
  mkdirSync(join(dirs.data, "firmware"));
  writeFileSync(join(dirs.data, "firmware", `${BOARD_C6}.bin`), bytes);
  writeFileSync(
    join(dirs.data, "firmware", `${BOARD_C6}.manifest`),
    signManifest({ ...fields.fields, protocol: PROTOCOL_VERSION }, key.seed),
  );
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
    version: "0.2.0",
    signInFailDelayMs: 10,
    ...(o.dev ? { dev: true } : {}),
  });
  cleanups.push(() => serving.stop());
  const url = `ws://127.0.0.1:${serving.port}/device`;
  const storage = memoryStorage();
  const client = new DeviceClient({
    url,
    backoff: [30],
    protocol,
    secure: {
      link: linkSync,
      seed: simulatorSeed(storage),
      pins: pinStore(storage),
      lookingMs: 30,
      pairedMs: 20,
    },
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
  const paired = await pairCommand({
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
  expect(paired).toBe(0);
  return { lines, client, until, sha256: img.image.sha256 };
}

describe("the simulator against a real hub", () => {
  test("a newer shrimp is kept on the lifeline: 'Your hub is older', and Yes asks for the hub's firmware", async () => {
    // A simulator gets the hub's images only from a hub run with --dev (see the next test).
    const r = await rig(PROTOCOL_VERSION + 2, { dev: true });
    // Pairing brought the hub's firmware key: the trust question comes first (the core's order
    // of the full screens). Until the Yes the hub lists none of the images its key signed.
    const t = await r.until("the trust question", (x) => x.trust !== null && x.older !== null);
    expect(t.older!.view.back).toBeNull();
    expect(r.client.answerTrust(true, t.trust!.shown + QUESTION_GUARD_MS, "hold")).toBe(true);
    const s = await r.until("the screen with a way back", (x) => x.older?.view.back != null);
    // The link stays, refused for normal use in words (non-fatal), never welcomed.
    expect(s.link).not.toBe("refused");
    expect(s.link).not.toBe("connected");
    expect(s.error?.code).toBe("version");
    expect(s.older!.page).toBe("older");
    expect(olderHeadline(s.older!.view)).toBe("Your hub is older (0.2.0) than this shrimp");
    expect(s.older!.view.back).toMatchObject({
      board: BOARD_C6,
      version: "0.2.0",
      image: r.sha256,
    });
    expect(
      r.lines.some(
        (l) => l.includes("desk-sim") && l.includes("is on the lifeline") && l.includes("newer"),
      ),
    ).toBe(true);
    // A tap on the card's pill: the question. The second tap of a double tap does nothing; the
    // right button's whole hold, begun a guard after the question appeared, says Yes.
    expect(r.client.answerOlder(false, performance.now(), "tap")).toBe(false);
    expect(r.client.answerOlder(true, performance.now(), "tap")).toBe(true);
    const asked = r.client.getState().older!;
    expect(asked.page).toBe("go-back");
    expect(r.client.answerOlder(true, performance.now(), "tap")).toBe(false);
    expect(r.client.answerOlder(true, asked.shown + 100, "hold")).toBe(false);
    expect(r.client.answerOlder(true, asked.shown + QUESTION_GUARD_MS, "hold")).toBe(true);
    expect(r.client.getState().older).toBeNull();
    const deadline = Date.now() + 3000;
    while (
      !r.lines.some((l) => l.includes("desk-sim asks for the hub's firmware 0.2.0")) &&
      Date.now() < deadline
    )
      await Bun.sleep(20);
    expect(r.lines.some((l) => l.includes("desk-sim asks for the hub's firmware 0.2.0"))).toBe(
      true,
    );
  });

  test("without --dev the hub sends a simulator none of its images: no way back, the ask refused", async () => {
    const r = await rig(PROTOCOL_VERSION + 2);
    const t = await r.until("the trust question", (x) => x.trust !== null && x.older !== null);
    expect(r.client.answerTrust(true, t.trust!.shown + QUESTION_GUARD_MS, "hold")).toBe(true);
    // Its Yes to the key is heard (the hub logs it); the list stays empty all the same.
    const deadline = Date.now() + 3000;
    while (!r.lines.some((l) => l.includes("desk-sim trusts key id")) && Date.now() < deadline)
      await Bun.sleep(20);
    expect(r.lines.some((l) => l.includes("desk-sim trusts key id"))).toBe(true);
    await Bun.sleep(100);
    expect(r.client.getState().older!.view.back).toBeNull();
  });

  test("a shrimp one version off (N−1) is served fully: no screen", async () => {
    const r = await rig(OLDEST_FULL_VERSION);
    const s = await r.until("welcome", (x) => x.link === "connected");
    expect(s.older).toBeNull();
    expect(s.error).toBeNull();
    expect(r.lines.some((l) => l.includes("is on the lifeline"))).toBe(false);
  });
});
