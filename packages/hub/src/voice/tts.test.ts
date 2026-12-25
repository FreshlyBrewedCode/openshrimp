import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "../test-kit.ts";
import { setupPlayback, voicePaths, voiceReady, type VoiceFiles } from "./tts-model.ts";
import { clauses, CLAUSE_MAX, cleanIpa, findEspeak, phonemize } from "./tts-phonemes.ts";
import { LocalTts, TTS_QUEUE_MAX, TTS_TEXT_MAX, type LocalTtsOptions } from "./tts.ts";
import { knownCodepoints, toPcm16 } from "./tts-worker.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "osh-tts-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
/** A stand-in for espeak-ng: gives its input back (`body` replaces what it does). */
const fakeEspeak = (body = "cat") => {
  const file = join(tmp(), "espeak-ng");
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

function tts(mode = "", opts: LocalTtsOptions = {}, espeak = fakeEspeak()) {
  const log = join(tmp(), "log");
  const t = new LocalTts("/nowhere", {
    script: join(import.meta.dir, "tts-fake-worker.ts"),
    hasFiles: () => true,
    env: { ...process.env, OPENSHRIMP_ESPEAK: espeak, FAKE_TTS: mode, FAKE_TTS_LOG: log },
    ...opts,
  });
  cleanups.push(() => t.stop());
  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  return { t, lines };
}
const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};

describe("the playback worker's life cycle", () => {
  test("it speaks sentence by sentence, and the voice stays loaded", async () => {
    const { t, lines } = tts();
    // "Hallo." and "Wie geht es?", each one sample with its length.
    expect([...(await t.synthesize("thorsten", "Hallo. Wie geht es?"))]).toEqual([6, 0, 12, 0]);
    await t.synthesize("thorsten", "Noch einmal");
    expect(lines()).toEqual(["start", "load thorsten"]);
  });

  test("warm loads once, however often it is called, and never throws", async () => {
    const { t, lines } = tts();
    t.warm("kerstin");
    t.warm("kerstin");
    t.warm("nobody");
    await t.synthesize("kerstin", "Ja");
    t.warm("kerstin");
    expect(lines()).toEqual(["start", "load kerstin"]);
    const broken = tts("load-fail");
    broken.t.warm("norman");
    expect(await failure(broken.t.synthesize("norman", "Yes"))).toBe("a broken model");
  });

  test("two voices stay loaded; a third starts the worker anew", async () => {
    const { t, lines } = tts();
    for (const v of ["thorsten", "norman", "thorsten", "kerstin"]) await t.synthesize(v, "Ja");
    expect(lines()).toEqual(["start", "load thorsten", "load norman", "start", "load kerstin"]);
  });

  test("it stops when idle and starts again on the next use", async () => {
    const { t, lines } = tts("", { idleMs: 20 });
    await t.synthesize("norman", "One");
    await Bun.sleep(80);
    await t.synthesize("norman", "Two");
    expect(lines()).toEqual(["start", "load norman", "start", "load norman"]);
  });

  test("a crash, a hang and endless audio fail the call, not the ones after it", async () => {
    expect(await failure(tts("crash").t.synthesize("norman", "Secret"))).toBe(
      "the playback worker exited",
    );
    const { t, lines } = tts("hang", { speakTimeoutMs: 50 });
    expect(await failure(t.synthesize("norman", "Secret"))).toBe(
      "the playback worker took too long",
    );
    expect(await failure(t.synthesize("norman", "Secret"))).toBe(
      "the playback worker took too long",
    );
    expect(lines().filter((l) => l === "start")).toHaveLength(2);
    expect(await failure(tts("flood").t.synthesize("norman", "Secret"))).toBe(
      "the spoken reply is too long",
    );
  });

  test("stop drops the running and the waiting call; the next one works", async () => {
    const { t, lines } = tts("hang");
    const calls = [t.synthesize("norman", "One"), t.synthesize("norman", "Two")].map(failure);
    await waitFor(() => lines().includes("load norman"), "the voice to load");
    t.stop();
    expect(await Promise.all(calls)).toEqual([
      "spoken replies were stopped",
      "spoken replies were stopped",
    ]);
    const ok = tts();
    ok.t.stop();
    expect(await ok.t.synthesize("norman", "Three")).toHaveLength(2);
  });

  test("the limits: an unknown voice, a long text, nothing to say, a full queue", async () => {
    const { t } = tts("hang", { speakTimeoutMs: 100 });
    expect(await failure(t.synthesize("alloy", "Hi"))).toBe("no such playback voice");
    expect(await failure(t.synthesize("norman", "a".repeat(TTS_TEXT_MAX + 1)))).toContain("longer");
    expect(await failure(t.synthesize("norman", " … "))).toContain("nothing in the text");
    const calls = Array.from({ length: TTS_QUEUE_MAX }, () =>
      failure(t.synthesize("norman", "Hi")),
    );
    expect(await failure(t.synthesize("norman", "Hi"))).toContain("too many");
    t.stop();
    await Promise.all(calls);
  });

  test("ready needs the voice's files and espeak-ng", async () => {
    expect(tts().t.ready("norman")).toBe(true);
    expect(tts().t.ready("alloy")).toBe(false);
    expect(tts("", { hasFiles: () => false }).t.ready("norman")).toBe(false);
    const none = tts("", {}, "/nowhere/espeak-ng").t;
    expect(none.ready("norman")).toBe(false);
    expect(await failure(none.synthesize("norman", "Hi"))).toContain("espeak-ng");
    expect(new LocalTts("/nowhere").ready("norman")).toBe(false);
  });

  test("a failing espeak-ng says nothing about the text", async () => {
    const { t } = tts("", {}, fakeEspeak("cat; exit 1"));
    expect(await failure(t.synthesize("norman", "Secret"))).toBe("espeak-ng failed");
  });
});

describe("text to phonemes", () => {
  const split = (text: string, german = true) =>
    clauses(text, german).map((c) => `${c.text}|${c.mark}`);

  test("clauses keep their marks", () => {
    expect(split("Hallo, Welt! Geht's (gut)? Ja: 3,5 MB um 12:30 – fertig…")).toEqual([
      "Hallo|,",
      "Welt|!",
      "Geht's (gut)|?",
      "Ja|:",
      "3,5 MB um 12:30|,",
      "fertig|.",
    ]);
    expect(split('He said "done." Then\na new line', false)).toEqual([
      'He said "done|.',
      "Then|.",
      "a new line|.",
    ]);
  });

  test("a dot inside an abbreviation or a German ordinal ends nothing", () => {
    expect(split("Am 3. März, z. B. bei Dr. Müller.")).toEqual([
      "Am 3. März|,",
      "z. B. bei Dr. Müller|.",
    ]);
    expect(split("There are 3. Merge them.", false)).toEqual(["There are 3|.", "Merge them|."]);
  });

  test("a long clause is cut at a space, and none of it is lost", () => {
    const text = "wort ".repeat(200).trim();
    const parts = clauses(text, true);
    expect(parts.every((c) => c.text.length <= CLAUSE_MAX)).toBe(true);
    expect(parts.map((c) => c.text).join(" ")).toBe(text);
    expect(clauses("x".repeat(500), true).map((c) => c.text.length)).toEqual([240, 240, 20]);
  });

  test("espeak-ng's language marks and line breaks go, letters are decomposed", () => {
    expect(cleanIpa("ˈœfnə deːn\n (en)tʃˈat(de) ɪç\n")).toBe("ˈœfnə deːn tʃˈat ɪc\u0327");
  });

  test("the text reaches espeak-ng on stdin only, without phoneme brackets", async () => {
    const echo = fakeEspeak('echo "$@"; cat');
    const said = (await phonemize(echo, "de", "Geheim [[x]]")).map((s) =>
      String.fromCodePoint(...s),
    );
    expect(said).toEqual(["-q --ipa -v de --stdin Geheim [x]]."]);
  });
});

describe("the worker's audio", () => {
  test("samples become 16-bit little-endian, clipped", () => {
    const pcm = toPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
    expect([0, 2, 4, 6, 8, 10].map((i) => pcm.readInt16LE(i))).toEqual([
      0, 32767, -32767, 32767, -32767, 16384,
    ]);
  });
  test("a voice's codepoints, the space among them", () => {
    expect([...knownCodepoints("_ 0\n  3\na 14\ņ 140\n")]).toEqual([95, 32, 97, 0x327]);
  });
});

describe("voice playback-setup", () => {
  const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
  /** A tiny voice archive shaped like the real ones. */
  const release = () => {
    const src = tmp();
    const dir = join(src, "vits-piper-x");
    mkdirSync(join(dir, "espeak-ng-data"), { recursive: true });
    writeFileSync(join(dir, "x.onnx"), "model");
    writeFileSync(join(dir, "tokens.txt"), "a 1\n");
    writeFileSync(join(dir, "MODEL_CARD"), "License: CC0\n");
    writeFileSync(join(dir, "espeak-ng-data/de_dict"), "dict");
    const file = join(src, "x.tar.bz2");
    const made = Bun.spawnSync(["tar", "-cjf", file, "-C", src, "vits-piper-x"]);
    if (made.exitCode !== 0) throw new Error(made.stderr.toString());
    const archive = readFileSync(file);
    const norman: VoiceFiles = {
      archive: "vits-piper-x",
      url: "https://example.test/x.tar.bz2",
      sha256: sha(archive),
      bytes: archive.length,
      language: "en",
      model: { file: "x.onnx", sha256: sha("model"), bytes: 5 },
      tokensBytes: 4,
    };
    return { archive, norman };
  };
  const serve = (body: Uint8Array) => {
    const f = Object.assign(
      async () => {
        f.asked++;
        return new Response(body as Uint8Array<ArrayBuffer>);
      },
      { asked: 0 },
    );
    return f;
  };
  const setup = (data: string, norman: VoiceFiles, f: ReturnType<typeof serve>) =>
    setupPlayback(data, {
      files: { norman },
      fetch: f as unknown as typeof fetch,
      reserveBytes: 0,
    });

  test("keeps the model, its tokens and its card, and does not fetch twice", async () => {
    const data = tmp();
    const { archive, norman } = release();
    const f = serve(archive);
    await setup(data, norman, f);
    const { dir } = voicePaths(data, "norman");
    expect(readdirSync(dir).sort()).toEqual(["MODEL_CARD", "tokens.txt", "x.onnx"]);
    expect(voiceReady(data, "norman", norman)).toBe(true);
    await setup(data, norman, f);
    expect(f.asked).toBe(1);
    // A damaged model of the right size is found and fetched again.
    writeFileSync(join(dir, "x.onnx"), "MODEL");
    await setup(data, norman, f);
    expect(f.asked).toBe(2);
    expect(readFileSync(join(dir, "x.onnx"), "utf8")).toBe("model");
  });

  test("a wrong, short or long archive is never unpacked and leaves nothing", async () => {
    const { archive, norman } = release();
    const flipped = new Uint8Array(archive);
    flipped[20]! ^= 1;
    for (const body of [flipped, archive.subarray(0, -1), Buffer.concat([archive, archive])]) {
      const data = tmp();
      await expect(setup(data, norman, serve(body))).rejects.toThrow("Nothing was unpacked");
      expect(readdirSync(join(data, "voice/playback"))).toEqual([]);
    }
  });
});

const REAL = process.env.OPENSHRIMP_TTS_TEST_DATA;
test.skipIf(!REAL || !findEspeak())(
  "the real voices speak",
  async () => {
    const t = new LocalTts(REAL!);
    cleanups.push(() => t.stop());
    for (const [voice, text] of [
      ["thorsten", "Der Build ist fertig. Soll ich den Pull Request mergen?"],
      ["kerstin", "Der Build ist fertig. Soll ich den Pull Request mergen?"],
      ["ljspeech", "The build is done. Shall I merge the pull request?"],
      ["norman", "The build is done. Shall I merge the pull request?"],
    ] as const) {
      expect(t.ready(voice)).toBe(true);
      const pcm = await t.synthesize(voice, text);
      const seconds = pcm.length / 32_000;
      expect(seconds).toBeGreaterThan(1.5);
      expect(seconds).toBeLessThan(8);
      const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
      expect(samples.some((s) => Math.abs(s) > 3000)).toBe(true);
    }
  },
  60_000,
);
