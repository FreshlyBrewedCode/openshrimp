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

/**
 * The speech-to-text model files (epic #102): fetched once into `<data dir>/voice/` by
 * `openshrimp voice setup`, each checked against its SHA-256, never at install and never
 * silently. Without them the hub says "voice is not set up" and everything else works.
 *
 * - **Parakeet TDT 0.6B v3, int8** (NVIDIA, exported for sherpa-onnx by its authors; CC-BY-4.0:
 *   the attribution goes into the folder as `NOTICE`): 25 European languages, English and German
 *   among them, the language found by itself. ~670 MB on disk, ~1 GB in memory while loaded.
 *   From the exporters' Hugging Face repository at a fixed revision.
 * - **Silero VAD** (MIT), the voice detector in front: ~0.6 MB, from sherpa-onnx's releases.
 *
 * A changed file upstream fails the checksum: setup stops and says so, rather than run
 * something nobody checked.
 */

export interface ModelFile {
  /** Where it goes, under `<data dir>/voice/`. */
  path: string;
  url: string;
  sha256: string;
  bytes: number;
}

const PARAKEET = "parakeet-tdt-0.6b-v3-int8";
const HF =
  "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8";

export const MODEL_FILES: readonly ModelFile[] = [
  {
    path: `${PARAKEET}/encoder.int8.onnx`,
    url: `${HF}/encoder.int8.onnx`,
    sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479",
    bytes: 652_282_294,
  },
  {
    path: `${PARAKEET}/decoder.int8.onnx`,
    url: `${HF}/decoder.int8.onnx`,
    sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
    bytes: 11_845_274,
  },
  {
    path: `${PARAKEET}/joiner.int8.onnx`,
    url: `${HF}/joiner.int8.onnx`,
    sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
    bytes: 6_355_277,
  },
  {
    path: `${PARAKEET}/tokens.txt`,
    url: `${HF}/tokens.txt`,
    sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
    bytes: 93_939,
  },
  {
    path: "silero_vad.onnx",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
    sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
    bytes: 643_854,
  },
];

const NOTICE = `Speech to text for OpenShrimp, fetched by \`openshrimp voice setup\`.

${PARAKEET}/: NVIDIA parakeet-tdt-0.6b-v3 (https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3),
  licensed CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/); converted to ONNX and
  quantised to int8 by the sherpa-onnx project
  (https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8).
silero_vad.onnx: Silero VAD (https://github.com/snakers4/silero-vad), MIT licence.
`;

/** Written after every file was checked: its presence means "set up". */
const READY_FILE = "ready.json";
/** Bump when `MODEL_FILES` changes: an older set-up is then "not set up" until setup runs. */
export const MODEL_VERSION = 1;

export interface VoiceModel {
  dir: string;
  recognizerDir: string;
  vadFile: string;
}

export const voiceDir = (dataDir: string) => join(dataDir, "voice");

export function voiceModel(dataDir: string): VoiceModel {
  const dir = voiceDir(dataDir);
  return { dir, recognizerDir: join(dir, PARAKEET), vadFile: join(dir, "silero_vad.onnx") };
}

export type ModelStatus = { ready: true; model: VoiceModel } | { ready: false; why: string };

/**
 * Whether voice is set up: the marker of a finished setup, and every file there at its size (a
 * cheap check at every start; the checksums were checked when the files came).
 */
export function modelStatus(dataDir: string): ModelStatus {
  const model = voiceModel(dataDir);
  try {
    const ready = JSON.parse(readFileSync(join(model.dir, READY_FILE), "utf8")) as {
      version?: number;
    };
    if (ready.version !== MODEL_VERSION)
      return { ready: false, why: "the model files are from an older setup" };
  } catch {
    return { ready: false, why: "voice is not set up (openshrimp voice setup)" };
  }
  for (const f of MODEL_FILES) {
    const file = join(model.dir, f.path);
    try {
      if (statSync(file).size !== f.bytes) return { ready: false, why: `${f.path} is damaged` };
    } catch {
      return { ready: false, why: `${f.path} is missing` };
    }
  }
  return { ready: true, model };
}

export const totalBytes = (files: readonly ModelFile[] = MODEL_FILES) =>
  files.reduce((n, f) => n + f.bytes, 0);

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

export interface SetupOptions {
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
  const files = opts.files ?? MODEL_FILES;
  const say = opts.say ?? (() => {});
  const doFetch = opts.fetch ?? fetch;
  const model = voiceModel(dataDir);
  mkdirSync(model.dir, { recursive: true, mode: 0o700 });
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
  writeFileSync(
    join(model.dir, READY_FILE),
    `${JSON.stringify({ version: MODEL_VERSION, at: new Date().toISOString() })}\n`,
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
