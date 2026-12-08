# Spike #88, board half: the microphones on the C6

Never merges. Measured on the desk board (Waveshare ESP32-C6-Touch-AMOLED-2.16) on 2026-12-08,
23:00–23:35 UTC, with the firmware of `2fa2d33` plus `crates/shrimp-firmware/src/spike.rs`
(serial commands `pmic-keys`, `i2c-scan`, `mic`, `cpu`, `scene`, `spike-ping`; the module's doc
lists them) and `host.py` here (a serial reader, the TCP client, wav files). The app was flashed
only, NVS kept; the board stayed signed in on the hub and went back to `2fa2d33` afterwards.

## How

- **Capture:** I2S0 with the new IDF driver (`i2s_std`, called through `esp-idf-sys`; esp-idf-hal's
  `I2sDriver` would do too, but the raw calls give the overflow callback): C6 master, MCLK 256 × fs
  = 4.096 MHz on GPIO 19, BCLK 20, LRCK 22, DIN 21; Philips, 16 bit, stereo (MIC1 left, MIC2 right),
  6 DMA buffers of 20 ms (120 ms). The ES7210 is set up with `esp_codec_dev`'s `es7210.c` sequence
  (slave, MIC1+MIC2, not TDM) over the PMIC's I2C bus: the legacy driver locks the port per
  transaction, so the spike calls `i2c_master_write_read_device` on port 0 next to `pmic.rs`.
- **The audio task:** one thread at the default pthread priority (5, above the draw loop's 1),
  reading 20 ms blocks (`i2s_channel_read`), picking MIC1, optionally IMA ADPCM (4:1, a 4-byte
  state header per block), then sending: nothing, serial (`AUD|seq|t|kind|len|sum|base64` lines),
  or TCP (length-prefixed binary frames).
- **TCP:** the board listens on 7971 and this machine connects (the firewall admits the board only
  on the hub's port, as in #83). 30 sync rounds give the clock offset (RTT 0.73–0.80 ms);
  latency = host receive time − the block's capture start (so it includes the 20 ms block).
- **CPU:** FreeRTOS run-time stats (`CONFIG_FREERTOS_GENERATE_RUN_TIME_STATS`, +2.1 KB of flash),
  per task over the run's window; "busy" = 1 − IDLE.
- **Frame times:** the hub was not touched, so the `scene` command feeds the main loop scene
  messages as if the hub sent them (two agent widgets, `focus-a → split → focus-a → focus-b`,
  1.5 s apart, 12 rounds = 48 moves per condition; `speed=3`, the board's kept settings). The
  `NUM|move` lines as in #79. A press on the dark screen only woke it (nothing is sent then).

## Results

| What | Measured |
| --- | --- |
| I2C | ES8311 at 0x18 (id 0x83 0x11, ver 0x01), ES7210 at 0x40 (0x72 0x10, 0x04), PMIC 0x34, 0x51 (RTC), 0x5A (touch), 0x6B (IMU). Scan 18.7 ms. PMIC battery reads and `status` kept working during capture. |
| Capture | 16 kHz, 250/250 blocks in 5 s, **0 overruns** in every run without the console path (15,000/15,000 blocks in the 5-minute soak). |
| Level, room at night (MIC1 / MIC2, RMS) | 0 dB PGA −94 dBFS · 12 dB −84.5 · 24 dB −75 · 30 dB **−68 to −70** · 37.5 dB −61 dBFS: the noise rises with the gain dB for dB, so it is analog input before the ADC, not the converter's floor. Mean −0.3 (the high-pass works). |
| Real signal? | The two mics correlate at **0.72** over 10 s (uncorrelated self-noise would be ~0), share the same peaks (~90 Hz, ~690–700 Hz), and 50–57 % of the energy is below 100 Hz: a room (hum, a fan), not white noise. One 24 dB run caught a −8.5 dBFS transient on MIC1 only (unexplained). Acoustic origin not proven: no sound source in the room (the VM has no audio output, no speaker on the board, nobody awake). |
| Gain | 30 dB (esp_codec_dev's default) puts the room at −68 dBFS, leaving ~50 dB above it for speech; 37.5 dB is the maximum. Start at 30 dB; check speech peaks with the person test. |
| CPU, static screen (20 s each, a ticking time value on screen; baseline 1.9 % busy) | capture 3.0 % · capture + ADPCM 2.7 % · + TCP raw 4.2 % · + TCP ADPCM 4.5 % · + serial (driver) ADPCM 3.3 %. The audio task itself 1.0–2.2 %. |
| Work per 20 ms block | capture + level stats 0.18 ms; **ADPCM encode 0.15–0.17 ms** (0.8 % CPU); TCP send 0.29–0.32 ms p50, 0.8 ms p99, 2.5 ms max. |
| Heap | I2S channel with its DMA ring **8.6 KB**, kept while open. A run holds **13.8 KB** more (6 KB task stack, the block buffers, 2 KB of the spike's histograms, a 1 KB base64 line); TCP adds 1–2.5 KB in flight; ADPCM nothing. Lowest free: 82 KB in the soak with moves and streaming (after boot 146 KB, at rest ~115 KB with the I2S channel and the test widgets). |
| Stack | 2.4–2.6 KB used in every mode (TCP included): a 4 KB task stack is enough. |
| Static screen | the time value's tick redraw max 3.2 ms with and without streaming. |
| Flash | the audio path alone (I2S driver, ES7210 setup, ADPCM, the capture loop and its log) **+35.9 KB**; the whole spike with its measuring and transports +64.7 KB (4.73 MB of the 8 MB partition). |
| PMIC power key (read only) | 22h = 0x06: PWRON > OFFLEVEL powers off (bit 1 = 1), power-off not restart (bit 0 = 0), die over-temp power-off on. 27h = 0x14: **OFFLEVEL 6 s**, IRQLEVEL 1.5 s, ONLEVEL 128 ms. 25h = 0x18 (PWROK checks; power-off all at once). 10h = 0x34: bit 2 "PWRON 16 s to shut the PMIC" **on** (a POR register; something set it before our firmware, which never writes it). |

### Frame times while capturing (48 moves per condition; ms)

| Condition | split settles fps · busy p50/p95/max | split → full | full-screen move | steps to `draw_moving` (of 48) |
| --- | --- | --- | --- | --- |
| nothing | 20.4 · 47/53/53 | 20.1 · 47/51/64 | 20.5 · 44/66/70 | 0 |
| capture + ADPCM, no network | 20.0 · 47/54/55 | 18.7 · 50/70/75 | 19.4 · 46/71/76 | 1 |
| capture + TCP raw (32 KB/s) | 17.6 · 51/75/76 | 18.4 · 53/56/58 | 18.5 · 49/73/82 | 10 |
| capture + TCP ADPCM (8 KB/s) | 18.3 · 53/58/61 | 18.2 · 54/57/58 | 18.9 · 49/73/75 | 15 |
| soak, 5 min, TCP ADPCM (196 moves) | 17.8 · 53/71/77 | 17.9 · 53/59/77 | 18.2 · 50/75/85 | 48 of 196 |

No move fell back to crisp. The capture itself costs the drawing nearly nothing; **the network
costs 4–6 ms a frame** (Wi-Fi and lwIP: `tiT` and `wifi` take 3 % between them, plus their
interrupts and the flash cache), whether the stream is 32 or 8 KB/s: 50 packets a second either way.

### Transport (30 s, 16 kHz mono, MIC1, 30 dB)

| Path | Frames lost | Capture → host latency p50 / p95 / max | CPU busy | Notes |
| --- | --- | --- | --- | --- |
| TCP raw, 640 B / 20 ms | 0 / 1500 | 20.8 / 21.9 / 24.9 ms | 4.2 % | |
| TCP ADPCM, 164 B / 20 ms | 0 / 1500 | 20.9 / 21.9 / 24.8 ms | 5.7 % | |
| TCP raw while moving (78 s) | 0 / 3900 | 20.9 / 22.8 / 34.3 ms | 28 % (draw loop 23 %) | |
| TCP ADPCM, 5-minute soak with moves | 0 / 15,000 | 20.9 / 23.0 / 37.7 ms | 30 % | |
| Serial, the console's VFS path (`println!`) | 3,335 overruns in 10 s of stereo | 174 ms and growing | **99 %**; the draw loop starved for 77 s; the task watchdog fired on IDLE | ~11 KB/s: it busy-waits on the USB FIFO |
| Serial, the USB-Serial-JTAG driver (8 KB ring), raw | 0 / 1500 | 24.0 / 24.5 / 24.9 ms | | |
| Serial, driver, ADPCM | 0 / 1500 | 21.3 / 22.0 / 23.1 ms | 3.3 % | |
| Serial, driver, stereo raw (64 KB/s) | 0 / 500 | 27.2 / 28.0 / 28.6 ms | 4.4 % | |

Latency includes the 20 ms block: the wire adds about 1 ms on the LAN, 1–8 ms over USB.

### Speech to text on the host (Parakeet TDT 0.6B v3 int8, sherpa-onnx in Bun, 4 threads)

Room noise only, 30 dB: the 10 s raw clip and a 5 s clip that came over serial gave **empty
text** (0.40 s and 0.21 s); the same 10 s after ADPCM gave **"Más perguntas."** (0.44 s), a
hallucination on noise. A VAD (Silero, in sherpa-onnx) has to gate what reaches the recognizer.
