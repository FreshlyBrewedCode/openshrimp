# Speech to text: the German/English comparison

Why the hub's voice has a language setting (`openshrimp voice language`, `src/voice/language.ts`)
and a second of silence after each sentence (`SILENCE_AFTER_S`, `src/voice/worker.ts`). Measured
on 2026-12-10 for epic #102 ("German speech is understood well enough for the gate sentences").
Nothing here runs in the gate: no audio and no model is in the repo, and CI never fetches one.

## The test set (kept outside the repo)

| Part                                  | Clips                   | What                                                                                                                                                                                       | Licence                                                                                                                                                      |
| ------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Common Voice 17.0, German test split  | 110                     | read sentences of 3–9 words, 3–10 s, one clip per speaker (110 speakers), validated (≥ 2 up votes, no down vote)                                                                           | CC0-1.0                                                                                                                                                      |
| Common Voice 17.0, English test split | 55                      | the same rule, 55 speakers                                                                                                                                                                 | CC0-1.0                                                                                                                                                      |
| piper, German                         | 5 voices × 24 sentences | `sentences.json`: the gate sentences and desk commands, English app names inside German sentences                                                                                          | voices: thorsten (CC0), kerstin (CC0), eva_k, ramona, karlsson (see their model cards)                                                                       |
| piper, English                        | 4 voices × 15 sentences | the same commands in English                                                                                                                                                               | lessac (Blizzard licence), amy, alan (not for commercial use), ryan (CC BY-NC-SA 4.0)                                                                        |
| piper, app names                      | 5 × 10 de, 4 × 8 en     | `apps.json`: the hub's names in sentences ("Starte meine Pomodoro-App", "Öffne Mail count", "Wasserzähler")                                                                                | the same voices                                                                                                                                              |
| piper, one word                       | 5 × 8 de, 4 × 8 en      | `words.json`: answers ("Ja", "Nein", "Stopp", "Berlin", "Yes", "No", "Stop", …)                                                                                                            | the same voices                                                                                                                                              |
| no speech                             | 57                      | generated clicks, a tap, noise bursts, a breath, slow and fast typing, the silent room; cuts of three keyboard and two cough recordings; each at the board's speech level and 10 dB louder | generated; Wikimedia Commons "Computer keyboard.ogg", "Laptop keyboard.ogg", "Cough 1.ogg", "Cough 2.ogg" (public domain), "Typing - Model M 1986.ogg" (CC0) |

- **Common Voice** through the Hugging Face datasets-server rows API on the `fixie-ai/common_voice_17_0`
  mirror (ungated parquet of Mozilla's CC0 release), so only the chosen clips are fetched (~30 MB,
  not the 350 MB shards). `common-voice.tsv` lists every clip (file name and sentence; no speaker
  ids). Common Voice's own terms apply: do not try to identify the speakers.
- **piper** (nixpkgs `piper-tts` 1.4.2) with voices from `rhasspy/piper-voices`. Synthetic speech
  is used only as a local test signal, never redistributed. Each clip goes to 16 kHz mono, its
  peak to −26 dBFS with pink room noise at −60 dBFS RMS and 0.4 s of room before and after (the
  board's level at 37.5 dB gain: spike #88). The ramona voice is poor (the low-quality model);
  it stays in, as a stand-in for a hard speaker.
- No recording of a real person beyond Common Voice's public CC0 clips. The user's own voice and
  the board's microphone were **not** tested here (the board's spoken test is spike #88's).

Build it (temp dirs only; delete them afterwards):

```sh
T=$(mktemp -d); mkdir -p $T/cv $T/tts $T/voices
FF="env -u LD_LIBRARY_PATH nix shell nixpkgs#ffmpeg nixpkgs#piper-tts -c"
$FF bun packages/hub/eval/voice/make-set.ts cv de 110 $T/cv
$FF bun packages/hub/eval/voice/make-set.ts cv en 55 $T/cv
$FF bun packages/hub/eval/voice/make-set.ts wav $T/cv
# piper voices: <voice>.onnx and <voice>.onnx.json from huggingface.co/rhasspy/piper-voices into $T/voices
$FF bun packages/hub/eval/voice/make-set.ts piper $T/voices $T/tts
mkdir -p $T/apps $T/words $T/noise $T/noise-src
$FF bun packages/hub/eval/voice/make-set.ts piper $T/voices $T/apps apps.json
$FF bun packages/hub/eval/voice/make-set.ts piper $T/voices $T/words words.json
# the five recordings above, from upload.wikimedia.org, into $T/noise-src
$FF bun packages/hub/eval/voice/make-set.ts wav $T/noise-src
$FF bun packages/hub/eval/voice/make-set.ts noise $T/noise-src $T/noise
```

## Running a set-up

`eval.ts <set-up> <models dir> <out.json> <set dir>…` (in the dev shell, with
`LD_LIBRARY_PATH=$OPENSHRIMP_VOICE_LIBRARY_PATH` for sherpa-onnx). The models dir holds
`parakeet/`, `de-fc/`, `w-tiny/`, `w-small/`, `w-turbo/` and `silero_vad.onnx` (the sherpa-onnx
exports listed in `src/voice/model.ts`, plus `csukuangfj/sherpa-onnx-whisper-{small,turbo}`).
`EVAL_TAIL_S=1` appends the second of silence the hub now adds; `EVAL_EVERY=5` takes every fifth
clip (the slow Whisper runs). `eval.ts rescore <out.json>…` scores saved results again after a
change to `score.ts`. Every clip goes through the hub's VAD trim first (its settings,
`VAD_SETTINGS`; `EVAL_VAD=old` for the ones before the one-word fix).

- **Hot words:** `parakeet-hw`, `de-fc-hw` (beam search with the phrases in `EVAL_HOTWORDS`, `/`
  between them, tokenized as the hub does; `EVAL_HW_SCORE`, `EVAL_BEAM`), `parakeet-beam`,
  `de-fc-beam` (beam search alone). Every row is also scored on `EVAL_NAMES`: names said and
  heard, and names heard but not said (insertions).
- **The voice detector:** `vad.ts <models dir> <out.json> <parakeet|de-fc> <set dir>…` runs the
  `words` and `noise` clips through the hub's pipeline under several detector settings.
- **Latency:** `latency.ts <model dir> <bpe|unigram> <clip.wav>` times greedy, beam and beam with
  hot words on the same cuts, in turns (fair on a busy machine).

**Scoring** (`score.ts`): words lower-cased, punctuation dropped, hyphens split ("Pomodoro-App" is
two words), numbers up to 99 as words ("3" = "drei"), "E-Mail"/"email" and "wieviel"/"wie viel"
the same. A **flip** is a German sentence whose text looks English (more common English words
than German ones), or the other way round. "Short" is five words or fewer.

## Results

This machine: a 6 vCPU VM, 4 recognizer threads, **shared with other agents' builds (load
average 7–11 during the runs)**, so the times are pessimistic; spike #88 and PR #122 measured
Parakeet at 0.25 s for 5 s on a quiet machine. WER = word error rate. Latency: the recognizer
on 3 s and 8 s cuts of German speech, warm, median of 5. RAM: the process's RSS after loading
(after the whole set). Every row except the first has the second of silence after the span.

| Set-up                                                                   | WER de (CV / TTS)  | WER en (CV / TTS)          | Flips, short German | 3 s / 8 s     | RAM                | Disk    | Licence         |
| ------------------------------------------------------------------------ | ------------------ | -------------------------- | ------------------- | ------------- | ------------------ | ------- | --------------- |
| **Parakeet v3, today** (no silence after)                                | 6.3 % / 25.9 %     | 18.3 % / 12.5 %            | 9 / 80              | 0.15 / 0.34 s | 1.10 (1.38) GB     | 671 MB  | CC-BY-4.0       |
| **Parakeet v3 + silence after** (`auto`, built)                          | 7.1 % / 22.0 %     | **10.0 % / 9.1 %**         | 7 / 80              | 0.16 / 0.34 s | 1.10 (1.40) GB     | 671 MB  | CC-BY-4.0       |
| **German FastConformer** (`de`, built)                                   | **5.7 % / 16.3 %** | 70 % / 65 % (German words) | **0 / 80**          | 0.22 / 0.29 s | **0.29 (0.53) GB** | 137 MB  | CC-BY-4.0       |
| **Whisper tiny decides, then German model or Parakeet** (`de,en`, built) | 6.2 % / 19.5 %     | 10.0 % / 9.1 %             | 4 / 80              | 0.26 / 0.31 s | 1.20 (1.66) GB     | 911 MB  | CC-BY-4.0 + MIT |
| Whisper small decides, then the same                                     | 4.9 % / 19.3 %     | 10.0 % / 9.1 %             | 4 / 80              | 0.55 / 0.79 s | 1.68 (2.26) GB     | 1.18 GB | CC-BY-4.0 + MIT |
| Whisper large-v3-turbo int8, `de` (every 5th clip)                       | 10.3 % / 31.1 %    | 22.4 % / 39.0 %            | 0 / 17              | 1.9 / 2.8 s   | 1.71 GB            | 1.04 GB | MIT             |
| Whisper large-v3-turbo int8, `en` (every 5th)                            | 39.7 % / 55.5 %    | 22.4 % / 25.4 %            | 4 / 17              | 1.5 / 2.9 s   | 1.68 GB            | 1.04 GB | MIT             |
| Whisper large-v3-turbo int8, auto (every 5th)                            | 11.5 % / 31.9 %    | 22.4 % / 25.4 %            | 2 / 17              | 1.5 / 2.9 s   | 1.70 GB            | 1.04 GB | MIT             |
| Whisper small int8, `de` (every 2nd)                                     | 13.1 % / 22.0 %    | 93 % / 71 %                | 1 / 34              | 1.0 / 1.9 s   | 0.85 GB            | 375 MB  | MIT             |
| Whisper small int8, auto (every 5th)                                     | 30.1 % / 28.6 %    | 23.9 % / 5.1 %             | 1 / 17              | 1.7 / 1.6 s   | 0.81 GB            | 375 MB  | MIT             |

On the same every-fifth subset Parakeet + silence scores 9.0 % / 23.5 % (de) and 20.9 % / 10.2 % (en),
so Whisper turbo is worse on German than Parakeet as well as five to ten times slower.

**The gate sentences** (piper, 5 German voices each; exact / 5): "Erinnere mich später an den
Zahnarzt" Parakeet 3, German model 4; "… an die Wäsche" 4 → 5; "Starte meine Pomodoro-App" 0 → 0
(both hear "Pomodoro ab"/"Podoro"; English app names are the hardest part); "Wie wird das Wetter
morgen?" 2 → 3; "Wie spät ist es?" 3 → 4; "Was ist die Hauptstadt von Frankreich?" 4 → 4. WER on
these six: Parakeet 21.3 %, German model 14.2 %, `de,en` 16.8 %.

**What else was tried:**

- **Empty transcripts.** The current pipeline returned nothing for 16 of 345 clips. 4 are the
  one-word "Stopp." that the VAD does not take as speech; the other 12 had speech that the trim
  ended too close to: with a second of zeros after the span Parakeet hears them ("Start my
  Pomodoro app.", "Wie spät ist es?", "The owner of the dwelling was not amused."). That is the
  biggest single lever measured, and it costs ~10 ms. Raising the margin with room noise
  instead does not do it; it needs silence.
- **A lever on Parakeet's language:** there is none. Parakeet TDT v3 has no language token or
  prompt (the model card: the language is found from the audio), and sherpa-onnx exposes none.
  Beam search did not help (PR #122). Canary 180M with the language given was worse (PR #122).
- **Language detection without a second model:** the German model's mean token log-probability
  tells German from English for only 81 % of the clips. Whisper tiny gets 94 % of the German and
  90 % of the English ones right if "not English" counts as German, but names a third language
  for about 8 % of all clips; the built rule sends those to Parakeet, which finds the language
  itself.
- **Hot words:** built for the German model; see the next section.
- **Not tried:** faster-whisper and whisper.cpp (another runtime: Python or a native binary in
  the Nix closure and the systemd unit, and Whisper's quality here was the problem, not only its
  speed); Canary 1B v2 (only community ONNX exports, not sherpa-onnx's; ~1 B parameters, likely
  too slow for 1 s on 6 vCPUs given the turbo numbers; not measured); Moonshine (no German model from its authors;
  community fine-tunes at 36 % WER).

## Hot words and one-word answers (#102, later the same day)

Same machine, **load average 12–24** (other agents' builds): every time below is pessimistic,
and only the interleaved latency (`latency.ts`) compares set-ups fairly. Every row has the
second of silence after.

### What sherpa-onnx supports (v2.0.3, the pinned addon; checked against v2.0.4's source)

- **Contextual biasing** is for transducers decoded with `modified_beam_search`: per stream
  (`createStream("a/b")`) or a hot-words file, a context graph over the phrases' token sequences,
  a bonus per matched token (`hotwordsScore`, or `:3.0` per phrase). The NeMo transducer decoder
  (`offline-transducer-modified-beam-search-nemo-decoder`) supports it, TDT included, so both
  of the hub's recognizers can take hot words (the German model's export is its transducer half;
  its CTC half is not used). Greedy search ignores them.
- **Tokenisation:** a phrase is either encoded with a SentencePiece vocabulary (`bpeVocab` +
  `modelingUnit`; neither export ships one) or given **pretokenized**: starting with a `▁` piece,
  every piece in `tokens.txt`. The hub does the latter (`src/voice/hotwords.ts`): Parakeet's
  tokenizer is SentencePiece **BPE** (its `tokenizer.json` on NVIDIA's model page has the merges),
  and the ids in `tokens.txt` are the merge order, so joining the lowest-id pair first is its
  own BPE: 607 of 610 words Parakeet wrote on Common Voice split the same way (the 3 others:
  words it spelt oddly). The German model's is a SentencePiece **unigram** model (1024 pieces,
  ordered by probability): the split maximising a Zipf-like 1/(id + 10) per piece matches 735
  of 769 words it wrote (fewest pieces: 609; BPE order: 385). Both models write cased text, so
  each word is biased as given, lower-cased and capitalised; `▁` marks a word start.
- **Cost:** with any hot word at all, beam search takes about twice as long again (one word or
  thirty-two cost the same): 8 s of German speech, interleaved, greedy 0.23–0.33 s, beam 4
  paths 0.45–0.52 s, beam 4 with hot words 1.2–1.3 s; beam 2: 0.31–0.38 s, with hot words 0.60–0.65 s.
  3 s: greedy 0.09–0.14 s, beam 2 with hot words 0.27 s, beam 4 with hot words 0.38–0.45 s.
  **Later, on a quieter machine (load 4–6):** 3 s greedy 0.06 s, beam 2 0.09 s, beam 2 with hot
  words 0.14 s, beam 4 with hot words 0.32 s; 8 s greedy 0.14 s, beam 2 0.19 s, beam 2 with hot
  words 0.39 s, beam 4 with hot words 0.50 s.

### Results

Hot words as the hub would collect them for the test (`EVAL_HOTWORDS`): Pomodoro, Timer,
Reminder, Erinnerung, Wetter, "Pomodoro App", Reminders, "Reminders App", "Mail count", "Mail
count App", Wasserzähler, "Wasserzähler App", Spotify, desk. **Names** counts Pomodoro App,
Pomodoro, Timer, Erinnerungen, Reminders, Mail count, Wasserzähler, Spotify in the piper
commands and app sentences (142 in all); **made up** counts those names in the text that were not
said (Common Voice / the piper sets).

| Set-up                                         | WER de (CV / TTS / apps) | WER en (CV / TTS / apps) | Names        | Made up |
| ---------------------------------------------- | ------------------------ | ------------------------ | ------------ | ------- |
| German model, greedy (today's `de`)            | 5.7 / 19.0 / 24.9 %      | (English as German)      | 43 / 142     | 0 / 0   |
| German, beam 4                                 | 5.4 / 18.5 / 25.3 %      |                          | 43 / 142     | 0 / 0   |
| German, beam 4, hot words, bonus 1.5           | 5.4 / 17.1 / 21.8 %      |                          | 59 / 142     | 0 / 0   |
| German, beam 4, hot words, bonus 3             | 5.4 / 15.8 / 20.9 %      |                          | 77 / 142     | 0 / 1   |
| **German, beam 2, hot words, bonus 3** (built) | **5.5 / 17.3 / 23.6 %**  |                          | **67 / 142** | 0 / 2   |
| Parakeet, greedy (today's `auto`)              | 7.1 / 23.0 / 36.9 %      | 10.0 / 7.1 / 21.4 %      | 59 / 142     | 0 / 0   |
| Parakeet, beam 4                               | 6.5 / 21.3 / 36.0 %      | **12.2** / 7.4 / 20.7 %  | 59 / 142     | 0 / 0   |
| Parakeet, beam 4, hot words, bonus 1.5         | 6.5 / 20.5 / 32.4 %      | **12.2** / 6.8 / 17.1 %  | 86 / 142     | 0 / 0   |
| Parakeet, beam 4, hot words, bonus 3           | 6.5 / 26.6 / 35.6 %      | 21.4 / 14.9 / 13.6 %     | 93 / 142     | 22 / 44 |
| Parakeet, beam 2, hot words, bonus 1.5         | 7.1 / 20.3 / 32.0 %      | **11.7** / 6.1 / 17.1 %  | 79 / 142     | 0 / 0   |

- **Built for the German model** (`de`, and German sentences under `de,en`): beam 2, bonus 3.
  Ordinary German sentences get slightly better, never worse in sum; names 43 → 67 ("Timer"
  19 → 28 of 32, "Pomodoro" 8 → 20 of 41, "Wasserzähler" 6 → 8 of 14). The two names it made up
  are "tomorrow" → "timer" in English sentences given to the German model (which `de,en` sends
  to Parakeet). Beam 4 hears 10 more names but doubles the cost again.
- **Not built for Parakeet:** beam search itself drops words from ordinary English sentences
  ("That's not Carson Sphinx." → nothing, "At the hospital, I met …" → "I met …"), with or
  without hot words, beam 2 or 4: English Common Voice 10.0 → 11.7–12.2 %. Hot words at 1.5
  add no made-up names on top; at 3 they make up names everywhere.
- **"Pomodoro-App" stays unheard at the recognizer:** 0 of 32 with the German model in every
  set-up, 3 → 9 of 32 with Parakeet. The piper voices say "App" like "ab", and "Pomodoro ab"
  stays the likelier German. So a spoken sentence carries a **context line** for the brain:
  `(spoken; apps: Pomodoro, Reminders)` after the transcript (~10–20 tokens; ~7 for the one
  built-in app, by the usual four characters per token; a dozen titles at most), and one
  sentence in the brain's instructions says what it means. Typed sentences never get it
  (tested with the fake brain: `voice.test.ts`).

### One-word answers: the voice detector

`vad.ts` on the one-word set (piper, 40 German and 32 English words at the board's level) and the
no-speech set (57 clips). **Detector:** the clip had a span of speech. **Text:** a non-empty
transcript (what the hub sends to the brain). Noise "text" is a false accept.

| Detector settings                                      | German words: detector / text (German model, Parakeet) | English words: detector / text (Parakeet) | No speech: detector / text (German model, Parakeet) |
| ------------------------------------------------------ | ------------------------------------------------------ | ----------------------------------------- | --------------------------------------------------- |
| before: threshold 0.5, 0.25 s                          | 29 / 28, 22 of 40                                      | 31 / 28 of 32                             | 12 / 3, 0 of 57                                     |
| 0.5, 0.1 s                                             | 37 / 33, 27                                            | 32 / 29                                   | 15 / 2, 0                                           |
| 0.5, 0.15 s                                            | 35 / 31, 26                                            | 32 / 30                                   | 14 / 1, 0                                           |
| 0.4, 0.1 s                                             | 39 / 35, 29                                            | 32 / 29                                   | 16 / 2, 0                                           |
| 0.4, 0.15 s                                            | 38 / 35, 29                                            | 32 / 30                                   | 15 / 1, 0                                           |
| 0.6, 0.1 s                                             | 33 / 31, 24                                            | 32 / 30                                   | 15 / 2, 0                                           |
| 0.5, 0.05 s                                            | 38 / 34, 25                                            | 32 / 30                                   | 17 / 3, 0                                           |
| **built: before, then 0.4, 0.15 s when it found none** | **38 / 35, 30**                                        | **32 / 29**                               | **15 / 3, 0**                                       |

- Typing (slow, fast, three real keyboards), clicks, a tap, a 100 ms burst and the silent room
  never reach the recognizer under any setting. What does: the coughs (both recordings, every
  setting) and, at the lower settings, the 300 ms noise burst and the breath. Only the coughs ever became text,
  and only with the German model ("Töte."), as often as before.
- **Why two passes:** with 0.4 / 0.15 s as the only setting, a sentence's span starts a few ms
  earlier, and Parakeet's text changes with it, for better and worse (43 of 247 clips changed;
  German Common Voice 7.1 → 6.7 %, English 10.0 → 11.9 %). The second pass runs only when the
  first found nothing, so every sentence the hub heard before keeps exactly its span and text.
- The German words still lost: three of the eva_k voice (x_low quality), a "Stopp" by ramona
  and a "Nein" by kerstin (the German model; two of them never reach it).
- The device's own 8 s timeout (no speech by its level threshold) is unchanged: this is only the
  hub's decision after the press.
