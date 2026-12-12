import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * Which language the person speaks to the device (#102): `<config dir>/voice.json`, written by
 * `openshrimp voice language …`, read by the hub at start (like `brain.json`).
 *
 *   { "language": "auto" }          Parakeet finds the language itself, per sentence (the default:
 *                                   25 European languages; short German sentences can come out
 *                                   as English words)
 *   { "language": ["de"] }          German only: NVIDIA's German FastConformer (better German,
 *                                   no flips, a third of the memory; English comes out as German)
 *   { "language": ["en"] }          English only: Parakeet
 *   { "language": ["de", "en"] }    both: a small language detector (Whisper tiny) decides
 *                                   between the two per sentence, then the German model or
 *                                   Parakeet hears it; when it hears neither, Parakeet decides
 *
 * An optional `"hotwords": ["Wasserzähler", "Mail count"]` adds the person's own words to the
 * names the recognizer is biased to (hotwords.ts): at most 50, each a word or two.
 *
 * The measurements behind it: `packages/hub/eval/voice/README.md`.
 */

export const VOICE_FILE = "voice.json";
export const SPOKEN_LANGUAGES = ["de", "en"] as const;
export type SpokenLanguage = (typeof SPOKEN_LANGUAGES)[number];
/** `auto`, or the languages to choose between (one or two, no repeats). */
export type VoiceLanguage = "auto" | SpokenLanguage[];

const Language = z.union([
  z.literal("auto"),
  z
    .array(z.enum(SPOKEN_LANGUAGES))
    .min(1)
    .max(SPOKEN_LANGUAGES.length)
    .refine((l) => new Set(l).size === l.length, "a language twice"),
]);
/** The person's own hot words, at most this many. */
export const MAX_USER_HOTWORDS = 50;
const VoiceFile = z.strictObject({
  language: Language,
  hotwords: z.array(z.string().trim().min(1).max(32)).max(MAX_USER_HOTWORDS).optional(),
});

export const DEFAULT_VOICE_LANGUAGE: VoiceLanguage = "auto";

/** `auto`, `de`, `en`, `de,en` (or `de en`, `de+en`) to a setting; null for anything else. */
export function parseLanguage(raw: string): VoiceLanguage | null {
  const t = raw.trim().toLowerCase();
  if (t === "auto") return "auto";
  const parts = t.split(/[\s,+]+/).filter(Boolean);
  const r = Language.safeParse(parts);
  return r.success ? r.data : null;
}

/** The setting as the CLI writes it: `auto`, `de`, `de,en`. */
export const formatLanguage = (l: VoiceLanguage) => (l === "auto" ? "auto" : l.join(","));

export type LoadedVoiceConfig =
  | { ok: true; file: string; exists: boolean; language: VoiceLanguage; hotwords: string[] }
  | { ok: false; file: string; error: string; language: VoiceLanguage; hotwords: string[] };

/**
 * The setting from the config dir. Never throws: no file is the default; a bad file is
 * `ok: false` with the default language (voice still works, the hub says why).
 */
export function loadVoiceConfig(configDir: string): LoadedVoiceConfig {
  const file = join(configDir, VOICE_FILE);
  if (!existsSync(file))
    return { ok: true, file, exists: false, language: DEFAULT_VOICE_LANGUAGE, hotwords: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return {
      ok: false,
      file,
      error: `${VOICE_FILE} is not JSON: ${(e as Error).message}`,
      language: DEFAULT_VOICE_LANGUAGE,
      hotwords: [],
    };
  }
  const r = VoiceFile.safeParse(raw);
  if (!r.success)
    return {
      ok: false,
      file,
      error: `${VOICE_FILE}: ${r.error.issues.map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`).join("; ")}`,
      language: DEFAULT_VOICE_LANGUAGE,
      hotwords: [],
    };
  return {
    ok: true,
    file,
    exists: true,
    language: r.data.language,
    hotwords: r.data.hotwords ?? [],
  };
}

/** Write the setting (atomic, 0600); the person's hot words in the file stay. */
export function saveVoiceConfig(configDir: string, language: VoiceLanguage) {
  const before = loadVoiceConfig(configDir);
  const hotwords = before.ok && before.hotwords.length ? { hotwords: before.hotwords } : {};
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const file = join(configDir, VOICE_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ language, ...hotwords }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** Which recognizer hears a sentence. */
export type Recognizer = "parakeet" | "german";

/**
 * The recognizer for a sentence, by the setting and (for two languages) what the language
 * detector heard: German goes to the German model, everything else to Parakeet (which finds
 * the language itself, so a sentence the detector got wrong still has a chance).
 */
export function pickRecognizer(language: VoiceLanguage, detected: string | null): Recognizer {
  if (language === "auto") return "parakeet";
  if (language.length === 1) return language[0] === "de" ? "german" : "parakeet";
  return detected === "de" && language.includes("de") ? "german" : "parakeet";
}

/** The setting needs the language detector (two languages to choose between). */
export const needsDetector = (l: VoiceLanguage) => l !== "auto" && l.length > 1;
/** The recognizers the setting can use. */
export function recognizersFor(l: VoiceLanguage): Recognizer[] {
  if (l === "auto") return ["parakeet"];
  const r: Recognizer[] = [];
  if (l.includes("de")) r.push("german");
  if (l.includes("en") || l.length > 1) r.push("parakeet");
  return r;
}

/** For people: "German and English (a detector chooses per sentence)". */
export function describeLanguage(l: VoiceLanguage): string {
  const name = { de: "German", en: "English" } as const;
  if (l === "auto") return "auto (Parakeet finds the language per sentence)";
  if (l.length === 1) return `${name[l[0]!]} only`;
  return `${l.map((x) => name[x]).join(" and ")} (a detector chooses per sentence)`;
}
