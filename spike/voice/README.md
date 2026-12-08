# Spike #88: voice on the C6 (paper and host half)

Never merges. The answers to the issue's questions, with sources and how sure each one is:
**[verified]** = measured or read in code here, **[documents]** = the vendor's or Espressif's
documents say so, not checked on the board, **[guess]** = an estimate. The board half (section 7)
follows in one night session.

Host experiment: `run.sh clips | whisper | parakeet` (public-domain LibriVox clips, nixpkgs tools;
everything lands in `work/`, git-ignored).

## 1. Hardware

Sources: the [C6 board's wiki](https://docs.waveshare.com/ESP32-C6-Touch-AMOLED-2.16) and its
[schematic](https://files.waveshare.com/wiki/ESP32-C6-Touch-AMOLED-2.16/ESP32-C6-Touch-AMOLED-2.16-Schematic.pdf);
Waveshare's [demo repo](https://github.com/waveshareteam/ESP32-C6-Touch-AMOLED-2.16)
(`02_Example/XiaoZhi-v2.2.5/main/boards/waveshare/esp32-c6-touch-amoled-2.16/config.h`, the
board's config in Waveshare's own build of the XiaoZhi voice assistant, and
`02_Example/ESP-IDF-v5.5.3/07_Audio_Test`); the
[AXP2101 datasheet](https://files.waveshare.com/wiki/common/X-power-AXP2101_SWcharge_V1.0.pdf);
[ESP-IDF I2S for the C6](https://docs.espressif.com/projects/esp-idf/en/v5.5.2/esp32c6/api-reference/peripherals/i2s.html).

**The board has everything for voice on board [documents]:**

| Part | What | Bus and pins |
| --- | --- | --- |
| 2 microphones (MIC1, MIC2) | analog MEMS, on the board's two top corners | into the ES7210's MIC1 and MIC2 inputs |
| ES7210 | 4-channel audio ADC (the "AEC" ADC) | I2C 0x40 (AD0/AD1 low) on the shared bus (SDA 8, SCL 7); I2S: MCLK 19, SCLK 20, LRCK 22, SDOUT1 → GPIO 21 |
| AEC loop | the ES8311's output wired back into the ES7210's MIC3 | an electrical reference for echo cancelling |
| ES8311 | mono codec, used for its DAC | I2C (0x18 default address) on the same bus; I2S: MCLK 19, SCLK 20, LRCK 22, DSDIN ← GPIO 23 |
| NS4150B | 3 W class-D speaker amplifier | enable (CTRL) from the **AXP2101's ALDO2** through 10 kΩ, not a GPIO |
| Speaker | **pads only** (P10, "SPK", 2 pins): "supports connecting an external speaker" | from the NS4150B |

- **No pin collisions [verified against the firmware]:** the firmware uses GPIO 0–4 and 15 (panel
  QSPI), 7/8 (I2C, the PMIC at 100 kHz), 9, 10, 18 (buttons). Audio uses 19–23, which nothing
  touches. The two codecs share the I2C bus with the PMIC (0x34), RTC and IMU: no address
  clash, but in the firmware the `pmic` module owns the I2C driver, so codec setup needs a shared
  bus handle (code, not hardware).
- **One I2S peripheral on the C6 [documents]** ("ESP32-C6 contains one I2S peripheral"): both
  codecs share its clocks; capture and playback together means full duplex on I2S0, as
  Waveshare's XiaoZhi build does.
- **The amplifier is already enabled [verified in code]:** `pmic.rs` turns ALDO1–4 on at 3.3 V, so
  the NS4150B's CTRL is high whenever the board runs (some quiescent current for nothing today).
- **Free pins:** none worth having. The schematic's table leaves GPIO 6 (TF card CS), 11 (touch
  reset), 12/13 (USB), 16/17 (UART pads, IMU interrupts) [documents]. An add-on microphone is not
  needed anyway.
- **Stale defines, again:** `07_Audio_Test/user_config.h` says LCD CS 5 and touch INT 15, the
  XiaoZhi config says CS 15 and INT 5, which matches our firmware (ADR 0005). The audio pins agree
  in both.
- **The S3 sibling [documents]**
  ([wiki](https://docs.waveshare.com/ESP32-S3-Touch-AMOLED-2.16),
  [schematic](https://files.waveshare.com/wiki/ESP32-S3-Touch-AMOLED-2.16/ESP32-S3-Touch-AMOLED-2.16-Schematic.pdf)):
  the same ES8311 + ES7210 + NS4150B with two mics, but its amplifier enable is a GPIO net
  (`PA_CTRL`), and the module is an ESP32-S3R8 (8 MB PSRAM, two cores, ESP-SR's AFE and WakeNet).

## 2. Capture and transport on the C6

Rates: 16 kHz mono 16-bit is **32,000 B/s** (640 B per 20 ms). The ES7210 delivers its slots
(MIC1, MIC2, the AEC reference) over TDM; the device keeps one or mixes two.

| Per second of speech | Raw PCM | IMA ADPCM (4:1) | Opus 16 kbit/s |
| --- | --- | --- | --- |
| Bytes on the link | 32 KB | 8 KB | 2 KB |
| Encode CPU on the C6 | 0 | ~1 % [guess: ESP's table gives 2.7 % for 48 kHz stereo on the S3, 6× the samples] | **15–30 % [guess]**: ESP's table gives 24.9 % on the S3 for 48 kHz stereo at complexity 0; the C6 is 160 MHz, one core, **no FPU** (`riscv32imac`), so only a fixed-point build makes sense |
| Encode heap / stack | 0 | ~0 | ~29 KB heap (S3 table) + a 20–40 KB task stack [documents: "about 40 K" for all encoders] |
| Flash | 0 | ~1 KB | 150–300 KB [guess] |
| Noise encryption (ChaChaPoly at ~2.5 MB/s, #83) | 13 ms/s (**1.3 %**) | 3 ms/s (0.3 %) | <0.1 % |
| Wi-Fi | trivial on a LAN (#83 echoes 4 KB in 8.8 ms) | trivial | trivial |
| Quality for STT | reference | **no loss seen** (below) | fine (it is what XiaoZhi sends) |

Common to all [guess, to measure]: I2S DMA ring of ≥ 100 ms (6.4 KB for two 16-bit slots at
16 kHz) so a long frame or a Wi-Fi stall loses nothing; one audio task above the draw loop's
priority that reads 20 ms blocks (microseconds each), encodes and sends. Total for raw PCM or
ADPCM: **~10–15 KB of heap and 2–4 % CPU**, which fits the ~110 KB free.

Sources: [esp_audio_codec 2.7.0 readme](https://components-file.espressif.com/components/espressif/esp_audio_codec/2.7.0/readme.md)
(performance on the S3; the C6 is listed as supported since v2.0; licence "Espressif Modified MIT":
for Espressif chips only, binary libraries); Waveshare's XiaoZhi build for this exact board sends
**Opus, 16 kHz, 60 ms frames, complexity 0** (`main/audio/audio_service.h`) as binary WebSocket
frames on the same socket as its JSON (`main/protocols/websocket_protocol.cc`) [documents: it
runs on this board, CPU not published].

- **Not Opus on the C6 first.** On a LAN, 32 KB/s is nothing; ADPCM cuts it 4× for ~1 % CPU and
  no measurable loss. Opus earns its cost only off the LAN (the reef, a relay) or on the S3.
- **The device cannot buffer an utterance:** 10 s of raw PCM is 320 KB, of ADPCM 80 KB, against
  ~110 KB free. Audio **streams live** while the user speaks; with no link, the device does not
  listen (the stage says so).
- **The same link, its own frame kind.** One socket, one handshake (Noise costs ~100 ms of
  device CPU per connect, #83), one pairing. Audio goes as binary frames (a type byte: audio
  chunk with a sequence number; JSON stays for control: `listen-start {format, rate}`,
  `listen-end`, the hub's `stop`). Today's hub turns a binary message into a string and parses it
  as JSON (`packages/hub/src/server.ts`), so binary frames need a protocol bump first. A second
  socket would only add a handshake, a reconnect path and heap.
- **Drawing while the user speaks:** the stage overlay (#72) hides most of the screen behind a
  half dim and holds the shrimp and a bubble. After its entrance (one full frame, ~30–50 ms), only
  the shrimp's listening animation and the bubble's level or words change: a few strips at
  10–15 fps [guess: 5–10 ms a frame, measure]. That leaves the CPU **80–90 % idle** while
  listening, and it is what would make Opus affordable on the C6 if it were ever wanted. Morphs of
  the scene underneath wait until the stage leaves.

### Hold-to-talk against the PMIC

The middle button is the **AXP2101's PWRON key** (inverted onto GPIO 18). The datasheet:
holding PWRON longer than **OFFLEVEL** powers the board off when REG 22h bit 1 is set (default
from eFuse); OFFLEVEL is REG 27h bits 3:2, **default 6 s** (4/6/8/10 s) [documents]. So a hold
past ~6 s could switch the board off mid-sentence. The firmware writes neither register today
[verified]. Both are ordinary PMIC registers (not eFuses): the firmware could raise OFFLEVEL to
10 s or clear the power-off bit while listening. To read on the board (section 7).

## 3. Speech to text on the hub

Measured on this machine's CPU (6 vCPU, shared with other services; 4 threads; warm model;
median of 3; public-domain LibriVox clips cut mid-sentence, 16 kHz mono) [verified]:

| Engine (int8, CPU) | Runs in | 5 s clip | 10 s clip | Load | RAM | English | German |
| --- | --- | --- | --- | --- | --- | --- | --- |
| faster-whisper `base` | Python | **0.95 s** | 1.1 s | <2 s cached | ~0.5 GB [guess] | good | weak: "Binger", "Naturbewusst", "steinenden" |
| faster-whisper `small` | Python | **2.5 s** | 4.1 s | ~3 s cached | ~1 GB | good, but dropped the clipped first half of 2 clips | good: "schwindelnd", "steinernen" |
| faster-whisper `large-v3-turbo` | Python | not run: a sibling project measured **~11 s** warm for short clips on a similar CPU (Whisper encodes a full 30 s window) | | | 2.7 GB | best | best |
| **Parakeet TDT 0.6B v3** via sherpa-onnx | **Bun, in process** (Node addon) | **0.25 s** | 0.7–1.4 s | 2 s | 1.1 GB RSS | good | **best here**: "fünftausend", "schwindelnd", "steinernen", language detected |

- Parakeet returned **an empty result for one English clip** that starts mid-word (padding did
  not help; a 7 s cut of the same passage starting at a word came out right). A push-to-talk
  clip starts before the first word, so this matters less, but it is the one wart seen.
- **ADPCM round trip:** Parakeet's transcripts of the ADPCM-decoded clips match the PCM ones
  (one word better, one word different).
- **Install under Nix:** sherpa-onnx's npm package (`sherpa-onnx-node`, Apache-2.0) ships a
  prebuilt addon that needs `libstdc++` from nixpkgs on `LD_LIBRARY_PATH` (one line in the dev
  shell); the model (640 MB, CC-BY-4.0: attribution) downloads on first use. nixpkgs also has
  `sherpa-onnx` 1.12.38, `whisper-cpp` 1.8.4 and `python3Packages.faster-whisper` 1.2.1.
  faster-whisper needs a Python env (uv) and its wheels; whisper.cpp (MIT) is a C++ CLI or server
  with Whisper's 30 s window, so it would sit with faster-whisper on speed (not run).
- **Moonshine** (variable-length, very fast on CPU) is English-first [guess, not checked]: not
  enough alone for a bilingual user.
- **Licences:** Whisper weights and faster-whisper MIT; Parakeet v3 CC-BY-4.0; sherpa-onnx and
  onnxruntime Apache-2.0 / MIT. All fine for a hub under FSL.
- **Hosted APIs** (OpenAI, Deepgram, ElevenLabs, Groq, …) [not measured]: only as an explicit,
  visible, revocable grant (principle 5), never the default: the vision says "not a cloud
  service" and principle 7 "no cloud is required". The audio of your desk is exactly what should
  not leave the machine silently.
- **Streaming against one shot:** with Parakeet a 5 s utterance is transcribed 0.25 s after
  release, so streaming buys no latency. Partial words in the bubble while speaking are a UX
  choice: re-decoding the growing buffer about once a second costs ~0.1–0.3 s CPU each [guess]
  and needs nothing new from the device, since the audio streams live anyway.
- **The decode is synchronous** (~0.3 s): it must not run on the hub's event loop. A Bun
  subprocess with an NDJSON protocol (the siblings' pattern, below) or a worker thread.

### The two sibling projects (same author)

- **A meal log** (Bun server, MIT): German voice memos transcribed **asynchronously** by
  faster-whisper `large-v3-turbo` int8 on the CPU, `language="de"`, Silero VAD, in a
  **short-lived Python sidecar per batch** (uv project), NDJSON over stdio, ffmpeg normalising
  uploads to 16 kHz WAV; RTF ~0.2 measured, ~1.7 GB while running. Built for minutes-long memos
  where minutes of latency are fine.
- **An agent status board** (Bun server; the current pipeline is in its main checkout, the
  "next" checkout is the same commit; no licence file or field, so all rights reserved by
  default): **one warm Python worker** (faster-whisper `small` int8 + Kokoro TTS, both CPU),
  started on first use, stopped after 10 idle minutes, NDJSON on stdin/stdout, one clip in, text
  out, language detected per clip; ~2.9 s warm for a 7–9 s clip, ~1 GB; a `Speech` interface with
  a fake for tests and e2e; uv and ffmpeg found on PATH or linked from nixpkgs; models downloaded
  into the data dir on first use. An older generation of the same project ran Parakeet on a GPU
  host (~50 ms) and full voice calls (WebRTC, VAD, turn-taking): too heavy and needs a GPU host.
- **Fit:** both are Bun servers with a Python sidecar, self-hosted, CPU-only, Nix-friendly
  (tools linked from nixpkgs). What does not fit: dictation latency (2.5–11 s for Whisper on the
  CPU against 0.25 s for Parakeet in Bun) and a Python env as an install step (principle 8).
- **Recommendation: adapt the approach, not the code.** Take the status board's shape (a lazily
  started, warm, idle-stopped speech process behind a small `Speech` interface with a fake; NDJSON
  on stdio; models fetched into the data dir with progress; tools found, not assumed), but make
  the process **Bun with sherpa-onnx and Parakeet v3**, no Python. faster-whisper stays a possible
  second backend (Whisper's initial prompt and hotwords help with names). The Python code itself
  is a few hundred lines with little to share.

## 4. Where the words go (options, not a decision)

- **(a) The assistant with the compose grant** (the user's harness):
  - **(a1) ACP:** the hub, as an ACP client, runs its own agent session (Claude Code through an
    ACP adapter, or another harness) with the hub's MCP server and the compose grant, and sends
    the utterance as a prompt. Already the architecture's plan ("the hub reaches it through ACP
    for voice"). Needs: an ACP client in the hub, the agent's process lifecycle, a session to
    keep or start per utterance. Costs a model turn per utterance (seconds) and the user's
    subscription or key.
  - **(a2) Claude Code channels** ([docs](https://code.claude.com/docs/en/channels),
    [reference](https://code.claude.com/docs/en/channels-reference)): a stdio MCP server
    declaring `experimental['claude/channel']` pushes `notifications/claude/channel` into the
    user's **open interactive session**. Research preview: claude.ai or Console login only;
    custom channels run only with `--dangerously-load-development-channels` until allowlisted;
    Team/Enterprise must enable them. The hub's MCP endpoint is HTTP (`/mcp`), so the plugin
    would add a small stdio shim. Which open session gets it is a choice the hub has to make.
  - **(a3) A hook that wakes the session:** a background command hook with `asyncRewake` wakes
    Claude on exit code 2 with its output as a system reminder
    ([hooks](https://code.claude.com/docs/en/hooks)): a hook that waits on the hub for an
    utterance could deliver it into an open session without the research-preview flag. A hack,
    and Claude Code only.
  - MCP **elicitation** goes the wrong way (the server asks the user); **sampling** is not
    documented for Claude Code. Neither delivers an unprompted utterance.
- **(b) A small built-in agent in the hub** (tracker, Later 5): an LLM loop with the hub's tools
  (apps: `reminders.add`, timers; `show`, `say`) that hands off what it cannot do to (a). Needs a
  model and a key (or a local model) behind the secrets of ADR 0008, a prompt, and the persona.
- **(c) Intents without a model:** a small EN/DE grammar for the few commands that matter on a
  desk ("remind me to X at/in T", "erinnere mich …", "timer for 10 minutes", "stell einen Timer
  auf …") calls the app action directly; everything else goes to (a) or (b). Needs: a time parser
  for English and German, the Reminders app's action callable from hub code (it is a tool
  today: `reminders.add`, ADR 0007), and a confirmation in the bubble with an undo.

**Shortest path to "double press, 'remind me to call the dentist at three', the reminder is
there": (c).** STT + one intent + `reminders.add` + the stage bubble. No harness, no model call,
no key, ~0.3 s after release, works offline. Everything that is not an intent shows "I can't do
that yet" in v1, or goes to (a1) once it exists.

## 5. Speaking back

**Text in the bubble is enough for a first version.** The stage already has the speaking
bubble with a tail (#72); the screen is the product. TTS would need: a speaker on the pads
(**not fitted unless one was added**: the wiki says the pads "support connecting an external
speaker"; check the board), the ES8311 set up over I2C, I2S full duplex on the one I2S0,
downstream audio frames (24 kHz PCM is 48 KB/s; ADPCM 12 KB/s; Opus decode is cheap: 5.9 % on
the S3 for 48 kHz stereo), and a hub-side TTS (the status board runs Kokoro on the CPU, English
voices; German needs another voice model) [documents / guess].

## 6. The gesture

From `crates/shrimp-core/src/buttons.rs` and `crates/shrimp-firmware/src/buttons.rs`
[verified]: buttons are polled every 5 ms and debounced over 20 ms; a short middle press fires on
release, a long one fires at 500 ms while held (dismiss a notice).

- **What a double press costs a single press:** to tell them apart, a single middle press has to
  wait for the window to pass after its release (~250–300 ms) before it selects or goes back.
  Every select gets that much later. Alternatives: fire the single press at once and let a second
  press within the window start listening (the first press's effect happens under the stage, and
  may need undoing), or make the gesture "press, then press and hold".
- **Hold:** the end is unambiguous (no VAD), but see the PMIC: a hold past OFFLEVEL (6 s default)
  may switch the board off, unless the firmware raises it or disables it while listening.
- **Toggle:** a double press starts, a single press ends; plus an automatic end. Audio already
  streams to the hub, so end-of-speech detection runs there (Silero VAD is in sherpa-onnx; ~0.8–
  1.2 s of silence after speech), the hub sends `stop`, and a cap (e.g. 30 s) ends it anyway.

## 7. The board session (one night window)

The smallest test firmware: one serial command in the normal app, like #83's `spike.rs`:
`mic <seconds> [rate] [slots] [gain]` and `play-tone <seconds>`, plus a dump of the captured PCM
over the serial port in chunks (the reverse of `preview`), so nothing has to reach the hub (today's
hub would choke on binary frames, and the user's hub is not ours to touch).

Read-only first:
1. **PMIC:** REG 22h, 25h, 27h: is PWRON power-off enabled, what is OFFLEVEL, is the 16 s reset on.
2. **I2C scan:** ES7210 at 0x40, ES8311 at 0x18.

Then:
3. **Capture 5 s at 16 kHz**, MIC1 and MIC2 (TDM), gain as Waveshare's demo (35 dB): DMA
   overruns, peak and RMS per slot (noise floor of a quiet night room), heap before / during /
   minimum, the audio task's stack high-water mark.
4. **The same while the scene morphs** (`tune` cycling): overruns? the draw loop's frame times
   against the same moves without capture.
5. **ADPCM encode** of the captured second on the device: µs per 20 ms block.
6. **Loopback without a speaker:** play a tone through the ES8311 and capture the ES7210's MIC3
   (the AEC reference): proves the full-duplex I2S and both codecs. With a speaker fitted: play a
   public-domain clip through it, capture it with the mics, transcribe on the host with Parakeet.
7. **Speech quality needs a person:** two sentences, one English, one German, at 50 cm and 1 m,
   dumped and transcribed on the host. Two minutes with the user awake, not in the night window.
8. Optional: Opus encode with `esp_audio_codec` (fixed point, 16 kHz, complexity 0): CPU per
   60 ms frame, heap, stack, flash; skip if flash or heap is short.

Leave the board paired, signed in and on the user's hub afterwards.
