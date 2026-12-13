import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ASLEEP_MS,
  CELEBRATE_MS,
  EMPTY_STEPS,
  MIN_MS,
  STRIP_MS,
  WRONG_MS,
  codeRight,
  emptyCentre,
  emptyStep,
  handover,
  handoverTalk,
  linesOf,
  qrModules,
  splashStart,
  splashView,
  stepSplash,
  handing,
  type SplashInput,
} from "./splash.ts";
import { estimateMeasure } from "../render/measure.ts";

const ROOT = join(import.meta.dir, "../../../..");

describe("the splash (#147), as the board draws it", () => {
  test("the QR code is the core's, module for module (uqr and qrcodegen are the same generator)", () => {
    const f = JSON.parse(
      readFileSync(join(ROOT, "crates/shrimp-core/tests/pairing-qr.json"), "utf8"),
    ) as { address: string; rows: string[] };
    const rows = qrModules(f.address).map((r) => r.map((b) => (b ? "1" : "0")).join(""));
    expect(rows.length).toBe(41);
    expect(rows).toEqual(f.rows);
  });

  test("the numbers are the build sheet's", () => {
    expect([MIN_MS, STRIP_MS, ASLEEP_MS, WRONG_MS, CELEBRATE_MS]).toEqual([
      1200, 3000, 120_000, 2000, 3000,
    ]);
  });

  test("a card's line names the hub only where it fits", () => {
    const w = (s: string) => s.length * 8.4;
    expect(linesOf({ kind: "connecting", hub: "studio" }, w)[0]).toBe("Connecting to studio");
    expect(linesOf({ kind: "connecting", hub: "OpenShrimp hub upstairs" }, w)[0]).toBe(
      "Connecting to the hub",
    );
    expect(linesOf({ kind: "asleep", since: "14:32" }, w)[0]).toBe("No hub since 14:32");
    expect(linesOf({ kind: "ready-to-pair" }, w)).toEqual([
      "Ready to pair",
      "openshrimp device pair",
    ]);
    expect(codeRight("studio", 0)).toBe("studio");
    expect(codeRight("studio", 1)).toBe("2 of 3");
  });

  test("the hand-over: 3 s of celebration, the shrimp rises, says Here I am. for 2 s, sinks", () => {
    const h = handover(1000);
    expect(h.rises).toBe(4000);
    // "Here I am." stays its time on screen: 1 s and 70 ms a character, at least 2 s.
    expect(h.sinks).toBe(4000 + 640 + 2000);
    expect(h.ends).toBe(h.sinks + 640);
    expect(handoverTalk(1000, 3999).state).toBe("idle");
    expect(handoverTalk(1000, 4000)).toEqual({ t: "talk", state: "reply", text: "Here I am." });
    expect(handoverTalk(1000, h.sinks).state).toBe("idle");
  });

  test("the empty state steps 2 units round its square every 15 s", () => {
    expect(EMPTY_STEPS).toBe(192);
    expect(emptyCentre(0)).toEqual([72, 72]);
    expect(emptyCentre(48)).toEqual([168, 72]);
    expect(emptyCentre(96)).toEqual([168, 168]);
    expect(emptyCentre(144)).toEqual([72, 168]);
    expect(emptyStep(14_999)).toBe(0);
    expect(emptyStep(15_000)).toBe(1);
    expect(emptyStep(48 * 60_000)).toBe(0);
  });

  test("what shows follows the board's rules", () => {
    const base: SplashInput = {
      link: "connecting",
      pairing: null,
      hadScene: false,
      fromCard: true,
      hub: "studio",
      downSince: 0,
      splashSince: 0,
      large: false,
      now: 500,
      since: null,
    };
    expect(splashView(base)).toEqual({
      kind: "card",
      card: { kind: "connecting", hub: "studio" },
    });
    // Connected is held until the splash has been up 1.2 s; then the scene.
    expect(splashView({ ...base, link: "connected", now: 900 })).toEqual({
      kind: "card",
      card: { kind: "connected" },
    });
    expect(splashView({ ...base, link: "connected", now: 1200, connectedShown: true })).toEqual({
      kind: "scene",
      strip: false,
    });
    // A slow connect (the splash up long ago): "Connected" still shows once, then the scene.
    expect(splashView({ ...base, link: "connected", now: 9000 })).toEqual({
      kind: "card",
      card: { kind: "connected" },
    });
    expect(splashView({ ...base, link: "connected", now: 9000, connectedShown: true })).toEqual({
      kind: "scene",
      strip: false,
    });
    // The hub away: the last scene, the strip after 3 s, the sleeping card after 2 minutes.
    const away = { ...base, hadScene: true, fromCard: false, downSince: 0 };
    expect(splashView({ ...away, now: 2999 })).toEqual({ kind: "scene", strip: false });
    expect(splashView({ ...away, now: 3000 })).toEqual({ kind: "scene", strip: true });
    expect(splashView({ ...away, now: 120_000, since: "14:32" })).toEqual({
      kind: "card",
      card: { kind: "asleep", since: "14:32" },
    });
    // Pairing: the code with the count after a wrong one; larger on request.
    const code = {
      step: "code" as const,
      code: "730284",
      hub: "studio",
      address: "openshrimp:pair?v=1&k=x&s=y",
      failures: 1,
    };
    expect(splashView({ ...base, pairing: code })).toMatchObject({
      kind: "pair",
      screen: { kind: "code", right: "2 of 3" },
    });
    expect(splashView({ ...base, pairing: code, large: true })).toMatchObject({
      kind: "pair",
      screen: { kind: "large" },
    });
    expect(splashView({ ...base, pairing: { step: "failed", failures: 3, until: 0 } })).toEqual({
      kind: "pair",
      screen: { kind: "wrong", n: 3 },
    });
    expect(splashView({ ...base, pairing: { step: "looking" } })).toEqual({
      kind: "card",
      card: { kind: "ready-to-pair" },
    });
  });
});

describe("the simulator's memory of its moments", () => {
  const step = (
    m: ReturnType<typeof splashStart>,
    now: number,
    extra: Partial<Parameters<typeof stepSplash>[1]> = {},
  ) =>
    stepSplash(m, {
      link: "connecting",
      pairing: null,
      hub: "studio",
      clockOffset: 0,
      large: false,
      moving: false,
      now,
      wall: now,
      measure: estimateMeasure,
      ...extra,
    });

  test("connecting, Connected held until the splash has been up 1.2 s, then the scene", () => {
    let m = splashStart(0);
    m = step(m, 100);
    expect(m.view).toEqual({ kind: "card", card: { kind: "connecting", hub: "studio" } });
    m = step(m, 600, { link: "connected" });
    expect(m.view).toEqual({ kind: "card", card: { kind: "connected" } });
    m = step(m, 1300, { link: "connected", moving: true });
    expect(m.view).toEqual({ kind: "scene", strip: false });
    // The card stays under the growing pane until the move ends.
    expect(m.lastCard).toEqual({ kind: "connected" });
    m = step(m, 2400, { link: "connected" });
    expect(m.lastCard).toBeNull();
  });

  test("after a pairing: the hand-over runs its course, whatever the link does", () => {
    let m = splashStart(0);
    m = step(m, 10, { pairing: { step: "paired", hub: "studio", name: "kitchen" } });
    expect(handing(m, 10)).toBe(true);
    m = step(m, 3200, { link: "connected" });
    expect(m.hello.talk).toEqual({ t: "talk", state: "reply", text: "Here I am." });
    m = step(m, 10 + 3000 + 640 + 2000 + 1, { link: "connected" });
    expect(m.hello.talk.state).toBe("idle");
    m = step(m, 9000, { link: "connected" });
    expect(handing(m, 9000)).toBe(false);
  });
});
