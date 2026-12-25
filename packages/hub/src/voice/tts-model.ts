import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

import { voiceDir } from "./model.ts";

/**
 * The voices for spoken replies: four Piper voices as sherpa-onnx's releases pack them, fetched
 * into `<data dir>/voice/playback/<voice>/` by `openshrimp voice playback-setup`, never by the
 * hub itself. Each archive is checked (size and SHA-256) before anything is unpacked, and only
 * what is used is: the model, its tokens and its MODEL_CARD (the voice's source and licence).
 * The espeak-ng data in the archives stays out (tts-phonemes.ts: espeak-ng brings its own).
 */

export const PLAYBACK_VOICES = ["thorsten", "kerstin", "ljspeech", "norman"] as const;
export type PlaybackVoice = (typeof PLAYBACK_VOICES)[number];

export interface VoiceFiles {
  /** The archive's name and folder, without `.tar.bz2`. */
  archive: string;
  url: string;
  sha256: string;
  bytes: number;
  /** The espeak-ng voice it was trained with. */
  language: "de" | "en";
  model: { file: string; sha256: string; bytes: number };
  tokensBytes: number;
}

const RELEASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models";
const piper = (
  name: string,
  language: VoiceFiles["language"],
  archive: { sha256: string; bytes: number },
  model: { sha256: string; bytes: number },
  tokensBytes: number,
): VoiceFiles => ({
  archive: `vits-piper-${name}`,
  url: `${RELEASE}/vits-piper-${name}.tar.bz2`,
  ...archive,
  language,
  model: { file: `${name}.onnx`, ...model },
  tokensBytes,
});

export const VOICE_FILES: Readonly<Record<PlaybackVoice, VoiceFiles>> = {
  thorsten: piper(
    "de_DE-thorsten-medium",
    "de",
    {
      sha256: "50487d9c95fdf2191f31d2588569381063ba1591dcd4c7d4bdd30f12b2191714",
      bytes: 67_214_254,
    },
    {
      sha256: "2d98b40baac55e4206f64114110a3474807e26440b80d465cd202af1e95be5e0",
      bytes: 63_149_190,
    },
    907,
  ),
  kerstin: piper(
    "de_DE-kerstin-low",
    "de",
    {
      sha256: "4bfe121d5f690a3b87acecd7ae1e70b48f4589ce6ae9f45a1809e6eb19fad97b",
      bytes: 67_107_768,
    },
    {
      sha256: "ca90248a848ee41c6f252e6f121ad06a7ba27d53356154fb396bfb5ad05d243b",
      bytes: 63_052_422,
    },
    763,
  ),
  ljspeech: piper(
    "en_US-ljspeech-medium",
    "en",
    {
      sha256: "3dfb4b759d8be032a4903a9538d128b0fda2a06ab1de6cbc2d93a97e2dd83dba",
      bytes: 67_169_893,
    },
    {
      sha256: "8ceba58a4b540d4e7e7e24ad079cf0d92762a4fd334e059f12940787c6c37b3d",
      bytes: 63_531_507,
    },
    940,
  ),
  norman: piper(
    "en_US-norman-medium",
    "en",
    {
      sha256: "1f32065d480abe9abc7c7f91442125d0b34c1cc065d1e600466cac408eabf3b8",
      bytes: 67_203_672,
    },
    {
      sha256: "fa06b6b8b280e176b17f8424e05ca12d0223eeac9a31c87230937fe7120fbe2a",
      bytes: 63_531_507,
    },
    940,
  ),
};

export const isPlaybackVoice = (v: string): v is PlaybackVoice =>
  (PLAYBACK_VOICES as readonly string[]).includes(v);

export const playbackDir = (dataDir: string) => join(voiceDir(dataDir), "playback");

const TOKENS = "tokens.txt";
const CARD = "MODEL_CARD";

export function voicePaths(dataDir: string, voice: PlaybackVoice) {
  const dir = join(playbackDir(dataDir), voice);
  return { dir, model: join(dir, VOICE_FILES[voice].model.file), tokens: join(dir, TOKENS) };
}

const sizeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? -1;

/**
 * The voice's files are there at their sizes. A cheap check: the checksums were checked when they
 * came, and the folder only gets its name once it is complete.
 */
export function voiceReady(dataDir: string, voice: PlaybackVoice, files = VOICE_FILES[voice]) {
  const p = voicePaths(dataDir, voice);
  return (
    sizeOf(join(p.dir, files.model.file)) === files.model.bytes &&
    sizeOf(p.tokens) === files.tokensBytes
  );
}

export const playbackBytes = (voices: readonly PlaybackVoice[] = PLAYBACK_VOICES) =>
  voices.reduce((n, v) => n + VOICE_FILES[v].bytes, 0);

export interface PlaybackSetupOptions {
  /** Tests: these voices and files instead of all four. */
  files?: Partial<Record<PlaybackVoice, VoiceFiles>>;
  fetch?: typeof fetch;
  say?: (line: string) => void;
  /** Leave at least this much free beyond what setup needs (default 1 GB). */
  reserveBytes?: number;
}

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of Bun.file(file).stream()) h.update(chunk);
  return h.digest("hex");
}

/** Fetch every missing or damaged voice. A voice is there whole or not at all. */
export async function setupPlayback(
  dataDir: string,
  opts: PlaybackSetupOptions = {},
): Promise<void> {
  const say = opts.say ?? (() => {});
  const root = playbackDir(dataDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const wanted = Object.entries(opts.files ?? VOICE_FILES) as [PlaybackVoice, VoiceFiles][];
  const todo: typeof wanted = [];
  for (const [voice, f] of wanted) {
    const { dir } = voicePaths(dataDir, voice);
    if (
      voiceReady(dataDir, voice, f) &&
      (await sha256File(join(dir, f.model.file))) === f.model.sha256
    )
      say(`  ${voice}: already there, checked`);
    else todo.push([voice, f]);
  }
  if (!todo.length) return;
  // Each archive goes as soon as its voice is unpacked: the voices, and one archive beside them.
  const need =
    todo.reduce((n, [, f]) => n + f.model.bytes, 0) + Math.max(...todo.map(([, f]) => f.bytes));
  const fs = statfsSync(root);
  const free = fs.bavail * fs.bsize;
  const reserve = opts.reserveBytes ?? 1e9;
  if (free < need + reserve)
    throw new Error(
      `not enough disk space in ${root}: ${mb(need)} needed, ${mb(free)} free (keeping ${mb(reserve)} spare)`,
    );
  for (const [voice, f] of todo) await setupOne(dataDir, voice, f, opts.fetch ?? fetch, say);
}

async function setupOne(
  dataDir: string,
  voice: PlaybackVoice,
  f: VoiceFiles,
  doFetch: typeof fetch,
  say: (line: string) => void,
) {
  const { dir } = voicePaths(dataDir, voice);
  const stage = join(playbackDir(dataDir), `.${voice}.new`);
  const archive = `${stage}.tar.bz2`;
  const clean = () => {
    rmSync(stage, { recursive: true, force: true });
    rmSync(archive, { force: true });
  };
  clean();
  try {
    say(`  ${voice}: fetching ${mb(f.bytes)}`);
    await download(voice, f, archive, doFetch);
    mkdirSync(stage, { mode: 0o700 });
    const members = [f.model.file, TOKENS, CARD].map((m) => `${f.archive}/${m}`);
    let tar;
    try {
      tar = Bun.spawnSync(
        ["tar", "-xjf", archive, "-C", stage, "--strip-components=1", ...members],
        { stdout: "ignore", stderr: "pipe" },
      );
    } catch {
      throw new Error("unpacking needs the programs tar and bzip2");
    }
    if (tar.exitCode !== 0)
      throw new Error(
        `${voice}: unpacking failed (it needs tar and bzip2): ${tar.stderr.toString().trim().slice(0, 300)}`,
      );
    const model = join(stage, f.model.file);
    if (
      sizeOf(model) !== f.model.bytes ||
      sizeOf(join(stage, TOKENS)) !== f.tokensBytes ||
      sizeOf(join(stage, CARD)) <= 0 ||
      (await sha256File(model)) !== f.model.sha256
    )
      throw new Error(`${voice}: the unpacked files are not the expected ones`);
    rmSync(dir, { recursive: true, force: true });
    renameSync(stage, dir);
    say(`  ${voice}: ready`);
  } finally {
    clean();
  }
}

async function download(voice: string, f: VoiceFiles, file: string, doFetch: typeof fetch) {
  const res = await doFetch(f.url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`${voice}: ${f.url} answered ${res.status}`);
  const h = createHash("sha256");
  let done = 0;
  const fd = openSync(file, "w", 0o600);
  try {
    for await (const chunk of res.body) {
      done += chunk.length;
      if (done > f.bytes) break;
      h.update(chunk);
      writeSync(fd, chunk);
    }
  } finally {
    closeSync(fd);
  }
  if (done !== f.bytes || h.digest("hex") !== f.sha256)
    throw new Error(
      `${voice}: the download does not match its size and checksum. Nothing was unpacked.`,
    );
}
