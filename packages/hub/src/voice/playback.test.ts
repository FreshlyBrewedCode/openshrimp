import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { playbackFrame, PLAYBACK_STOP } from "@openshrimp/protocol";
import { Playback } from "./playback.ts";
import { waitFor } from "../test-kit.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const on = { enabled: true, language: "de", voice: "thorsten" } as const;
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "speech-test-"));
  dirs.push(dir);
  const frames: Uint8Array[] = [];
  const rendered: string[] = [];
  const engine = {
    ready: () => true,
    warm: () => {},
    stop: () => {},
    synthesize: async (_voice: string, text: string): Promise<Uint8Array> => {
      rendered.push(text);
      return new Uint8Array(642).fill(rendered.length);
    },
  };
  const make = () =>
    new Playback(
      dir,
      engine,
      {
        speaker: (connection, frame) => {
          if (connection !== 17) return false;
          if (frame) frames.push(frame);
          return true;
        },
      },
      () => {},
    );
  return { dir, frames, engine, rendered, make, playback: make() };
}

test("off until enabled, persists the pair and fails closed on bad settings", () => {
  const { playback, make, dir, engine } = fixture();
  expect(playback.begin(17)).toBeUndefined();
  expect(playback.state()).toEqual({ ...on, enabled: false, ready: true });
  expect(() => playback.set({ ...on, voice: "norman" })).toThrow();
  playback.set(on);
  expect(make().state().enabled).toBe(true);
  expect(playback.begin(18)).toBeUndefined();
  engine.ready = () => false;
  expect(() => playback.set(on)).toThrow();
  expect(playback.begin(17)).toBeUndefined();
  writeFileSync(join(dir, "playback.json"), "{}");
  expect(make().state().enabled).toBe(false);
});

test("synthesize a streamed clause once, send only on confirmation and pad to whole blocks", async () => {
  const { playback, frames, rendered } = fixture();
  playback.set(on);
  const speech = playback.begin(17)!;
  speech.prepare("Guten ");
  expect(rendered).toEqual([]);
  speech.prepare("Guten Morgen! Die");
  expect(rendered).toEqual(["Guten Morgen!"]);
  expect(frames).toEqual([]);
  speech.play("Guten Morgen! Die Sonne scheint.");
  await waitFor(() => frames.length === 5, "drain");
  expect(rendered).toEqual(["Guten Morgen!", "Die Sonne scheint."]);
  expect(frames.map((f) => f.length)).toEqual([645, 645, 645, 645, 5]);
  expect([...frames[1]!.slice(0, 8)]).toEqual([3, 1, 0, 0, 0, 1, 1, 0]);
  expect([...frames[4]!]).toEqual([3, 4, 0, 0, 0]);
  playback.cancel();
});

test("changing settings or losing the source cuts off late audio, including a queued tail", async () => {
  const { playback, frames, engine } = fixture();
  playback.set(on);
  let resolve!: (a: Uint8Array) => void;
  engine.synthesize = () =>
    new Promise<Uint8Array>((r) => {
      resolve = r;
    });
  playback.begin(17)!.play("Eins");
  playback.cancel(17);
  resolve(new Uint8Array(640));
  await Bun.sleep(1);
  expect(frames).toEqual([]);
  playback.begin(17)!.play("Zwei");
  resolve(new Uint8Array(32000));
  await waitFor(() => frames.length, "audio");
  playback.cancel(18);
  expect(playback.playing).toBe(true);
  playback.set({ ...on, enabled: false });
  const count = frames.length;
  expect(frames.at(-1)).toEqual(playbackFrame(PLAYBACK_STOP));
  await Bun.sleep(40);
  expect(frames).toHaveLength(count);
});

test("a failed worker leaves the text reply alone", async () => {
  const { playback, frames, engine } = fixture();
  engine.synthesize = async () => {
    throw new Error("unavailable");
  };
  playback.set(on);
  playback.begin(17)!.play("Eins");
  await waitFor(() => !playback.playing, "speech failure");
  expect(frames).toEqual([]);
});

test("German dates and titles stay together when the first words stream in", async () => {
  const { playback, rendered, frames } = fixture();
  playback.set(on);
  const speech = playback.begin(17)!;
  speech.prepare("Am Freitag,");
  speech.play("Heute am 3. März kommt Dr. Müller.");
  await waitFor(() => frames.length === 3, "corrected reply");
  expect(rendered).toEqual(["Am Freitag,", "Heute am 3. März kommt Dr. Müller."]);
  expect(frames[0]![5]).toBe(2);
  playback.close();
});
