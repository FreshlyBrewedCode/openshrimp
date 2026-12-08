# Raw results (2026-12-08, host CPU: 6 vCPU, 4 threads; warm runs 0/1/2)

faster-whisper 1.2.1, int8, beam 1, Silero VAD:

```
base   en_60      943–1060 ms  "but reasoning and observing machine that the world has seen, but as a lover."
base   en_140     945–962 ms   "And alternating from week to week between cocaine and ambition, the dr..."
base   de_60      936–971 ms   "Binger ist und weil er 5000 Jahre alt war, vielleicht noch älter."
base   de_140     972–983 ms   "Stein, der in der Krone des Riesen Naturbewusst geleuchtet hatte, wie..."
base   de_200_10s 1109–1131 ms "steigt aus grünen Wäldern auf eine schwindend steile Felsenburg, die ihre steinenden Türme hinaufhebt in das Blau der Lüfte. Das..."
small  en_60      2453–2642 ms "that the world has seen, but as a lover."
small  en_140     2393–2522 ms "from week to week between cocaine and ambition."
small  de_60      2512–2685 ms "Finger ist. Und weil er 5000 Jahre alt war, vielleicht noch älter,"
small  de_140     2584–2626 ms "Stein, der in der Krone des Riesen Naturivus geleuchtet hatte, wie"
small  de_200_10s 3993–4443 ms "steigt aus grünen Wäldern auf eine schwindelnd steile Felsenburg, die ihre steinernen Türme hinaufhebt in das Blau der Lüfte. Das"
```

Parakeet TDT 0.6B v3 int8, sherpa-onnx-node 2.0.3 in Bun 1.3.13 (load 2071 ms, RSS 1.1 GB):

```
en_60      248–256 ms  "but reasoning and observing machine that the world has seen, but as a lover."
en_140     250–322 ms  ""   (starts mid-word; 0.5 s padding: still "")
en_139_7s  474 ms      "His old books, and alternating from week to week between cocaine and ambition, the drowsiness of the drone."
en_300     360 ms      "I think, Watson, that you have put on seven and a half pounds since I saw you."
de_60      219–319 ms  "Finger ist, und weil er fünftausend Jahre alt war, vielleicht noch älter,"
de_140     261–277 ms  "Stein, der in der Krone des Riesen Naturivus geleuchtet hatte, wie"
de_200_10s 665–1181 ms "steigt aus grünen Wäldern auf eine schwindelnd steile Felsenburg, die ihre steinernen Türme hinaufhebt in das Blau der Lüfte. Das"
```

The same clips after an IMA ADPCM round trip (ffmpeg `adpcm_ima_wav`), Parakeet, first run:

```
en_60      248 ms  "but reasoning and observing machine that the world has seen, but as a lover."
en_139_7s  317 ms  "His old books, and alternating from week to week between cocaine and ambition. The drowsiness of the drug"
en_300     251 ms  "I think, Watson, that you have put on seven and a half pounds since I saw you."
de_60      413 ms  "Finger ist. Und weil er 5000 Jahre alt war, vielleicht noch älter,"
de_140     661 ms  "Stein, der in der Krone des Riesen Naturribus geleuchtet hatte, wie ein Schiffe."
de_200_10s 1448 ms "steigt aus grünen Wäldern auf eine schwindelnd steile Felsenburg, die ihre steinernen Türme hinaufhebt in das Blau der Lüfte. Das"
```

Timings vary with the machine's other load (the 10 s clip spread most). Clips: LibriVox
(public domain), "The Adventures of Sherlock Holmes" ch. 1 and "Das Märchen vom Karfunkelstein"
ch. 1, cut at the given second.
