# Firmware: build, flash, monitor, back up and restore stock

Draft from the C6 bring-up spike (#9); the commands are for the spike crate in
`spikes/c6-bringup/` and move to `crates/` with the real firmware. The serial port and any other
machine facts are in `LOCAL.md` (main checkout); `$PORT` below means that port.

## Rules first

- **Never burn eFuses.** No `espefuse` writes, no Secure Boot, no flash encryption, no JTAG or
  download-mode disabling. They are one-way and can brick the board. Before flashing a new
  `sdkconfig.defaults`, check that no `CONFIG_SECURE_*` or `CONFIG_SECURE_FLASH_ENC_*` option is
  on (the generated `sdkconfig` lives under `target/.../build/esp-idf-sys-*/out/`).
- **Back up a board before its first flash** (below) and keep the image in `.local/`
  (git-ignored, main checkout).
- One agent at a time on the serial port. Flashing and monitoring both hold it.
- `espflash board-info` prints the chip's MAC address: never paste its output into the repo,
  issues or PRs.
- You cannot see the screen. Verify with the serial log (and timings), ask the user for a photo.

## Toolchain (Nix, no global installs)

Everything comes from the crate's flake: `nix develop` in `spikes/c6-bringup/`.

- **ESP-IDF v5.5.2** and Espressif's prebuilt `riscv32-esp-elf` gcc come from
  [nixpkgs-esp-dev](https://github.com/mirrexagon/nixpkgs-esp-dev) (`esp-idf-riscv`), patched to
  run on NixOS. Its setup hook exports `IDF_PATH`.
- `ESP_IDF_TOOLS_INSTALL_DIR=fromenv` makes `esp-idf-sys` use that ESP-IDF and the tools on
  `PATH` instead of downloading its own (the downloaded gcc does not run on NixOS without
  `nix-ld`).
- Rust: a **pinned nightly** with `rust-src` from rust-overlay (`rust-toolchain.toml`);
  `riscv32imac-esp-espidf` is tier 3, so std is built with `-Zbuild-std` (`.cargo/config.toml`).
- `ldproxy` (linker wrapper), `espflash`, and `libclang` for bindgen (`LIBCLANG_PATH`).

Gotchas seen so far:

- **Nightly vs libc:** recent nightlies (seen with `nightly-2026-11-25`) build std against
  libc 0.2.190+, whose newlib `stat` no longer has `st_atime`/`st_mtime`, so std for `espidf`
  doesn't compile ("no field `st_mtime` on type `libc::stat`"). Pin a nightly whose std uses
  libc ≤ 0.2.189 (`nightly-2026-09-25` works) until std catches up. Check with
  `grep -A1 'name = "libc"' $(rustc --print sysroot)/lib/rustlib/src/rust/library/Cargo.lock`.
- **Relative paths in `sdkconfig.defaults`** (e.g. a custom partition CSV) resolve against
  esp-idf-sys's build dir, not the crate. Use a built-in table in sdkconfig and give espflash the
  real one with `--partition-table`.
- The first build compiles all of ESP-IDF and std: expect several minutes (plus the nix download the first time); later builds are quick
  unless the toolchain or `sdkconfig.defaults` changes. Don't run two builds of the same crate at
  once.

## Build, flash, monitor

```sh
cd spikes/c6-bringup
nix develop -c cargo build --release
nix develop -c ./flash.sh $PORT 60 monitor.log   # flash, then capture 60 s of serial log
```

`flash.sh` flashes with the bootloader ESP-IDF just built (the one whose sdkconfig you checked)
and the crate's `partitions.csv`, then runs `espflash monitor` (which resets the board, so the
log starts at boot) under `timeout`, and strips lines containing a MAC address. Agent shells are
not interactive: always pass `--non-interactive` and a timeout to `espflash monitor`.
The USB-serial port re-enumerates on reset: if it is briefly missing, wait a few seconds and retry
before concluding the passthrough is down.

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
