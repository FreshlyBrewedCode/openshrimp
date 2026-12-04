# Firmware: build, flash, monitor, back up and restore stock

How the C6 bring-up spike ([#9](https://github.com/FreshlyBrewedCode/openshrimp/issues/9))
builds and flashes Rust firmware on the Waveshare ESP32-C6-Touch-AMOLED-2.16. The code lives in
`spikes/c6-bringup/` on the branch `spike/9-c6-bringup` (tag `spike/9` once the branch is
gone); it never merges. The real firmware will live in `crates/` and follow the same steps.
The serial port and other machine facts are in `LOCAL.md` (main checkout); `$PORT` below means
that port.

## Rules first

- **Never burn eFuses.** No `espefuse` writes, no Secure Boot, no flash encryption, no JTAG or
  download-mode disabling. They are one-way and can brick the board. Before flashing a new
  `sdkconfig.defaults`, check that no `CONFIG_SECURE_*` or `CONFIG_SECURE_FLASH_ENC_*` option is
  on (the generated `sdkconfig` lives under `target/.../build/esp-idf-sys-*/out/`).
- **Back up a board before its first flash** (below) and keep the image in `.local/`
  (git-ignored, main checkout).
- One agent at a time on the serial port. Flashing and monitoring both hold it.
- `espflash` and ESP-IDF print the chip's MAC address, and a connected station logs its IP
  address and the network name. Never paste raw output into the repo, issues or PRs: use the
  redacted log `flash.sh` writes.
- Secrets (Wi-Fi credentials, server URLs) are baked in at build time from environment variables
  and live only in `.local/`. A built image contains them: don't copy images out of `target/`.
- You cannot see the screen. A clean log and sane timings prove nothing about a write-only
  display: boot with an unmistakable test pattern and ask the user what they see.

## Toolchain (Nix, no global installs)

Everything comes from the crate's own flake: `nix develop` in the crate directory (not the repo
root, whose shell has no ESP tools).

- **ESP-IDF v5.5.2** and Espressif's prebuilt `riscv32-esp-elf` gcc come from
  [nixpkgs-esp-dev](https://github.com/mirrexagon/nixpkgs-esp-dev) (`esp-idf-riscv`), patched to
  run on NixOS. Its setup hook exports `IDF_PATH`.
- `ESP_IDF_TOOLS_INSTALL_DIR=fromenv` makes `esp-idf-sys` use that ESP-IDF and the tools on
  `PATH` instead of downloading its own (the downloaded gcc does not run on NixOS without
  `nix-ld`).
- Rust: a **pinned nightly** with `rust-src` from rust-overlay (`rust-toolchain.toml`);
  `riscv32imac-esp-espidf` is tier 3, so std is built with `-Zbuild-std` (`.cargo/config.toml`).
- `ldproxy` (linker wrapper), `espflash`, and `libclang` for bindgen (`LIBCLANG_PATH`).
- Crates: `esp-idf-svc` 0.54 / `esp-idf-hal` 0.48 / `esp-idf-sys` 0.39.

Gotchas:

- **Nightly vs libc:** recent nightlies (seen with `nightly-2026-11-25`) build std against
  libc 0.2.190+, whose newlib `stat` no longer has `st_atime`/`st_mtime`, so std for `espidf`
  doesn't compile ("no field `st_mtime` on type `libc::stat`"). Pin a nightly whose std uses
  libc ≤ 0.2.189 (`nightly-2026-09-25` works) until std catches up. Check with
  `grep -A1 'name = "libc"' $(rustc --print sysroot)/lib/rustlib/src/rust/library/Cargo.lock`.
- **Relative paths in `sdkconfig.defaults`** (e.g. a custom partition CSV) resolve against
  esp-idf-sys's build dir, not the crate. Use a built-in table in sdkconfig and give espflash the
  real one with `--partition-table`.
- **Extra ESP-IDF components** (e.g. `espressif/esp_websocket_client`, which `esp-idf-svc`'s
  WebSocket client needs on ESP-IDF 5) go in `[[package.metadata.esp-idf-sys.extra_components]]`
  in `Cargo.toml`; the component manager downloads them and writes `components_<chip>.lock`
  (commit it). Changing that metadata does **not** rerun esp-idf-sys's build: run
  `cargo clean -p esp-idf-sys --release` first, or the Rust module stays missing.
- The first build compiles all of ESP-IDF and std: expect several minutes (plus the nix download
  the first time); later builds are quick unless the toolchain, `sdkconfig.defaults` or the
  components change. Don't run two builds of the same crate at once.

## Board facts (ESP32-C6-Touch-AMOLED-2.16)

- **Panel:** CO5300, 480×480, QSPI on SPI2: **CS = GPIO 15**, CLK 0, D0–D3 = GPIO 1–4, mode 0,
  40 MHz. Commands are a 32-bit word `0x02 << 24 | cmd << 8` on one line; pixels use
  `0x32 << 24 | 0x2C << 8` with data on four lines, RGB565 big-endian. No reset GPIO.
  Waveshare's ESP-IDF demo has a stale `BSP_LCD_CS (GPIO_NUM_5)` in `user_config.h`; the demo
  actually uses its constructor default, 15 (GPIO 5 is the touch interrupt). With CS on 5 the
  panel stays dark and nothing in the log says so.
- **Power:** AXP2101 PMIC at I2C 0x34 (SDA 8, SCL 7). ALDO1–4 at 3.3 V must be on; the panel's
  "reset" is power-cycling ALDO3 (on, off, on, 100 ms apart), then the init sequence (software
  reset, sleep-out + 600 ms, vendor page settings, COLMOD 0x55, brightness 0x51 = 0xFF, display
  on).
- **Radio:** Wi-Fi 6 on **2.4 GHz only**. A 5 GHz-only network never shows up in a scan.

## Build, flash, monitor

```sh
cd spikes/c6-bringup
nix develop -c cargo build --release
nix develop -c ./flash.sh $PORT 60 monitor.log   # flash, then capture 60 s of serial log
```

`flash.sh` flashes with the bootloader ESP-IDF just built (the one whose sdkconfig you checked)
and the crate's `partitions.csv`, then runs `espflash monitor` (which resets the board, so the
log starts at boot) under `timeout`, strips colour codes and redacts MAC addresses, IPv4
addresses and the SSID. Agent shells are not interactive: always pass `--non-interactive` and a
timeout to `espflash monitor`. The USB-serial port re-enumerates on reset: if it is briefly
missing, wait a few seconds and retry before concluding the passthrough is down.

Build-time secrets: export `OPENSHRIMP_WIFI_SSID`, `OPENSHRIMP_WIFI_PASS` and
`OPENSHRIMP_WS_URL` for the build (and the SSID for `flash.sh`, so it can redact it). Keep them
in a file under `.local/` and load it with a small script that splits each line on the first
`=`; don't `source` it (values may contain spaces or shell characters), and never echo them.

## Talking to the board over the LAN

The board connects out to a server on your machine (WebSocket, as the hub will). The server has
to listen on a LAN address, and the machine's firewall must accept the port: NixOS drops all
inbound ports except the ones in `networking.firewall.allowedTCPPorts`. Changing that is the
user's call, not an agent's. Listen only for the duration of the test, and stop the server
afterwards.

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

The restore has not been exercised yet (the spike's firmware stayed on the board).
