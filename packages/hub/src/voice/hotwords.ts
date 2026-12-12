/**
 * Hot words (#102): words the hub knows (its apps, connections, devices, a few desk words), made
 * likelier for the recognizer through sherpa-onnx's contextual biasing.
 *
 * sherpa-onnx biases a transducer decoded with `modified_beam_search`: each stream gets a list of
 * phrases (`createStream("phrase/phrase")`), a context graph over their token sequences, and every
 * path through the beam that follows one gets a bonus per token (`hotwordsScore`). Both of the
 * hub's recognizers are NeMo transducers (Parakeet TDT v3 and the German FastConformer's
 * transducer half); sherpa-onnx's NeMo beam search decoder (TDT too) takes hot words.
 *
 * A phrase must be given in the model's own tokens: either through a SentencePiece vocabulary
 * (`bpeVocab`, which neither export ships) or **pretokenized**, starting with a word piece
 * (`▁…`) and every piece in `tokens.txt`. This file does the second (`segment`), the way each
 * model's tokenizer splits a word (checked against the models' own output on the test set:
 * `eval/voice/README.md`). Both models write cased text, so the case a word is given in is the
 * case it is biased in; a word is also given lower-cased and capitalised.
 */

/** The word-start marker of SentencePiece pieces. */
export const WORD_START = "▁";

/** The pieces of a model's `tokens.txt` (`<piece> <id>` per line), each with its id. */
export function parseTokens(text: string): Map<string, number> {
  const pieces = new Map<string, number>();
  for (const line of text.split("\n")) {
    const at = line.lastIndexOf(" ");
    const id = Number(line.slice(at + 1));
    if (at > 0 && Number.isInteger(id)) pieces.set(line.slice(0, at), id);
  }
  return pieces;
}

/** How a model's tokenizer splits words: SentencePiece BPE or unigram. */
export type Tokenizer = "bpe" | "unigram";

/**
 * One word as the model's tokenizer splits it, or null when a character is not in its
 * vocabulary. `tokens.txt` has no scores, so both use the order of the pieces:
 *
 * - **bpe** (Parakeet): the pieces are numbered in the order they were merged. From single
 *   characters, the adjacent pair whose joined piece has the lowest id is joined, until none is
 *   in the vocabulary: SentencePiece's own BPE (99.5 % of the words Parakeet wrote on the test set).
 * - **unigram** (the German FastConformer): the pieces are sorted by probability. The split with
 *   the highest product of a Zipf-like probability per piece, 1 / (id + 10), wins (96 % of the
 *   words the German model wrote; fewest pieces gets 79 %).
 */
export function segment(
  word: string,
  pieces: ReadonlyMap<string, number>,
  tokenizer: Tokenizer,
): string[] | null {
  const chars = [...`${WORD_START}${word}`];
  if (chars.some((c) => !pieces.has(c))) return null;
  return tokenizer === "bpe" ? bpe(chars, pieces) : unigram(chars, pieces);
}

function bpe(syms: string[], pieces: ReadonlyMap<string, number>): string[] {
  for (;;) {
    let best = -1;
    let bestId = Infinity;
    for (let i = 0; i + 1 < syms.length; i++) {
      const id = pieces.get(syms[i]! + syms[i + 1]!);
      if (id !== undefined && id < bestId) {
        bestId = id;
        best = i;
      }
    }
    if (best < 0) return syms;
    syms.splice(best, 2, syms[best]! + syms[best + 1]!);
  }
}

function unigram(chars: string[], pieces: ReadonlyMap<string, number>): string[] {
  const n = chars.length;
  // cost[j]: the cheapest split of chars[0..j]; from[j]: where its last piece starts.
  const cost = Array<number>(n + 1).fill(Infinity);
  const from = Array<number>(n + 1).fill(-1);
  cost[0] = 0;
  for (let j = 1; j <= n; j++)
    for (let i = 0; i < j; i++) {
      const id = pieces.get(chars.slice(i, j).join(""));
      if (id === undefined || cost[i] === Infinity) continue;
      const c = cost[i]! + Math.log(id + 10);
      if (c < cost[j]!) {
        cost[j] = c;
        from[j] = i;
      }
    }
  const out: string[] = [];
  for (let j = n; j > 0; j = from[j]!) out.unshift(chars.slice(from[j]!, j).join(""));
  return out;
}

/** The forms a word is biased in: as given, lower-cased, capitalised (no repeats). */
export function caseForms(word: string): string[] {
  const lower = word.toLowerCase();
  const cap = lower.charAt(0).toUpperCase() + lower.slice(1);
  return [...new Set([word, lower, cap])];
}

/** Hot words: at most this many phrases per sentence (each is a few variants). */
export const MAX_HOTWORDS = 60;
/** A phrase longer than this many characters is not a spoken name. */
export const MAX_HOTWORD_CHARS = 32;

/**
 * Words worth biasing from a name: letters (and digits) only, split at hyphens, underscores,
 * dots and case changes ("pomodoro-timer" and "mailCount" → two words each). Null for a name
 * that is no word ("x1", an id like "a3f9").
 */
export function spokenForm(name: string): string | null {
  const words = name
    .replace(/([a-zäöü])([A-ZÄÖÜ])/g, "$1 $2")
    .replace(/[-_.:/]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  if (!words.every((w) => /^\p{L}[\p{L}'’]*$/u.test(w))) return null;
  // A single letter or two is no name to bias ("ok", "a").
  const text = words.join(" ");
  if (text.replace(/\s/g, "").length < 3 || text.length > MAX_HOTWORD_CHARS) return null;
  return text;
}

/**
 * The phrases as sherpa-onnx's per-stream hot words: each phrase in each case form, as pieces
 * of the vocabulary, `/` between them. Phrases it cannot spell are left out.
 */
export function encodeHotwords(
  phrases: readonly string[],
  pieces: ReadonlyMap<string, number>,
  tokenizer: Tokenizer,
): string {
  const lines = new Set<string>();
  for (const phrase of phrases.slice(0, MAX_HOTWORDS)) {
    const words = phrase.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const forms = words.length === 1 ? caseForms(words[0]!) : [phrase, phrase.toLowerCase()];
    for (const form of forms) {
      const segs = form.split(/\s+/).map((w) => segment(w, pieces, tokenizer));
      if (segs.some((s) => s === null)) continue;
      lines.add(segs.flatMap((s) => s!).join(" "));
    }
  }
  return [...lines].join("/");
}

/** Desk words biased always, in both languages. */
export const DESK_WORDS = ["Pomodoro", "Timer", "Reminder", "Erinnerung", "Wetter"] as const;

/** Where the hub's names come from, at each listen. */
export interface HotwordSources {
  /** The apps it runs: their titles, ids and action names. */
  apps?: readonly { id: string; title: string; actions?: readonly string[] }[];
  /** The names of its connections. */
  connections?: readonly string[];
  /** The paired devices' names. */
  devices?: readonly string[];
  /** The person's own list (`voice.json` `hotwords`). */
  user?: readonly string[];
}

/**
 * The phrases to bias for one sentence, most important first (the person's own words, the
 * apps' titles and "<title> App", the desk words, connections, devices, then app ids and
 * action names), each a spoken form (`spokenForm`), no repeats (case aside), at most
 * `MAX_HOTWORDS`.
 */
export function collectHotwords(s: HotwordSources): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (name: string) => {
    const spoken = spokenForm(name);
    if (!spoken || seen.has(spoken.toLowerCase())) return;
    seen.add(spoken.toLowerCase());
    out.push(spoken);
  };
  for (const w of s.user ?? []) add(w);
  for (const a of s.apps ?? []) {
    add(a.title);
    // "Starte meine Pomodoro-App": the title with "App" is what people say.
    if (spokenForm(a.title) && !/\bapp$/i.test(a.title)) add(`${a.title} App`);
  }
  for (const w of DESK_WORDS) add(w);
  for (const c of s.connections ?? []) add(c);
  for (const d of s.devices ?? []) add(d);
  for (const a of s.apps ?? []) {
    add(a.id);
    for (const action of a.actions ?? []) add(action);
  }
  return out.slice(0, MAX_HOTWORDS);
}

/** At most this many app titles in the brain's context line. */
export const CONTEXT_APPS = 12;
/** A title in the context line is a name: at most this many characters and words. */
export const CONTEXT_TITLE_CHARS = 24;
export const CONTEXT_TITLE_WORDS = 3;

/**
 * A title as a name for the context line, or null. App titles are written by whoever composes
 * (the brain, any assistant token), and the line goes to the brain as part of the user's own
 * sentence: only a short name passes (letters, digits, a few joining marks; at most three words),
 * never a phrase that could read as an instruction.
 */
export function contextName(title: string): string | null {
  // Spaces only between the words: a line break or a tab is no name.
  const t = title.trim().replace(/ +/g, " ");
  if (!t || t.length > CONTEXT_TITLE_CHARS) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '’&+.-]*$/u.test(t)) return null;
  return t.split(" ").length <= CONTEXT_TITLE_WORDS ? t : null;
}

/**
 * The line the brain gets after a spoken sentence: that it was spoken (so a misheard word may
 * be a name), and which apps the hub runs (`(spoken; apps: Pomodoro, Reminders)`). A dozen
 * titles at most, each a short name (`contextName`; others are left out); about 10–30 tokens.
 */
export function spokenContext(appTitles: readonly string[]): string {
  const titles = [
    ...new Set(appTitles.map(contextName).filter((t): t is string => t !== null)),
  ].slice(0, CONTEXT_APPS);
  return titles.length ? `(spoken; apps: ${titles.join(", ")})` : "(spoken)";
}
