# Speech to text: the German/English comparison

Why the hub's voice has a language setting (`openshrimp voice language`, `src/voice/language.ts`)
and a second of silence after each sentence (`SILENCE_AFTER_S`, `src/voice/worker.ts`). Measured
on 2026-12-10 for epic #102 ("German speech is understood well enough for the gate sentences").
Nothing here runs in the gate: no audio and no model is in the repo, and CI never fetches one.

## The test set (kept outside the repo)

| Part                                  | Clips                   | What                                                                                                             | Licence                                                                                |
| ------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Common Voice 17.0, German test split  | 110                     | read sentences of 3–9 words, 3–10 s, one clip per speaker (110 speakers), validated (≥ 2 up votes, no down vote) | CC0-1.0                                                                                |
| Common Voice 17.0, English test split | 55                      | the same rule, 55 speakers                                                                                       | CC0-1.0                                                                                |
| piper, German                         | 5 voices × 24 sentences | `sentences.json`: the gate sentences and desk commands, English app names inside German sentences                | voices: thorsten (CC0), kerstin (CC0), eva_k, ramona, karlsson (see their model cards) |
| piper, English                        | 4 voices × 15 sentences | the same commands in English                                                                                     | lessac (Blizzard licence), amy, alan (not for commercial use), ryan (CC BY-NC-SA 4.0)  |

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
```

## Running a set-up

`eval.ts <set-up> <models dir> <out.json> <set dir>…` (in the dev shell, with
`LD_LIBRARY_PATH=$OPENSHRIMP_VOICE_LIBRARY_PATH` for sherpa-onnx). The models dir holds
`parakeet/`, `de-fc/`, `w-tiny/`, `w-small/`, `w-turbo/` and `silero_vad.onnx` (the sherpa-onnx
exports listed in `src/voice/model.ts`, plus `csukuangfj/sherpa-onnx-whisper-{small,turbo}`).
`EVAL_TAIL_S=1` appends the second of silence the hub now adds; `EVAL_EVERY=5` takes every fifth
clip (the slow Whisper runs). `eval.ts rescore <out.json>…` scores saved results again after a
change to `score.ts`. Every clip goes through the hub's VAD trim first.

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
- **Hot words** (sherpa-onnx `createStream(hotwords)` with `modified_beam_search` on the German
  model, an approximate tokenisation of "Pomodoro App/Timer/Spotify/Claude"): "Time" → "Timer"
  twice, "potifie" → "Spotify", "Pomodoro ab" stays, one "Podoro" became "Punktore". A real
  lever, not yet built: it needs the model's SentencePiece tokenisation, tuning and a run over
  the whole set.
- **Not tried:** faster-whisper and whisper.cpp (another runtime: Python or a native binary in
  the Nix closure and the systemd unit, and Whisper's quality here was the problem, not only its
  speed); Canary 1B v2 (only community ONNX exports, not sherpa-onnx's; ~1 B parameters, likely
  too slow for 1 s on 6 vCPUs given the turbo numbers; not measured); Moonshine (no German model from its authors;
  community fine-tunes at 36 % WER).
