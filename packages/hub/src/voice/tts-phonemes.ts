/**
 * Text to the phonemes a Piper voice reads (tts.ts). sherpa-onnx 2.x has no espeak-ng inside any
 * more: handed plain text, a Piper voice fails (and takes the process down), so the phonemes come
 * from the `espeak-ng` program, the one these voices were trained with. It runs as a program of
 * its own, found on the PATH or at `OPENSHRIMP_ESPEAK`; the hub neither ships nor links it.
 *
 * The text goes in on stdin, never in the arguments (other users can read those) nor in an error.
 */

/** Codepoints per sentence, as sherpa-onnx's `phonemeCodepoints` takes them. */
export type Phonemes = number[][];

/** One espeak-ng run (a clause) that takes longer has failed. */
const ESPEAK_TIMEOUT_MS = 5_000;
/** Clauses phonemized at a time. */
const PARALLEL = 4;
/** A clause longer than this is cut at a space, so that no single generation grows large. */
export const CLAUSE_MAX = 240;
/** A sentence is closed at the next clause once it has this many phonemes. */
const SENTENCE_PHONEMES = 300;

export function findEspeak(env: Record<string, string | undefined> = process.env): string | null {
  const name = env.OPENSHRIMP_ESPEAK || "espeak-ng";
  return Bun.which(name, { PATH: env.PATH ?? "" });
}

export interface Clause {
  text: string;
  /** The mark that ends it, as the voices know it. */
  mark: "." | "!" | "?" | "," | ";" | ":";
}

/** Abbreviations whose dot ends no sentence, even before a capital. */
const ABBREVIATIONS = new Set(["dr", "prof", "mr", "mrs", "ms", "st", "nr", "bzw", "ca", "vs"]);

/** The dot after `before` is part of the word (an abbreviation, a German ordinal: "3. März"). */
function dotInWord(before: string, after: string, german: boolean): boolean {
  if (/^\s+\p{Ll}/u.test(after)) return true;
  if (!/^\s+[\p{L}\d]/u.test(after)) return false;
  const word = /[\p{L}\d]+$/u.exec(before)?.[0] ?? "";
  if (/^\d+$/.test(word)) return german && word.length <= 2;
  return /^\p{L}$/u.test(word) || ABBREVIATIONS.has(word.toLowerCase());
}

/**
 * The text as clauses with their marks. espeak-ng drops the marks, and the voices need them for
 * pauses and tone, so each clause is phonemized alone and its mark is put back.
 */
export function clauses(text: string, german: boolean): Clause[] {
  const out: Clause[] = [];
  const add = (raw: string, mark: Clause["mark"]) => {
    let t = raw.replace(/\s+/g, " ").trim();
    while (t.length > CLAUSE_MAX) {
      const space = t.lastIndexOf(" ", CLAUSE_MAX);
      const at = space > 0 ? space : CLAUSE_MAX;
      out.push({ text: t.slice(0, at), mark: "," });
      t = t.slice(at).trim();
    }
    if (/[\p{L}\p{N}\p{S}]/u.test(t)) out.push({ text: t, mark });
  };
  // Marks before a space (3.5 and 12:30 stay whole), a dash between spaces, a line's end.
  const ends = /([.!?…,;:]+)["'”“’»)\]]*(?=\s|$)|\s[-–—]+(?=\s)|\n+/gu;
  let from = 0;
  for (const m of text.matchAll(ends)) {
    const end = m.index + m[0].length;
    const marks = m[1] ?? "";
    if (marks === "." && dotInWord(text.slice(from, m.index), text.slice(end), german)) continue;
    const mark = marks.includes("?")
      ? "?"
      : marks.includes("!")
        ? "!"
        : /[.…]/.test(marks) || m[0].startsWith("\n")
          ? "."
          : marks.includes(";")
            ? ";"
            : marks.includes(":")
              ? ":"
              : ",";
    add(text.slice(from, m.index), mark);
    from = end;
  }
  add(text.slice(from), ".");
  return out;
}

/** espeak-ng's output as the voices spell it: one line, no language marks ("(en)…(de)"), NFD. */
export const cleanIpa = (ipa: string) =>
  ipa
    .replace(/\([a-z][a-z0-9-]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .normalize("NFD");

async function espeak(program: string, language: string, text: string): Promise<string> {
  const child = Bun.spawn([program, "-q", "--ipa", "-v", language, "--stdin"], {
    // "[[…]]" would be read as phoneme names.
    stdin: new TextEncoder().encode(`${text.replaceAll("[[", "[")}\n`),
    stdout: "pipe",
    stderr: "ignore",
    timeout: ESPEAK_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  const ipa = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error("espeak-ng failed");
  return cleanIpa(ipa);
}

/** The text's sentences as phonemes; empty when nothing in it can be spoken. */
export async function phonemize(
  program: string,
  language: string,
  text: string,
): Promise<Phonemes> {
  const parts = clauses(text, language === "de");
  const ipa: string[] = Array.from({ length: parts.length }, () => "");
  let next = 0;
  const run = async () => {
    while (next < parts.length) {
      const i = next++;
      ipa[i] = await espeak(program, language, parts[i]!.text);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, run));

  const sentences: Phonemes = [];
  let sentence = "";
  const close = () => {
    if (sentence) sentences.push([...sentence].map((c) => c.codePointAt(0)!));
    sentence = "";
  };
  parts.forEach(({ mark }, i) => {
    if (!ipa[i]) return;
    sentence += `${sentence ? " " : ""}${ipa[i]}${mark}`;
    if (".!?".includes(mark) || sentence.length > SENTENCE_PHONEMES) close();
  });
  close();
  return sentences;
}
