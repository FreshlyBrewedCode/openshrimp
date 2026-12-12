import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

import { needsDetector, recognizersFor, type Recognizer, type VoiceLanguage } from "./language.ts";

/**
 * The speech-to-text model files (epic #102): fetched once into `<data dir>/voice/` by
 * `openshrimp voice setup`, each checked against its SHA-256, never at install and never
 * silently. Without them the hub says "voice is not set up" and everything else works. Which
 * files depends on the language setting (`voice.json`, language.ts); each part is fetched only
 * when the setting needs it, and a part already there is kept when the setting changes.
 *
 * - **Parakeet TDT 0.6B v3, int8** (NVIDIA, exported for sherpa-onnx by its authors; CC-BY-4.0):
 *   25 European languages, the language found by itself. ~670 MB on disk, ~1 GB in memory.
 *   For `auto` and English.
 * - **German FastConformer hybrid large, int8** (NVIDIA's `stt_de_fastconformer_hybrid_large_pc`,
 *   the transducer half, exported by the same; CC-BY-4.0): German only. ~136 MB on disk,
 *   ~0.3 GB in memory. For German.
 * - **Whisper tiny, int8** (OpenAI, MIT; the same exporters): only as a language detector, when
 *   the setting has two languages. ~104 MB on disk.
 * - **Silero VAD** (MIT), the voice detector in front: ~0.6 MB, from sherpa-onnx's releases.
 *
 * Each from the exporters' Hugging Face repository at a fixed revision. A changed file upstream
 * fails the checksum: setup stops and says so, rather than run something nobody checked.
 */

export interface ModelFile {
  /** Where it goes, under `<data dir>/voice/`. */
  path: string;
  url: string;
  sha256: string;
  bytes: number;
}

/** The parts of the set-up, each a folder (or file) of its own. */
export type Part = "vad" | Recognizer | "detector";

const PARAKEET = "parakeet-tdt-0.6b-v3-int8";
const GERMAN = "fastconformer-de-int8";
const DETECTOR = "whisper-tiny-int8";
const HF = "https://huggingface.co/csukuangfj";
const PARAKEET_URL = `${HF}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8`;
const GERMAN_URL = `${HF}/sherpa-onnx-nemo-transducer-stt_de_fastconformer_hybrid_large_pc-int8/resolve/df32693bc4328136c455af24035a5ee1ec708df0`;
const DETECTOR_URL = `${HF}/sherpa-onnx-whisper-tiny/resolve/65176e2deb88badc814a94058666cadccc29b61c`;

export const PART_FILES: Readonly<Record<Part, readonly ModelFile[]>> = {
  vad: [
    {
      path: "silero_vad.onnx",
      url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
      sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
      bytes: 643_854,
    },
  ],
  parakeet: [
    {
      path: `${PARAKEET}/encoder.int8.onnx`,
      url: `${PARAKEET_URL}/encoder.int8.onnx`,
      sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479",
      bytes: 652_282_294,
    },
    {
      path: `${PARAKEET}/decoder.int8.onnx`,
      url: `${PARAKEET_URL}/decoder.int8.onnx`,
      sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
      bytes: 11_845_274,
    },
    {
      path: `${PARAKEET}/joiner.int8.onnx`,
      url: `${PARAKEET_URL}/joiner.int8.onnx`,
      sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
      bytes: 6_355_277,
    },
    {
      path: `${PARAKEET}/tokens.txt`,
      url: `${PARAKEET_URL}/tokens.txt`,
      sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
      bytes: 93_939,
    },
  ],
  german: [
    {
      path: `${GERMAN}/encoder.int8.onnx`,
      url: `${GERMAN_URL}/encoder.int8.onnx`,
      sha256: "10fbb959c36c461afb02ea87c109119eb001f30e91a130663bd6d5bbcba74ba9",
      bytes: 131_114_014,
    },
    {
      path: `${GERMAN}/decoder.int8.onnx`,
      url: `${GERMAN_URL}/decoder.int8.onnx`,
      sha256: "4633a4b0a3f21f7ace4df02e772f5b5e63d45f84a71ee1e2660998fc4beb46ad",
      bytes: 3_955_863,
    },
    {
      path: `${GERMAN}/joiner.int8.onnx`,
      url: `${GERMAN_URL}/joiner.int8.onnx`,
      sha256: "80f493f2885f6ccbd9cf9c20f4b6c616c2eb6dae48df6a5d4a0653354f7fe66b",
      bytes: 1_408_183,
    },
    {
      path: `${GERMAN}/tokens.txt`,
      url: `${GERMAN_URL}/tokens.txt`,
      sha256: "abb1136142604d6d1766ad5060bd4f4b1048d7a096cd094b2d40eec3e666be9f",
      bytes: 10_686,
    },
  ],
  detector: [
    {
      path: `${DETECTOR}/tiny-encoder.int8.onnx`,
      url: `${DETECTOR_URL}/tiny-encoder.int8.onnx`,
      sha256: "d24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434",
      bytes: 12_937_772,
    },
    {
      path: `${DETECTOR}/tiny-decoder.int8.onnx`,
      url: `${DETECTOR_URL}/tiny-decoder.int8.onnx`,
      sha256: "d2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925",
      bytes: 89_855_401,
    },
    {
      path: `${DETECTOR}/tiny-tokens.txt`,
      url: `${DETECTOR_URL}/tiny-tokens.txt`,
      sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126",
      bytes: 816_730,
    },
  ],
};

/** The parts a language setting needs. */
export function partsFor(language: VoiceLanguage): Part[] {
  return [
    "vad",
    ...recognizersFor(language),
    ...(needsDetector(language) ? (["detector"] as const) : []),
  ];
}

/** The files a language setting needs. */
export const filesFor = (language: VoiceLanguage): ModelFile[] =>
  partsFor(language).flatMap((p) => PART_FILES[p]);

/** Parakeet and the voice detector: the default setting's files (`auto`). */
export const MODEL_FILES: readonly ModelFile[] = filesFor("auto");

const NOTICE = `Speech to text for OpenShrimp, fetched by \`openshrimp voice setup\`.

${PARAKEET}/: NVIDIA parakeet-tdt-0.6b-v3 (https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3),
  licensed CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/); converted to ONNX and
  quantised to int8 by the sherpa-onnx project
  (https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8).
${GERMAN}/: NVIDIA stt_de_fastconformer_hybrid_large_pc
  (https://huggingface.co/nvidia/stt_de_fastconformer_hybrid_large_pc), licensed CC-BY-4.0
  (https://creativecommons.org/licenses/by/4.0/); its transducer converted to ONNX and quantised
  to int8 by the sherpa-onnx project
  (https://huggingface.co/csukuangfj/sherpa-onnx-nemo-transducer-stt_de_fastconformer_hybrid_large_pc-int8).
${DETECTOR}/: OpenAI Whisper tiny (https://github.com/openai/whisper), MIT licence; converted to
  ONNX and quantised to int8 by the sherpa-onnx project
  (https://huggingface.co/csukuangfj/sherpa-onnx-whisper-tiny). Used only to tell German from
  English.
silero_vad.onnx: Silero VAD (https://github.com/snakers4/silero-vad), MIT licence.
(Each folder is there only when the language setting needed it.)
`;

/** Written after every file was checked: its presence means "set up" (for its parts). */
const READY_FILE = "ready.json";
/**
 * Bump when a part's files change: an older set-up is then "not set up" until setup runs. A
 * marker without \`parts\` (from before the language setting) has Parakeet and the voice detector.
 */
export const MODEL_VERSION = 1;
const OLD_PARTS: Part[] = ["vad", "parakeet"];

export interface VoiceModel {
  dir: string;
  language: VoiceLanguage;
  vadFile: string;
  /** Each recognizer's folder (only those the language needs). */
  parakeetDir?: string;
  germanDir?: string;
  /** The language detector's folder, for two languages. */
  detectorDir?: string;
}

export const voiceDir = (dataDir: string) => join(dataDir, "voice");

export function voiceModel(dataDir: string, language: VoiceLanguage = "auto"): VoiceModel {
  const dir = voiceDir(dataDir);
  const parts = partsFor(language);
  return {
    dir,
    language,
    vadFile: join(dir, "silero_vad.onnx"),
    ...(parts.includes("parakeet") ? { parakeetDir: join(dir, PARAKEET) } : {}),
    ...(parts.includes("german") ? { germanDir: join(dir, GERMAN) } : {}),
    ...(parts.includes("detector") ? { detectorDir: join(dir, DETECTOR) } : {}),
  };
}

export type ModelStatus = { ready: true; model: VoiceModel } | { ready: false; why: string };

/** The parts the last setup checked (none: no setup, or an older one). */
function readyParts(dir: string): Part[] | string {
  try {
    const ready = JSON.parse(readFileSync(join(dir, READY_FILE), "utf8")) as {
      version?: number;
      parts?: Part[];
    };
    if (ready.version !== MODEL_VERSION) return "the model files are from an older setup";
    return Array.isArray(ready.parts) ? ready.parts : OLD_PARTS;
  } catch {
    return "voice is not set up (openshrimp voice setup)";
  }
}

const intact = (dir: string, files: readonly ModelFile[]) =>
  files.every((f) => {
    try {
      return statSync(join(dir, f.path)).size === f.bytes;
    } catch {
      return false;
    }
  });

/**
 * Whether voice is set up for this language setting: the marker of a finished setup that
 * covered every part the setting needs, and every file there at its size (a cheap check at
 * every start; the checksums were checked when the files came).
 */
export function modelStatus(dataDir: string, language: VoiceLanguage = "auto"): ModelStatus {
  const model = voiceModel(dataDir, language);
  const parts = readyParts(model.dir);
  if (typeof parts === "string") return { ready: false, why: parts };
  const missing = partsFor(language).filter((p) => !parts.includes(p));
  if (missing.length)
    return {
      ready: false,
      why: `the language setting needs ${missing.map(describePart).join(" and ")} (openshrimp voice setup)`,
    };
  for (const f of filesFor(language)) {
    const file = join(model.dir, f.path);
    try {
      if (statSync(file).size !== f.bytes) return { ready: false, why: `${f.path} is damaged` };
    } catch {
      return { ready: false, why: `${f.path} is missing` };
    }
  }
  return { ready: true, model };
}

/** The parts on disk from a finished setup (for `voice status`). */
export function partsOnDisk(dataDir: string): Part[] {
  const dir = voiceDir(dataDir);
  const parts = readyParts(dir);
  if (typeof parts === "string") return [];
  return parts.filter((p) => intact(dir, PART_FILES[p]));
}

export function describePart(p: Part): string {
  return {
    vad: "the voice detector (Silero VAD)",
    parakeet: "Parakeet TDT 0.6B v3",
    german: "the German model (FastConformer)",
    detector: "the language detector (Whisper tiny)",
  }[p];
}

export const totalBytes = (files: readonly ModelFile[] = MODEL_FILES) =>
  files.reduce((n, f) => n + f.bytes, 0);

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

export interface SetupOptions {
  /** The language setting whose parts to fetch (default `auto`). */
  language?: VoiceLanguage;
  /** Tests: these files instead of the setting's. */
  files?: readonly ModelFile[];
  fetch?: typeof fetch;
  say?: (line: string) => void;
  /** Progress of one file, now and then. */
  progress?: (path: string, done: number, total: number) => void;
  /** Leave at least this much free beyond the download (default 1 GB). */
  reserveBytes?: number;
}

async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of Bun.file(file).stream()) h.update(chunk);
  return h.digest("hex");
}

/**
 * Fetch every missing or damaged file into `<data dir>/voice/`, checking each one's SHA-256
 * (files already there are checked again, not fetched again). Atomic per file: a `.part` file,
 * checked, then renamed. The marker is written last. Throws with a plain message on a failure.
 */
export async function setupVoice(dataDir: string, opts: SetupOptions = {}): Promise<VoiceModel> {
  const language = opts.language ?? "auto";
  const files = opts.files ?? filesFor(language);
  const say = opts.say ?? (() => {});
  const doFetch = opts.fetch ?? fetch;
  const model = voiceModel(dataDir, language);
  mkdirSync(model.dir, { recursive: true, mode: 0o700 });
  // Parts an earlier setup checked stay set up while their files are intact (a language
  // change back needs no new setup).
  const before = partsOnDisk(dataDir);
  rmSync(join(model.dir, READY_FILE), { force: true });

  const todo: ModelFile[] = [];
  for (const f of files) {
    const file = join(model.dir, f.path);
    if (existsSync(file) && statSync(file).size === f.bytes) {
      say(`  checking ${f.path} (${mb(f.bytes)})`);
      if ((await sha256File(file)) === f.sha256) continue;
      say(`  ${f.path} does not match its checksum: fetching it again`);
    }
    todo.push(f);
  }
  const need = totalBytes(todo);
  if (need > 0) {
    const fs = statfsSync(model.dir);
    const free = fs.bavail * fs.bsize;
    const reserve = opts.reserveBytes ?? 1e9;
    if (free < need + reserve)
      throw new Error(
        `not enough disk space in ${model.dir}: ${mb(need)} to fetch, ${mb(free)} free (keeping ${mb(reserve)} spare)`,
      );
    say(`Fetching ${mb(need)} into ${model.dir}`);
  }
  for (const f of todo) await fetchOne(f, model.dir, doFetch, say, opts.progress);
  writeFileSync(join(model.dir, "NOTICE"), NOTICE);
  const parts = [...new Set([...before, ...partsFor(language)])];
  writeFileSync(
    join(model.dir, READY_FILE),
    `${JSON.stringify({ version: MODEL_VERSION, parts, at: new Date().toISOString() })}\n`,
  );
  return model;
}

async function fetchOne(
  f: ModelFile,
  dir: string,
  doFetch: typeof fetch,
  say: (line: string) => void,
  progress?: SetupOptions["progress"],
) {
  const file = join(dir, f.path);
  const part = `${file}.part`;
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  say(`  fetching ${f.path} (${mb(f.bytes)})`);
  const res = await doFetch(f.url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`${f.path}: ${f.url} answered ${res.status}`);
  const h = createHash("sha256");
  const fd = openSync(part, "w", 0o600);
  let done = 0;
  let shown = 0;
  try {
    for await (const chunk of res.body) {
      h.update(chunk);
      writeSync(fd, chunk);
      done += chunk.length;
      if (done > f.bytes) throw new Error(`${f.path}: larger than the expected ${f.bytes} bytes`);
      if (progress && (done - shown > 16e6 || done === f.bytes)) {
        shown = done;
        progress(f.path, done, f.bytes);
      }
    }
    fsyncSync(fd);
  } catch (e) {
    closeSync(fd);
    rmSync(part, { force: true });
    throw e;
  }
  closeSync(fd);
  const sum = h.digest("hex");
  if (done !== f.bytes || sum !== f.sha256) {
    rmSync(part, { force: true });
    throw new Error(
      `${f.path}: the download does not match its checksum (${done} bytes, sha256 ${sum.slice(0, 12)}…; expected ${f.bytes} bytes, ${f.sha256.slice(0, 12)}…). Nothing was kept.`,
    );
  }
  renameSync(part, file);
}

/** The files a language setting still needs fetched (missing, or not at their size). */
export function missingFiles(dataDir: string, language: VoiceLanguage): ModelFile[] {
  const dir = voiceDir(dataDir);
  return filesFor(language).filter((f) => !intact(dir, [f]));
}
