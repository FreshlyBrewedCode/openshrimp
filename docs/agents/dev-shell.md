# Dev shell and the gate

The Nix flake provides Bun (pinned), Node.js 24 for the [Astro website](../../website/README.md),
Rust stable with the
`wasm32-unknown-unknown` target (from `rust-toolchain.toml`), `wasm-bindgen-cli`, `binaryen`
(`wasm-opt`, for `bun run link:build`: [link.md](link.md)) and `cargo-watch`.
The ESP toolchains are not in it: the firmware crate has its own flake ([firmware.md](firmware.md#toolchain-nix-no-global-installs)). It also sets `OPENSHRIMP_VOICE_LIBRARY_PATH` (gcc's
`libstdc++`, which the hub hands to its speech worker only: [hub.md](hub.md#voice-speech-to-text)).

## Enter the shell

```sh
nix develop            # interactive shell
nix develop -c <cmd>   # one command, e.g. nix develop -c bun install
```

Nix only sees files git tracks: `git add` a new file before the flake can use it.
First time in a checkout: `nix develop -c bun install`.

## The gate

```sh
nix develop -c bun run check
```

It runs, in order: `format:check` (oxfmt + `cargo fmt --check`), `lint` (`scripts/check-actions.ts`, every action pinned by SHA: [releases.md](releases.md#guardrails); `scripts/check-firmware-workspace.ts`; oxlint + `cargo clippy
-D warnings`), `typecheck` (including `astro check`), `test` (`bun test` + `cargo test`). It must pass before every commit
and is what CI runs (`.github/workflows/ci.yml`, same flake). Fix formatting with
`nix develop -c bun run format`.

## Add a package

Create `packages/<name>/` with a `package.json` (`"private": true`, licence field; Apache-2.0 for
schema and protocol, `FSL-1.1-ALv2` otherwise) and a `tsconfig.json` that extends
`../../tsconfig.base.json` and sets `include`. The gate then picks it up: `scripts/typecheck.ts`
runs `tsc --noEmit` in every package that has a `tsconfig.json`, `bun test` finds `*.test.ts`
files, oxlint and oxfmt cover the whole repo. Run `bun install` to link it into the workspace.

## Add a crate

Create `crates/<name>/` with a `Cargo.toml` using `version.workspace = true`,
`edition.workspace = true` and `publish.workspace = true`. The workspace takes `crates/*`
automatically. Add its directory to `exclude` in `crates/Cargo.toml` (the firmware's own
workspace, [firmware.md](firmware.md#reproducible-images)); the gate checks it
(`scripts/check-firmware-workspace.ts`). Crates meant for the device and the browser stay `no_std` +
`alloc`.
