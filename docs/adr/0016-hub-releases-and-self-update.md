# 0016: The hub as a release: one tarball, a pinned runtime, a launcher that goes back

- Status: accepted (2026-12-14, epic [#227](https://github.com/FreshlyBrewedCode/openshrimp/issues/227),
  task [#228](https://github.com/FreshlyBrewedCode/openshrimp/issues/228)). Writes down what
  tasks B to J of the epic built (#229 to #236), on the owner's decisions of 2026-12-14, which
  close ADR 0015's open point 7 (the hub's own update) as built in #236. Builds on
  [ADR 0015](0015-firmware-updates-over-the-air.md) (one version, the hub leads, one system
  update; its amendment of 2026-12-14 holds the release process and the keys),
  [ADR 0013](0013-the-secret-store.md) (the hub's keys) and
  [ADR 0014](0014-the-phone-app-and-the-hub.md) (the phone app, served by the hub). How to run
  each part: [docs/agents/releases.md](../agents/releases.md) and
  [docs/agents/hub.md](../agents/hub.md#installing-the-hub-from-a-release-openshrimp-hub-install).

## In short

A hub release is **one tarball for every platform** (the sources the hub runs, the built lab and
phone app, the lockfile; no dependency, no native binary) plus **Bun's official runtime per
target**, pinned by its SHA-256 in a **signed release index**. The target installs the
dependencies itself, with the frozen lockfile and no install scripts. Each release lives in its
own folder **side by side** in an install root, and a **small POSIX-sh launcher** starts the
current one. A new release runs **on trial**: it must write its **health mark** within 5 minutes,
or crash less than twice, or the launcher **goes back** to the release before by itself. Only a
hub installed from a release updates itself; a checkout, a Nix build or an install the hub
cannot place says "update it your way".

## Context

ADR 0015 decided that one version covers the hub, its firmware and the phone app, that the hub
leads (each hub release carries the firmware for each board), and that the hub updates itself
from the same releases. Its open point 7 asked how the hub checks its own update and how it goes
back; the recommendation was a manifest signed by the release keys, a side-by-side install, a
small launcher that switches back when the new hub is not healthy, and data that stays readable
by the version before.

What the hub is, and what that asks of a release:

- **A Bun process** (TypeScript sources, run as they are) with a few bundles built by Vite (the
  lab and the phone app), the link's WebAssembly, and a speech worker it spawns.
- **Native and large dependencies from npm:** the speech addon (`sherpa-onnx`, 33 MB per
  platform) and the Claude Code binary that the brain's adapter pulls in (about 400 MB, per
  platform and libc, under Anthropic's terms). The project may not re-host the second, and both
  differ per platform.
- **It runs on the owner's machine,** next to the harness the owner already uses, as a systemd
  user service. It needs that machine's `PATH` (`claude`, `systemd-creds`, the programs the
  connections run), the owner's config, data and state dirs, and the secret store's key.
- **The owner may run it three other ways:** from a git checkout (development), from a Nix
  build, or from wherever they copied it. None of those is the hub's to replace.

## Decision

### 1. One tarball, the runtime pinned beside it

- **The hub's tarball** (`openshrimp-hub-<version>.tar.gz`, `scripts/release/pack-hub.ts`) holds
  the hub's sources as git tracks them, without tests, reached from the hub's entries
  (`cli.ts`, `voice/worker.ts`) through the imports, every workspace's `package.json`, the root
  `bun.lock`, `integrations/` and the Claude Code plugin, the built `packages/lab/dist` and
  `packages/app/dist`, and the stamp `RELEASE.json` (version, order, channel, commit, protocol,
  the Bun version). It is laid out as a checkout is, so the hub's own lookups work unchanged.
- **Nothing of a third party, nothing native, no platform part.** The pack refuses
  `node_modules`, a native binary (by name and by its first bytes), WebAssembly other than the
  link's, a file over 8 MB, a link, and a build machine's paths. A new target is a Bun pin and
  an install test, not a new build.
- **Reproducible:** the same commit and bundles make the same bytes with the same Bun (entries
  sorted, owner 0, the commit's time, gzip without name or time). It packs HEAD and refuses
  changed or untracked files that ship.
- **The runtime** is Bun's official zip for the target (`linux-x64`, `linux-arm64` today; macOS
  comes with its service manager). Its URL and SHA-256 come from `flake.nix`, the dev shell's
  own pins, so the dev shell and the releases run the same Bun. Bun is not a release asset: the
  index names Bun's own download, and the hub checks it against the index's size and hash.
- **Dependencies are installed on the target**, with exactly
  `bun install --frozen-lockfile --production --ignore-scripts --filter @openshrimp/hub`: the
  lockfile the tarball carries decides every package and its integrity hash, no lifecycle
  script runs (not even for Bun's default trusted list), and only the hub's 117 packages come.
  The chain of trust: the signed index names the tarball's SHA-256, the tarball holds
  `bun.lock`, `bun.lock` holds each package's hash. The install test (`install-test.ts`, in CI
  on every PR) does what a target does.

### 2. The signed release index

- **A hub trusts one file:** `release.json`, signed in `release.json.sig` (Ed25519 over
  `openshrimp/hub-v1\n` and the index's exact bytes; `packages/protocol/src/release.ts`,
  Apache-2.0, so other hubs can check a release too). It names the version, the order, the
  channel, the commit, the protocol, `minHubOrder` (the lowest hub order that may update to it),
  and the size and SHA-256 of every file: the hub's tarball, Bun per target, the firmware per
  board with its signed `fw-v1` manifest. This is ADR 0015's "hub manifest" (open point 7), made
  one index for the whole release rather than a manifest for the hub alone.
- **Verify before downloading:** the hub fetches the 72-byte signature and the index (at most
  64 KB), checks them, and only then fetches anything big. A download is checked only against
  what a verified index says (`VerifiedIndex` and `VerifiedAsset`, branded types made only by
  the verifying code), over https to GitHub's release hosts only, with a size cap while it
  streams.
- **Keys are tied to channels** (`ReleaseKey {public, channels}`): a stable key signs stable
  indexes; a pre-release key signs pre-release indexes and nothing else, and `verifyRelease`
  refuses a stable index it signed. The public halves are compiled into the hub
  (`release-keys.ts`); nothing else adds a key, not the config, the environment or a flag. Both
  lists are empty today: with no key for its channel a hub trusts no release and calls nothing.
- **The TEST key is trusted only by a checkout.** The protocol's test-vector keys and the
  firmware's TEST release key are listed in `TEST_KEY_IDS`: the signing tool refuses them, and
  `verifyRelease` refuses an index they signed unless a test asks. The firmware's TEST release
  key is trusted by a hub only when it is a git checkout (`.git` at its root, no `RELEASE.json`,
  not in the Nix store); the pack step and `selfcheck` fail on any other install that trusts it.
- **Never backwards:** an index with a lower order than the newest the hub has seen on its
  channel is ignored (a replay can hold updates back only until the next release).

### 3. The install root, side by side

The install root (`OPENSHRIMP_HOME`, else `~/.local/share/openshrimp-hub`) holds **code and
runtimes only**; the config, data and state dirs stay where they are, so a release hub uses the
owner's pairings, tokens and secret store without a copy.

```
<install root>/
  launcher, launcher.previous, launcher.from, launcher.pid
  releases/<version>/       one unpacked release each, with its node_modules
  runtimes/bun-<version>/bun
  current -> releases/<v>   what the launcher starts (a relative link, switched by a rename)
  previous -> releases/<v>  the release to go back to (one that proved itself)
  trial                     while `current` is on trial (version, from, crashes; failed=<why>)
  launch.json               the launcher's last outcome (updated, went-back, failed)
  health/<version>.ok       the health mark, written by the hub only
  install.lock              one install at a time
```

- **One path for every install** (`install.ts`): a verified index only; download and check the
  tarball and, once per Bun version, the runtime; unpack into a new folder (every entry under
  one top folder, create-only, so a link in the tarball is never followed); install the
  dependencies with the release's Bun in an environment with temp config, data and state dirs;
  `selfcheck`; then switch `current` with one rename and prune. A failure at any step leaves the
  running hub and `current` as they were and removes what the install made.
- **One release at a time.** An install is refused while a release is on trial, while `current`
  has not proved itself, over a folder that exists (a release that went back is never installed
  over), for a release not newer by order, and below `minHubOrder`. So `previous` is always a
  release that proved itself.
- **Prune:** the newest two releases, plus `current`, `previous` and the newest proven release,
  with their runtimes; the rest goes.
- `openshrimp hub install` makes the first install, from a checkout or any hub, by the same
  steps. A release hub's own update (the system update, ADR 0015's amendment) takes them too.

### 4. The launcher, the trial, the health mark, going back

- **Plain POSIX sh** (`packages/hub/launcher/launcher.sh`, shellcheck in the gate, tested under
  `sh` and `dash`): a broken release or a broken runtime cannot break the way back. The service
  runs `<install root>/launcher serve <flags>`; the launcher runs `current` with its runtime as a
  child, in the release's own folder (so no checkout's `.env` or `bunfig.toml` reaches it), and
  passes SIGTERM, SIGINT and SIGHUP on as SIGTERM.
- **On trial**, the hub has **5 minutes from each start** (counted in the launcher's own
  one-second ticks, never the wall clock) to write `health/<version>.ok`. **Healthy** means:
  `/health` answers on loopback, ok and at the release's version; the data dir opened; the
  brains were made; and the hub has been up 2 minutes. Only the hub writes the mark, and only
  under the launcher from a release.
- **It goes back to `previous`** when the release on trial exits twice before its mark, is not
  healthy within 5 minutes, cannot run with its runtime, or cannot have its exits counted (the
  trial record cannot be written). Going back is a rename of `current`, a `launch.json` with the
  reason, and a start of the release before, which says why in its log, its banner,
  `openshrimp update status` and the phone app. With nothing to go back to it records `failed`
  and exits 78.
- **Exit 75** from the hub means "start the new current", and counts only when `current` or the
  trial record changed since that start. **Exit 78** means nothing can run; the unit's
  `RestartPreventExitStatus=78` keeps systemd from looping. The launcher waits at least a second
  before every start but the first.
- **The launcher itself is replaced carefully.** An install never replaces it (but the first). A
  release brings its own launcher only once it proved itself, and only after that launcher
  passes a trial of its own (`launcher-check.ts`: `sh -n`, then three runs in throwaway roots
  with a stand-in hub: one that becomes healthy, one that crashes twice, one that never writes
  its mark). It must come from a release newer than the one the launcher in place came from, so
  going back never brings an older launcher back. The one before stays as `launcher.previous`.
- **Data stays readable by the release before.** Going back restores the code, not the data: a
  release that writes something the release before cannot read ships its reader first and its
  writer in the next release (the release checklist, [releases.md](../agents/releases.md#before-a-release-stored-data)).

### 5. Install kinds, and what each may do

The hub knows how it was installed (`packages/hub/src/version.ts`):

| Kind       | When                                       | Version, order                                   | Updates                                                              |
| ---------- | ------------------------------------------ | ------------------------------------------------ | -------------------------------------------------------------------- |
| `release`  | its root holds `RELEASE.json`              | the release's                                    | itself, by the steps above                                           |
| `checkout` | a git checkout (`.git`, no `RELEASE.json`) | `<newest release tag>+<n>.<commit>-dev`, order 0 | "update it your way"; the only kind that trusts the TEST release key |
| `nix`      | run from `/nix/store/…`                    | its `RELEASE.json`'s, else `0.0.0-dev`           | "update it your way"                                                 |
| `unknown`  | anything else                              | `0.0.0-dev`, order 0                             | "update it your way"                                                 |

Every kind finds and checks releases and says what it found (ADR 0015, open point 8), and every
kind can run `openshrimp hub install` to make a release install beside it.

### 6. The systemd unit

`openshrimp hub install` prints the user unit, and with `--service` writes it, but **never
enables, starts, stops or restarts anything** and **never writes over an existing unit file** (a
different one gets `.new` beside it, with the commands to switch). It asks systemd where the
unit is first and never shadows one loaded from elsewhere. It keeps the owner's unit line for
line and changes only what the launcher needs: `ExecStart=` (the launcher, with the old `serve`
flags), `KillMode=mixed`, `Type=simple`, a `WorkingDirectory=` inside the install root, and the
lines it adds when missing (`Restart=on-failure`, `RestartPreventExitStatus=78`,
`OPENSHRIMP_HOME`, `OPENSHRIMP_BUN` when one was used). It **refuses**, before installing
anything: a relative config, data or state dir (it meant the old working folder, and the command
does not guess); an old `ExecStart=` that runs a shell line or a script, or has flags before
`serve` (the flags would be lost); and, with `--service`, a unit that systemd loads from another
place. The proposal is checked with `systemd-analyze --user verify` before it is printed or
written.

## Alternatives considered

- **A compiled single binary** (`bun build --compile`). One file per target is simple to ship,
  but it would be a build per platform and libc, and the Claude Code binary the brain's adapter
  runs is a program of its own that would have to ship beside it: re-hosting a third party's
  binary, which its terms do not allow. The native speech addon would ride along per platform
  too. The tarball and a pinned runtime have no platform part at all. Not taken.
- **A container image.** The hub works next to the owner's harness and programs (`claude`, the
  connections' programs, `systemd-creds`, the secret store's key) and on the owner's LAN
  (the device listener); a container cuts it off from all of these, or needs so many mounts
  and host settings that it is the machine again. It would also need a container runtime the
  owner may not have. Not taken; it can come later as one more install kind.
- **Nix only.** The development machine runs NixOS, but most owners do not run Nix. A Nix build
  stays supported as the `nix` kind ("update it your way"); it is not the release.
- **semantic-release** for the version. It cannot start below 1.0.0 and expects Conventional
  Commits. The project's own script decides the version from a base
  file and the tags (ADR 0015's amendment).
- **A package manager** (a distribution's packages, Homebrew, npm). A package per distribution
  is a lot of work for a small project; a system package installs as root while the hub runs as
  the owner's user service; and none of them puts a release on trial and goes back by itself. An
  npm package would also run install scripts on the owner's machine, which the install here
  refuses.

## Consequences

- **About 1 GB per installed release:** `node_modules` is about 930 MB (Bun installs both the
  glibc and the musl Claude Code binary on linux-x64: it has no libc filter). Releases on the
  same disk hard-link their packages from Bun's cache, so a second release costs little; the
  cache itself grows by about 1 GB outside the install root and is not pruned.
- **NixOS needs nix-ld** for the official Bun binary (and the speech addon). Without it,
  `OPENSHRIMP_BUN` names a Bun of the same version from Nix; the install and the launcher check
  its version.
- **Launcher changes take effect one restart later,** and only after a release that carries them
  proved itself. A fault in a launcher that shows only under systemd, or after hours, is what
  `launcher.previous` is for (copy it back by hand).
- **Relative paths** in the unit or after `--` are refused, and paths the owner types at the
  launcher are taken from the folder it was started in (`OPENSHRIMP_CALLER_DIR`): nothing is
  ever made inside a release's folder.
- **The lost exit code under bash:** in rare cases bash, run as `sh`, reaps the hub but keeps no
  exit status; the launcher says so and counts it as a failure, never as a signal's exit.
- **Going back restores the code, not the data.** Until a snapshot of the config, data and state
  dirs at the switch exists ([#274](https://github.com/FreshlyBrewedCode/openshrimp/issues/274)),
  the release checklist's rule (readers before writers) is all that keeps the release before from
  meeting a file it cannot read.
- **`mv -T`** (GNU coreutils, busybox) is needed for the atomic switch; the launcher checks for
  it and exits 78 without it.
- **A daily outbound call** to GitHub (no account) on top of ADR 0015's, the same one: the check
  finds hub and firmware together.
- **Every target is an install test.** Today `linux-x64` is tested in CI and was tried on NixOS
  under a systemd user unit (2026-12-14, [releases.md](../agents/releases.md#on-nixos-the-trial-2026-12-14));
  `linux-arm64` is pinned, but only `linux-x64` is install-tested; macOS waits for its service
  manager.

## Built since

- **The system update** ([#237](https://github.com/FreshlyBrewedCode/openshrimp/issues/237)): a
  release hub installs its own update (`openshrimp update install`, the phone's Update, or
  automatic updates), stages the release's firmware, then updates its shrimps; only the
  `release` kind runs it. ADR 0015, "Built: the system update".

## To be built

- **The keys and publishing** ([#238](https://github.com/FreshlyBrewedCode/openshrimp/issues/238)),
  and the desk hub on a release install ([#239](https://github.com/FreshlyBrewedCode/openshrimp/issues/239)).
  Stable releases are built ([#277](https://github.com/FreshlyBrewedCode/openshrimp/issues/277)):
  a stable release's hub tarball is its pre-release's, the same files with the stamp written
  again (ADR 0015's amendment, "Stable releases").
- **A snapshot at the switch** ([#274](https://github.com/FreshlyBrewedCode/openshrimp/issues/274)).
