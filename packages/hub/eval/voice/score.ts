/**
 * Scoring for the speech-to-text comparison (eval.ts): text normalisation, word error rate and
 * whether a German sentence came out as English (a "flip") or the other way round.
 */

const ONES = {
  de: "null eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn".split(
    " ",
  ),
  en: "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  ),
};
const TENS = {
  de: [
    "",
    "",
    "zwanzig",
    "dreißig",
    "vierzig",
    "fünfzig",
    "sechzig",
    "siebzig",
    "achtzig",
    "neunzig",
  ],
  en: ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"],
};

/** 0–99 as words ("21" → "einundzwanzig" / "twenty one"); larger numbers stay digits. */
export function numberWords(n: number, lang: "de" | "en"): string {
  if (!Number.isInteger(n) || n < 0 || n > 99) return String(n);
  if (n < 20) return ONES[lang][n]!;
  const t = TENS[lang][Math.floor(n / 10)]!;
  const o = n % 10;
  if (o === 0) return t;
  return lang === "de" ? `${o === 1 ? "ein" : ONES.de[o]}und${t}` : `${t} ${ONES.en[o]}`;
}

/** Lower case, no punctuation, hyphens as spaces, small numbers as words. */
export function normalize(text: string, lang: "de" | "en"): string[] {
  const t = text
    .toLowerCase()
    .replace(/e-mail/g, "email")
    .replace(/\b(\d{1,2})\b/g, (_, d: string) => numberWords(Number(d), lang))
    .replace(/[-–—/]/g, " ")
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/'/g, "")
    .replace(/\be mail\b/g, "email")
    .replace(/\bwieviel\b/g, "wie viel")
    .replace(new RegExp(`\\b(${ONES.de.join("|")})mal\\b`, "g"), "$1 mal");
  return t.split(/\s+/).filter(Boolean);
}

/** Word edit distance (substitutions, insertions, deletions). */
export function editDistance(ref: string[], hyp: string[]): number {
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const cur = [i];
    for (let j = 1; j <= hyp.length; j++)
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1),
      );
    prev = cur;
  }
  return prev[hyp.length]!;
}

const DE_WORDS = new Set(
  "der die das den dem des ein eine einen einem einer ist und ich mich mir du wie was wird es nicht mit an auf für in im um zu von bei ja nein meine mein meinen sie er wir ihr hat habe haben schon noch auch aber oder morgen heute später starte stell zeig öffne schließe schreib erinnere wetter uhr".split(
    " ",
  ),
);
const EN_WORDS = new Set(
  "the a an is and i me my you how what will it not with on for in at to of by yes no she he we they has have had already also but or tomorrow today later start set show open close write remind weather time do does did be up".split(
    " ",
  ),
);

/** Which of the two languages the words look like (by common words); null when unclear. */
export function looksLike(words: string[]): "de" | "en" | null {
  let de = 0;
  let en = 0;
  for (const w of words) {
    if (DE_WORDS.has(w)) de++;
    if (EN_WORDS.has(w)) en++;
  }
  if (de === en) return null;
  return de > en ? "de" : "en";
}

/** The hypothesis came out in the other language than the reference. */
export function flipped(refLang: "de" | "en", hyp: string[]): boolean {
  const l = looksLike(hyp);
  return l !== null && l !== refLang;
}
