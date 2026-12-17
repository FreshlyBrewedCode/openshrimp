# Spike #295: results (2026-12-17)

6 vCPU VM, 3 threads, nice 15, other work running at times. Built and run as in the file headers of make.ts and bench.ts; clips and models in a temp dir, deleted afterwards. Synthetic speech (piper) flatters every number. The wait is from the end of the clip (the press, 0.4 s after the speech) to the text.

## Synthetic (piper, 2 voices × de/en, pauses and none, quiet and noisy): word errors % | wait after the press s (median / max) | CPU s per s of audio | peak GB

| length | one                                    | vad                                 | win                                 | kroko                               | nemo                                |
| ------ | -------------------------------------- | ----------------------------------- | ----------------------------------- | ----------------------------------- | ----------------------------------- |
| 10 s   | 5.5 % · 0.8 / 1.1 s · 0.16 · 1.8 GB    | 5.5 % · 0.7 / 1.0 s · 0.16 · 1.9 GB | 5.5 % · 0.8 / 1.1 s · 0.17 · 1.8 GB | 4.1 % · 0.1 / 0.1 s · 0.16 · 0.6 GB | 7.6 % · 0.3 / 1.1 s · 0.76 · 1.3 GB |
| 25 s   | 5.1 % · 1.7 / 2.3 s · 0.15 · 2.4 GB    | 5.3 % · 0.4 / 1.0 s · 0.14 · 2.3 GB | 4.6 % · 1.7 / 2.1 s · 0.15 · 2.7 GB | 2.8 % · 0.0 / 0.1 s · 0.13 · 0.7 GB | 6.6 % · 0.2 / 0.3 s · 0.69 · 1.4 GB |
| 45 s   | 5.6 % · 3.4 / 6.0 s · 0.18 · 2.8 GB    | 5.5 % · 0.3 / 0.9 s · 0.13 · 2.5 GB | 5.1 % · 1.5 / 2.7 s · 0.15 · 2.7 GB | 3.6 % · 0.0 / 0.1 s · 0.13 · 0.8 GB | 6.7 % · 0.3 / 0.4 s · 0.71 · 1.6 GB |
| 90 s   | 4.4 % · 7.3 / 9.3 s · 0.19 · 3.9 GB    | 5.7 % · 0.4 / 0.9 s · 0.12 · 2.8 GB | 4.6 % · 1.2 / 2.8 s · 0.16 · 2.7 GB | 2.7 % · 0.1 / 0.1 s · 0.13 · 0.8 GB | 6.3 % · 0.2 / 0.3 s · 0.69 · 1.7 GB |
| 180 s  | 4.4 % · 26.8 / 309.6 s · 0.27 · 5.2 GB | 4.9 % · 0.4 / 1.1 s · 0.14 · 2.9 GB | 4.3 % · 1.4 / 3.5 s · 0.16 · 2.7 GB | 3.1 % · 0.1 / 0.1 s · 0.13 · 0.9 GB | 5.4 % · 0.3 / 0.4 s · 0.70 · 1.7 GB |

## Word errors % by condition (all lengths)

| condition                        | one  | vad  | win  | kroko | nemo |
| -------------------------------- | ---- | ---- | ---- | ----- | ---- |
| de, pauses, quiet                | 4.9  | 5.5  | 4.4  | 1.9   | 6.9  |
| de, no pauses, quiet             | 4.3  | 5.7  | 5.4  | 2.6   | 6.7  |
| de, pauses, noisy                | 12.0 | 14.7 | 10.2 | 5.7   | 13.3 |
| de, no pauses, noisy             | 11.8 | 11.2 | 10.0 | 5.1   | 12.9 |
| en, pauses, quiet                | 1.7  | 1.8  | 1.4  | 1.7   | 2.4  |
| en, no pauses, quiet             | 1.7  | 2.2  | 2.3  | 2.5   | 2.4  |
| en, pauses, noisy                | 1.6  | 1.8  | 2.3  | 2.3   | 3.2  |
| en, no pauses, noisy             | 1.9  | 2.3  | 2.3  | 3.2   | 3.2  |
| human de (MLS, LibriVox)         | 7.5  | 5.4  | 6.6  | 15.9  | 24.2 |
| human en (LibriSpeech, LibriVox) | 3.4  | 4.0  | 8.6  | 6.5   | 4.4  |

## Human readings: wait after the press s (median / max) by length

| length | one               | vad               | win               | kroko              | nemo               |
| ------ | ----------------- | ----------------- | ----------------- | ------------------ | ------------------ |
| 10 s   | 4.3 % · 1.0 / 1.7 | 3.7 % · 0.6 / 0.8 | 4.3 % · 1.1 / 1.8 | 26.1 % · 0.1 / 0.1 | 18.0 % · 0.3 / 0.3 |
| 25 s   | 5.3 % · 2.2 / 2.4 | 6.0 % · 0.3 / 0.6 | 5.3 % · 2.1 / 2.1 | 16.3 % · 0.1 / 0.1 | 12.4 % · 0.3 / 0.3 |
| 45 s   | 6.7 % · 3.7 / 4.1 | 4.8 % · 0.6 / 0.9 | 6.3 % · 1.7 / 1.9 | 8.6 % · 0.1 / 0.1  | 14.8 % · 0.2 / 0.3 |
| 90 s   | 4.6 % · 7.7 / 8.1 | 4.3 % · 0.3 / 0.4 | 9.8 % · 2.0 / 2.1 | 7.5 % · 0.0 / 0.1  | 12.2 % · 0.3 / 0.3 |

## Loaded (before any clip)

- one: 1.14 GB, 9.7 s
- vad: 1.14 GB, 9.7 s
- win: 1.14 GB, 11.5 s
- kroko: 0.44 GB, 5.3 s
- nemo: 1.13 GB, 9.1 s

## Language picked wrong

- one: 0 of 96
- vad: 0 of 96
- win: 0 of 96
- kroko: 2 of 96 (human_de2_10, human_de2_25)
- nemo: 2 of 96 (human_de2_10, human_de2_25)
