# Firmware: build, flash, run a hub for the board, back up and restore stock

ShrimpOS on the Waveshare ESP32-C6-Touch-AMOLED-2.16 lives in `crates/shrimp-firmware`: Rust std
on ESP-IDF (`esp-idf-svc`), with the Rust core (`crates/shrimp-core`) for layout, display lists
and pixels. It joins Wi-Fi, connects to the hub's LAN listener and draws the hub's scenes. The
serial port and other machine facts are in `LOCAL.md` (main checkout); `$PORT` below means that
port.

## Rules first

- **Never burn eFuses.** No `espefuse` writes, no Secure Boot, no flash encryption, no JTAG or
  download-mode disabling. They are one-way and can brick the board. `flash.sh` refuses to flash
  when the generated `sdkconfig` (under `target/.../build/esp-idf-sys/*/out/`) turns on secure
  boot or flash encryption; still look before flashing a changed `sdkconfig.defaults`.
- **Back up a board before its first flash** (below) and keep the image in `.local/`
  (git-ignored, main checkout).
- One agent at a time on the serial port. Flashing and monitoring both hold it.
- `espflash` and ESP-IDF print the chip's MAC address, and a connected station logs its IP
  address and the network name. Never paste raw output into the repo, issues or PRs: use the
  redacted log `flash.sh` writes.
- Secrets (Wi-Fi credentials, the hub URL) are baked in at build time and live only in
  `.local/`. A built image contains them: don't copy images out of `target/`.
- You cannot see the screen. A clean log and sane timings prove nothing about a write-only
  display: the firmware boots with an unmistakable screen (below); ask the user what they see.

## What it does

| Module                | What                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `main.rs`             | The loop: network events in over one channel, at most one redraw per batch, a redraw a second for a ticking time value |
| `net.rs`              | Wi-Fi station (rejoins on every drop) and the WebSocket client, re-created with a backoff (0.25, 0.5, 1, 2, 4 s)       |
| `hub.rs`              | What the hub sent: widgets (`define`, `patch`, `forget`), the scene, the hub's clock (`welcome.now`)                   |
| `screens.rs`          | The device's own screens, made of the same widgets: boot and "no hub"                                                  |
| `screen.rs`           | Draws a display list in column strips, right to left; skips strips whose commands did not change                       |
| `panel.rs`, `pmic.rs` | The CO5300 over QSPI, the AXP2101's rails and the panel's power-cycle reset                                            |

**The connection** (protocol version 2, `packages/protocol/README.md`): the hub sends
`challenge` when the socket opens; the board answers `hello` (profile `square-240`, the seven
elements the core draws, `buttons: 3`, `touch: false`), unsigned until #36 adds the key. If no
challenge arrives within 1.5 s it sends `hello` anyway (and logs it). `welcome` sets the clock
and drops every widget; the hub then resends every `define` and the `scene`. A fatal `error`
shows "No hub, refused: <code>"; the board keeps retrying with the backoff.

**The stuck first frame:** ESP-IDF 5.5.2's WebSocket transport keeps the bytes that arrive with
the HTTP upgrade answer in its own buffer, and the client polls only the socket, so a frame the
hub sends right after the upgrade (the `challenge`) waits until more data comes in: 10 s later,
with the client's own ping (spike #9 saw this as "the first message is 10 s late"). The firmware
sends a WebSocket ping as soon as the socket opens; the hub's pong releases the challenge (it arrives 50 to 400 ms after the socket opens).

**Screens:**

- **Boot:** orange from edge to edge, the shrimp celebrating, "ShrimpOS", the version
  (`v0.1.0`) and the commit, "starting". It stays until Wi-Fi is up (at least 1.5 s).
- **No hub:** black, the shrimp asleep, "ShrimpOS", "No hub" and why in the detail line:
  "joining Wi-Fi", "hub not answering", "refused: <code>" (a fatal `error`), or "Not set up / no
  Wi-Fi in this build". The hub's last picture stays for 3 s after a drop, so a quick hub restart
  does not flash it.
- **The hub's scene** at rest (no motion yet, #35), redrawn when a message changes something on
  screen, and once a second while a time value ticks.

**Drawing:** 48-pixel column strips, right to left (the panel scans along x from right to left,
spike #22), two strip buffers of 46 KB in internal RAM, one rendering while the other is on the
wire. A strip whose display-list commands (grown by 2 px) are the same as last time is skipped.
Strips are not paced to the scan: nothing moves yet.

**Flash:** the image is about 4 MB, most of it the core's baked glyph bitmaps; `partitions.csv`
gives the app 8 MB of the 16 MB.

**See what the board should show** without the board: record what the hub sends on its loopback
`/device` (one JSON message per line) and draw it with the same core,
`cargo run --release -p shrimp-render --bin messages -- <recording> <out.png>` (from the repo
root, stable shell).

## Toolchain (Nix, no global installs)

Everything comes from the crate's own flake: run `nix develop` in `crates/shrimp-firmware` (the
repo root's shell has no ESP tools, and the root workspace excludes this crate, so the gate
`bun run check` never builds it).

- **ESP-IDF v5.5.2** and Espressif's prebuilt `riscv32-esp-elf` gcc come from
  [nixpkgs-esp-dev](https://github.com/mirrexagon/nixpkgs-esp-dev) (`esp-idf-riscv`), patched to
  run on NixOS. Its setup hook exports `IDF_PATH`.
- `ESP_IDF_TOOLS_INSTALL_DIR=fromenv` makes `esp-idf-sys` use that ESP-IDF and the tools on
  `PATH` instead of downloading its own (the downloaded gcc does not run on NixOS without
  `nix-ld`).
- Rust: a **pinned nightly** with `rust-src` from rust-overlay (`rust-toolchain.toml`);
  `riscv32imac-esp-espidf` is tier 3, so std is built with `-Zbuild-std` (`.cargo/config.toml`).
- `ldproxy` (linker wrapper), `espflash`, and `libclang` for bindgen (`LIBCLANG_PATH`).
- Crates: `esp-idf-svc` 0.54 / `esp-idf-hal` 0.48 / `esp-idf-sys` 0.39; `shrimp-core` as a path
  dependency (`no_std + alloc` inside the std binary).

Gotchas:

- **Nightly vs libc:** recent nightlies (seen with `nightly-2026-11-25`) build std against
  libc 0.2.190+, whose newlib `stat` no longer has `st_atime`/`st_mtime`, so std for `espidf`
  doesn't compile ("no field `st_mtime` on type `libc::stat`"). Pin a nightly whose std uses
  libc ≤ 0.2.189 (`nightly-2026-09-25` works) until std catches up. Check with
  `grep -A1 'name = "libc"' $(rustc --print sysroot)/lib/rustlib/src/rust/library/Cargo.lock`.
- **Relative paths in `sdkconfig.defaults`** (e.g. a custom partition CSV) resolve against
  esp-idf-sys's build dir, not the crate. Use a built-in table in sdkconfig and give espflash the
  real one with `--partition-table` (`flash.sh` does).
- **Extra ESP-IDF components** (`espressif/esp_websocket_client`, which `esp-idf-svc`'s
  WebSocket client needs on ESP-IDF 5) go in `[[package.metadata.esp-idf-sys.extra_components]]`
  in `Cargo.toml`; the component manager downloads them and writes `components_esp32c6.lock`
  (committed). Changing that metadata does **not** rerun esp-idf-sys's build: run
  `cargo clean -p esp-idf-sys --release` first, or the Rust module stays missing.
- The flake must be tracked by git (`git add`) before `nix develop` sees a change to it.
- The first build compiles all of ESP-IDF and std: expect several minutes (plus the nix download
  the first time); later builds are quick unless the toolchain, `sdkconfig.defaults` or the
  components change. Don't run two builds of the crate at once.

## Build, flash, monitor

```sh
cd crates/shrimp-firmware
nix develop -c ./with-env.sh cargo build --release
nix develop -c ./with-env.sh cargo clippy --release -- -D warnings   # the check for this crate
nix develop -c ./with-env.sh ./flash.sh $PORT 60              # flash, then 60 s of redacted log in logs/
nix develop -c ./with-env.sh ./flash.sh --monitor $PORT 600   # log only (the monitor resets the board)
```

**Build-time secrets:** `with-env.sh` runs a command with `OPENSHRIMP_WIFI_SSID`,
`OPENSHRIMP_WIFI_PASS` and `OPENSHRIMP_WS_URL` (the hub's LAN listener, e.g.
`ws://192.0.2.10:7979/device`) from `.local/wifi.env` in the main checkout (or the file in
`OPENSHRIMP_ENV`). It splits each line on the first `=`, never sources the file and echoes
nothing. Without them the firmware builds and boots, and shows "Not set up".

`flash.sh` checks the sdkconfig (above), flashes with the bootloader ESP-IDF just built and the
crate's `partitions.csv`, then runs `espflash monitor` (which resets the board, so the log
starts at boot) under `timeout`, strips colour codes and redacts MAC addresses, IPv4 addresses
and the SSID. Agent shells are not interactive: `flash.sh` passes `--non-interactive`. The
USB-serial port re-enumerates on reset: if it is briefly missing, wait a few seconds and retry
before concluding the passthrough is down.

**Not in CI:** a CI job would need the ESP-IDF download and a nightly std build (many minutes per
run). Until that is worth it, build and clippy the crate in its shell before every commit that
touches it or `shrimp-core`.

## Run a hub for the board

The board connects out to the hub's LAN listener (`--lan`, see [hub.md](hub.md)). Until the
firmware signs in (#36) it needs the temporary `--lan-allow-unsigned` switch:

```sh
bun run hub serve --port 7978 --lan <this machine's LAN address>:7979 --lan-allow-unsigned \
  --config-dir <a temp dir>
bun run hub token create --name feeder --config-dir <the same dir>      # for the agents API
curl -s -X PUT http://127.0.0.1:7978/api/agents/demo -H "Authorization: Bearer $TOKEN" \
  -d '{"label":"openshrimp · main","state":"working","detail":"cargo build"}'
```

- Ports: the ones `LOCAL.md` lists as free; `OPENSHRIMP_WS_URL` names the LAN one.
- The machine's firewall must accept the LAN port: NixOS drops all inbound ports except the ones
  in `networking.firewall.allowedTCPPorts`. Changing that is the user's call, not an agent's.
- Listen only for the duration of the test, and stop the hub afterwards; never leave
  `--lan-allow-unsigned` on.
- What the board shows is what the simulator shows in Hub mode for the same hub (`bun run demo`
  on the same port, then open it), at rest.

## Reading the log

Lines starting with `NUM|` carry the numbers (grep them out of the redacted log):

| Line                                            | Says                                                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `NUM\|heap\|<when>\|free=…\|min_free=…`         | free heap at boot, after the screen, Wi-Fi up, socket open                                                     |
| `NUM\|boot_screen\|…`                           | compose, render and draw time of the boot screen                                                               |
| `NUM\|wifi_up_ms\|since_boot=…`                 | Wi-Fi joined (and `wifi_up_again` after a drop); `wifi_disconnected` with the reason code                      |
| `NUM\|ws_open\|…`, `NUM\|challenge_ms\|…`       | socket open, and how long the hub's challenge took to arrive                                                   |
| `NUM\|first_welcome\|…`, `NUM\|reconnect_ms\|…` | in at the hub; after a drop, from the drop to `welcome`                                                        |
| `NUM\|msg_to_flush_us\|…`                       | from a hub message's arrival to the last strip on the wire, with compose / render / draw time and strips drawn |
| `NUM\|redraw\|…`                                | a redraw without a message (screen change)                                                                     |
| `NUM\|steady\|…`                                | every minute: uptime, heap, link, widgets, messages, redraws, ticks                                            |

## Board facts (ESP32-C6-Touch-AMOLED-2.16)

- **Panel:** CO5300, 480×480, QSPI on SPI2: **CS = GPIO 15**, CLK 0, D0–D3 = GPIO 1–4, mode 0,
  40 MHz. Commands are a 32-bit word `0x02 << 24 | cmd << 8` on one line; pixels use
  `0x32 << 24 | 0x2C << 8` with data on four lines, RGB565 big-endian. No reset GPIO. The CO5300
  wants even window starts and sizes. It scans along x, right to left (spike #22).
  Waveshare's ESP-IDF demo has a stale `BSP_LCD_CS (GPIO_NUM_5)` in `user_config.h`; the demo
  actually uses its constructor default, 15 (GPIO 5 is the touch interrupt). With CS on 5 the
  panel stays dark and nothing in the log says so.
- **Power:** AXP2101 PMIC at I2C 0x34 (SDA 8, SCL 7). ALDO1–4 at 3.3 V must be on; the panel's
  "reset" is power-cycling ALDO3 (on, off, on, 100 ms apart), then the init sequence (software
  reset, sleep-out + 600 ms, vendor page settings, COLMOD 0x55, brightness 0x51 = 0xFF, display
  on).
- **Radio:** Wi-Fi 6 on **2.4 GHz only**. A 5 GHz-only network never shows up in a scan.
- **Buttons:** BOOT = GPIO 9 (0 = pressed), KEY = GPIO 10 (0 = pressed), PWR = the PMIC's PWRON
  inverted onto GPIO 18 (1 = pressed). No reset button. Not read yet (#35); spike #9 has the code.

## The spikes

Spikes #9 (bring-up, link numbers) and #22 (scaled glyphs, tearing, scan direction) are at tags
`spike/9` and `spike/22` (`spikes/c6-bringup/`, never merged): their READMEs have the benchmark
and tearing demos and the rerun recipes. The firmware took the toolchain, the panel and PMIC
code, the Wi-Fi connect and the WebSocket client from there.

## Back up and restore stock

Before the first flash of a board, read the whole flash twice and compare:

```sh
mkdir -p .local/stock-flash && cd .local/stock-flash
espflash read-flash --port $PORT --non-interactive 0 0x1000000 a.bin   # 16 MB, ~2 min
espflash read-flash --port $PORT --non-interactive 0 0x1000000 b.bin
sha256sum a.bin b.bin    # must match; keep one copy and the checksum
```

Sanity-check the image: byte `0xE9` at offset `0x0` (bootloader) and a partition table at
`0x8000` (entries start with `AA 50`). Restore by writing the whole image back:

```sh
espflash write-bin --port $PORT 0x0 stock.bin
```

The restore has not been exercised yet.
