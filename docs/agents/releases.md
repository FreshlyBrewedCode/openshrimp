# Releases

How OpenShrimp is released through GitHub (epic #227): one version for the hub, its firmware
and the phone app, a pre-release on every merge to main that changes what ships, signed in CI,
found and checked by the hub. This guide grows with the epic: each part has its own section.
The release keys exist since 2026-12-15 ([The keys made](#the-keys-made)); [Key setup with the
owner](#key-setup-with-the-owner) lists the steps around them.

**The decisions** behind it: [ADR 0015](../adr/0015-firmware-updates-over-the-air.md), sections 5
and 6 and its [amendment of 2026-12-14](../adr/0015-firmware-updates-over-the-air.md#amended-2026-12-14-releases-the-keys-and-the-hubs-own-update)
(the version script, the pre-release key, the keys and who holds them, the system update,
stable releases); [ADR 0016](../adr/0016-hub-releases-and-self-update.md) (the hub's tarball,
its runtime, the install root, the launcher and going back, the install kinds, the unit).

## Versions

**One version, the hub leads** (ADR 0015, section 5). A release's version lives in its tag
(`v0.4.0-pre.3`) and in its own files, never in the repository: nothing is committed back to
main, and the versions in `package.json` and `Cargo.toml` stay as they are and mean nothing.

- **The base version** is the file [`scripts/release/base-version`](../../scripts/release/base-version)
  (`0.4.0` to start): the version the next stable release will have. **Raise it with a PR** when
  the next release is to be a bigger step (`0.5.0`, `1.0.0`). It is never below the last stable
  tag (the script refuses, in words), and never below the pre-releases already made since then.
- **Pre-releases** are `<base>-pre.<N>`, the first `0.4.0-pre.1`. N is one past the highest N
  among the pre-release tags since the last stable tag, so it never resets inside a window, not
  even when the base is raised in it: after `0.4.0-pre.3`, a raised base gives `0.5.0-pre.4`,
  which still sorts as newer. A gap or a tag made by hand (`v0.4.0-pre.50`) never puts the next
  release below it (`0.4.0-pre.51`); a result that would not be newer than every tag in the
  window is refused. A release version is at most 24 characters. After a stable release (`v0.4.0`) a new window starts at `-pre.1`; while the base still
  names that release, the pre-releases are on the way to its next patch (`0.4.1-pre.1`).
- **The order** (a u32, what updates are decided by: newer, older, downgrades; never shown) is
  the previous release's plus one, 1 for the first, across both channels. The workflow reads it
  from the previous release's signed index; a stable release after `0.4.0-pre.12` gets a higher
  order than that pre-release.
- **No release for nothing:** a merge that changes nothing that ships (docs, the website, the
  design rounds, CI, tests) makes no release. What ships: `packages/`, `crates/`,
  `integrations/`, `.claude-plugin/`, `scripts/release/` (the base version included), the
  lockfiles, the flake, the toolchain and the workspace manifests, minus `*.test.ts(x)`
  (`ships` in `version.ts`). The comparison (`git diff --no-renames`, so a file moved out of
  `packages/` counts) is with the newest release tag by version (a tag that only looks like one,
  `v1.0.0-rc.1`, never counts), so a change that shipped but whose release failed is released by
  the next merge, whatever that one changes. **For the release workflow:** that holds only if
  the tag is made after the release is published, never before; a failed release then leaves no
  tag, and the next merge picks its changes up.

**The script:** [`scripts/release/version.ts`](../../scripts/release/version.ts). Its core,
`nextVersion({tags, base, previousOrder, shippedChanged})`, is pure and table-tested
(`version.test.ts`, which also runs the CLI on a throwaway repository with a merge commit and a
squash, as main has both). The CLI reads the tags and the diff from git and takes the previous
order from the caller. It needs the full history and the tags (`fetch-depth: 0`): it refuses a
shallow clone, a previous order with no release tag in the clone (the tags are missing, it is
not the first release), and `--previous-order none` when release tags exist.

```sh
nix develop -c bun scripts/release/version.ts --previous-order none   # no release yet
# stdout, for $GITHUB_OUTPUT:      stderr, for people:
#   skip=false                       Next release: 0.4.0-pre.1 (order 1); the first release.
#   version=0.4.0-pre.1
#   tag=v0.4.0-pre.1
#   order=1
```

A merge that ships nothing prints `skip=true`; exit 0 either way. It exits 1 when it refuses (a
base below the last stable tag or below the window's pre-releases, a version not newer than the
window's tags or over 24 characters, an order past the u32, a shallow clone, tags and order
that disagree), with the reason on stderr, and 2 for a wrong call.

**The hub's own version** ([`packages/hub/src/version.ts`](../../packages/hub/src/version.ts),
`{version, order, kind}`) depends on how it was installed:

| Kind       | When                                                                 | Version                                                                                                            | Order         |
| ---------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------- |
| `release`  | the install's root holds `RELEASE.json`                              | the release's (`0.4.0-pre.12`)                                                                                     | the release's |
| `checkout` | a git checkout (`.git` at the root, no `RELEASE.json`; `isCheckout`) | `0.4.0-pre.12+3.abc1234-dev` (3 commits after the newest release tag, by version); `0.0.0-dev` with no release tag | 0             |
| `nix`      | run from `/nix/store/…`                                              | its `RELEASE.json`'s, else `0.0.0-dev`                                                                             | the same      |
| `unknown`  | anything else                                                        | `0.0.0-dev`                                                                                                        | 0             |

`openshrimp --version` prints it (`openshrimp 0.0.0-dev (checkout)`); `serve` says it in its
first line, `/health` and the owner role (`hub.version`, the phone app) carry it, and a firmware
build the hub signs (`device update`, `firmware sign`) is labelled with it unless `--release`
says otherwise: a checkout's version as it is (it ends in `-dev`), a release's with `+dev`
(`0.4.0-pre.12+dev`), so a build is never taken for the release. Only a `release` install will
update itself (a later task); the others are updated their own way. A checkout's order is 0:
it is not a release, whatever tag it is based on.

**This version travels to devices**: in `welcome` (`hub`, at most 32 characters) and in the
version field of the firmware manifests the hub signs (31 bytes). So it is at most 31
characters by construction (`HUB_VERSION_MAX`): a release version is at most 24 (`+dev` makes
28), and a checkout's drops the count of commits, then the commit, when the long form would not
fit (`0.10.0-pre.1234+abc1234-dev`, then `0.10.0-pre.1234-dev`).

## The release index and signing

**What a hub trusts** is a release's index, `release.json`, signed in `release.json.sig`
(format `openshrimp/hub-v1`): the version, the order, the channel, the commit, the protocol, the
lowest hub order that may update to it, and the size and SHA-256 of every file (the hub's
tarball, Bun per target, the firmware per board with its signed `fw-v1` manifest). The schema,
the signature's layout, the caps and `verifyRelease` are in `packages/protocol`
([README, "Releases"](../../packages/protocol/README.md#releases-openshrimphub-v1); Apache-2.0,
so other hubs can check a release too). A hub verifies the bytes as downloaded before it reads
them, and refuses a changed byte, a wrong context, a key it does not know, a wrong key id or an
oversized file, each in words.

**The keys.** Releases are signed by a stable release key or a pre-release key; their public
halves will be compiled into the hub (and, for stable, the firmware). There are two stable keys,
**the primary** (its seed in the protected environment `release`, it signs every stable release)
and **the spare** (its seed kept offline by the owner, it signs only after a rotation): a hub
trusts both, so a release signed by the spare is taken the day it is needed ([Rotating a stable
key](#rotating-a-stable-key)). Each key is trusted for its channels only (`ReleaseKey {public,
channels}`): a pre-release key signs `prerelease` indexes and nothing else, and `verifyRelease`
refuses a stable index it signed; a stable key signs stable indexes only. A key is never in both
lists (`checkKeyLists`, run when the hub loads its keys and in the gate). **For the hub's
check** ([below](#the-hubs-update-check)): the index has no expiry, so a replayed old one still
verifies; it cannot downgrade a hub (the order decides) but can hold updates back, so the check
compares with the newest index the hub has seen. The keys' public halves are in
`packages/hub/src/update/release-keys.ts` ([The keys made](#the-keys-made)). A key is never made,
and no GitHub environment or secret is created, without the owner's yes.

**Test keys never sign a release.** The test vectors (`packages/protocol/release-vectors.json`)
use two made-up keys whose seeds are public on purpose (the ASCII text
`openshrimp/hub-v1 TEST VECTOR 01` and `… 02`). They, the firmware manifest vectors' keys and
the firmware's TEST release key are listed in `TEST_KEY_IDS`: `verifyRelease` refuses an index
signed by one even when it is in the key list (only a test asks for them), and `sign.ts`
refuses to sign with one.

### Making a key (the owner)

```sh
nix develop -c bun scripts/release/keygen.ts --kind prerelease ~/somewhere-safe/prerelease.seed
# Made a signing key. Its seed is in …/prerelease.seed (mode 0600): keep it secret, never commit it.
# key id 1a2b3c4d5e6f7a8b
# public 0123…cdef
# A pre-release key. Its seed goes into the secret PRERELEASE_SIGNING_KEY of the environment …
```

`--kind` is `prerelease`, `stable-primary` or `stable-spare`: every kind is the same Ed25519
key, and the kind only says where its two halves go (the last lines). Without it the tool says
nothing about where.

It writes 32 random bytes as 64 hex characters into the file named, with mode 0600. It never
writes over an existing file, refuses a path inside any git work tree (this repository or
another; `*.seed` is in `.gitignore` as well), and prints the public half
and the key id only. The seed's content is what goes into the GitHub secret; the public half is
what a PR commits.

### Signing (the release workflow)

```sh
export OPENSHRIMP_SIGNING_SEED=…           # from the secret; or pipe it in with --seed-stdin
bun scripts/release/sign.ts key            # key id … / public …: which key this is
bun scripts/release/sign.ts release release.json                    # → release.json.sig
bun scripts/release/sign.ts firmware shrimp-firmware-c6-amoled-2.16.bin \
  --version 0.4.0-pre.3 --order 3 [--min-order n] [--floor n]       # → <image>.manifest
bun scripts/release/sign.ts manifest <file> --out <file>            # its fields, signed again
```

- **The seed** comes from the environment variable `OPENSHRIMP_SIGNING_SEED` (deleted from the
  tool's environment once read, so no child process would inherit it; like any environment
  variable it stays in the process's initial environment, `/proc/<pid>/environ`, while it runs) or stdin (`--seed-stdin`), never from an argument, which a
  process list would show. It is never printed and never written: the tools say the key id
  (`key`: and the public half). `sign.test.ts` runs every command, refusals included, and
  checks that the seed is in none of the output, in hex, upper case, base64 or part, nor in any
  file written.
- **It checks what it signed** before it says so: `release` verifies its own signature and reads
  the index as a hub would (an index that does not read, or is over 64 KB, is not signed);
  `firmware` and `manifest` read the new manifest back and check it against the image.
- `firmware` makes a new `fw-v1` manifest for an image (the hub's `manifestFor` and
  `signManifest`); `manifest` signs an existing manifest's fields with this key (for an image
  that did not change since the release before, or to sign again what a dry run signed with a
  throwaway key).
- Exit 0 when signed, 1 when refused (in words, on stderr), 2 for a wrong call.

## The hub's release tarball

**One tarball for every platform** (ADR 0015, section 6): `openshrimp-hub-<version>.tar.gz`,
made by [`scripts/release/pack-hub.ts`](../../scripts/release/pack-hub.ts). It holds the sources
the hub runs and the built bundles, no `node_modules`, no test and no native binary; the target
installs the dependencies itself from the lockfile the tarball carries. So nothing of a third
party is re-hosted (above all the Claude Code binary the brain's adapter pulls in, 409 MB, under
Anthropic's terms), and the tarball has no platform part: a new target is a Bun pin and an
install test.

```sh
nix develop -c bun run lab:build && nix develop -c bun run app:build
nix develop -c bun scripts/release/pack-hub.ts --version 0.4.0-pre.1 --order 1 --out dist
# Packed dist/openshrimp-hub-0.4.0-pre.1.tar.gz: 227 files, 4.6 MB unpacked, 1.5 MB packed; sha256 …
nix develop -c bun scripts/release/install-test.ts dist/openshrimp-hub-0.4.0-pre.1.tar.gz --port 7975
```

**What is in it**, under one folder `openshrimp-hub-<version>/`, laid out as in a checkout (so
`import.meta.dir` lookups, the speech worker and the adapter work unchanged):

- the root `package.json`, `bun.lock` and `LICENSE.md`, and **every workspace's `package.json`**
  (the lockfile names them all; the lab, app, owner-client and website ship nothing else);
- the sources of `packages/{hub,os,protocol,schema,link}` as git tracks them (a file that is not
  committed does not ship), without tests (`*.test.ts`), `fixtures/`, `scripts/`, `eval/`,
  `tsconfig.json` and `bunfig.toml`, with their data (`generated/`, the scenarios, the tokens,
  `instructions.md`, the link's WebAssembly) and their `LICENSE` and `NOTICE.md`;
- **code only when the hub can load it**: the script walks the imports from the hub's entries
  (`cli.ts`, and `voice/worker.ts`, which it spawns), through relative imports and the
  workspaces' `exports`. What no entry reaches stays out (today the test helpers: `test-kit.ts`,
  the `fake-*.ts`, `index.ts`). A bare import must be a `dependencies` entry of the importing
  workspace, because the target installs with `--production`: a run-time import of a
  devDependency is refused here, not found broken on the target;
- `packages/lab/dist` and `packages/app/dist`, as built by the job: only what a build makes
  (`.html`, `.css`, `.js`, `.json`, `.webmanifest`, `.wasm`, images and fonts), no dotfile, no
  source map, no link;
- `integrations/` and `.claude-plugin/`, so `connect claude-code` takes the plugin from the
  release, not from the public repository;
- **`RELEASE.json`, the stamp** (below).

**It packs HEAD**: the stamp names HEAD's commit (there is no option to name another), and every
file that ships, or that the bundles are built from (the lab, the app and every workspace they
depend on, followed through their package.json files), must match it: changed or untracked
files there are refused (`--allow-dirty` for a trial, never for a release). The bundles
themselves are built by the job from that same tree.

It **refuses** (exit 1, in words) a test file, anything under `node_modules`, the Claude Code SDK,
a native binary (by name: `.node`, `.so`, …; and by its first bytes: ELF, Mach-O, PE), WebAssembly
other than the link's (the bundles carry copies of it), a file over 8 MB, a link or anything else
that is not a plain file, anything in a bundle a build does not make (above), **a build machine's
paths** in any file (a home folder, `/home/<user>/`, `/Users/<user>/`, `C:\Users\`, or a Nix
store path `/nix/store/<hash>-`: the repo is public, and a user name is private; the message
never quotes it), an import as above and missing bundles. A test in the gate runs the same path
check on every committed file that would ship. It then unpacks its own tarball with
`Bun.Archive`, as a hub will, and checks that it reads as a release of that version and order,
never trusts the TEST key, and holds exactly the files packed. **The tarball is reproducible:**
entries sorted by bytes, owner 0, every time the commit's, gzip without a name or time; the same
commit and bundles make the same bytes **with the same Bun** (its gzip, and its bundler for the
bundles).

**The stamp, `RELEASE.json`** (at the root of the unpacked release):

```json
{
  "version": "0.4.0-pre.1",
  "order": 1,
  "channel": "prerelease",
  "commit": "<40 hex>",
  "protocol": 3,
  "runtime": { "bun": "1.4.2" }
}
```

`version.ts` reads `version` and `order` (a root with it is a `release` install, see
[Versions](#versions)); `selfcheck` reads `runtime.bun`. It is not a copy of the signed index:
the index names the tarball's SHA-256, which a file inside the tarball cannot know. Its fields
have the index's names and forms. **Only a checkout trusts the TEST release key**:
`TRUST_TEST_RELEASE_KEY` (`packages/hub/src/update/manifest.ts`) is the development switch
(`TEST_RELEASE_KEY_SWITCH`, mirrored from the firmware) and a git checkout, by the same test the
hub's version uses (`isCheckout` in `version.ts`: `.git` at the hub's root, no `RELEASE.json`,
not in the Nix store). Everything else never trusts it: a release, a Nix package, GitHub's source
archive of a tag, an install whose stamp went missing. The pack step checks this on the unpacked
tarball, and `selfcheck` fails on any install that trusts the key and is not a checkout.

**Next to the tarball**, `openshrimp-hub-<version>.json` holds what the release index needs from
this step: `version`, `order`, `channel`, `commit`, `protocol`, `hub` (`file`, `size`,
`sha256`) and `runtime`: Bun's version and, per target, the official zip's URL and SHA-256,
**read from `flake.nix`** (the dev shell's pins: dev shell and releases stay in step; the SRI
hash becomes hex). Targets: `linux-x64` and `linux-arm64` (Bun's zip is `bun-linux-aarch64`);
macOS comes with its service manager. The zips' sizes are not in the flake: the release workflow
adds them when it downloads each zip and checks its hash. Each field is checked with the
index's own schema ([above](#the-release-index-and-signing), `ReleaseIndex`) before it is
written, so the workflow only joins: the runtime sizes, the firmware, `minHubOrder`, `format`.
It is a workflow artifact, not a release asset.

**Installing on the target** (proven by the install test; Bun 1.4.2):

```sh
cd openshrimp-hub-<version>
bun install --frozen-lockfile --production --ignore-scripts --filter @openshrimp/hub
```

- The frozen lockfile matches with every workspace's `package.json` present and only the
  shipped sources. (Bun 1.4.2 would also accept a missing workspace, with a note; the tarball
  carries them all, so the lockfile is matched as it is.)
- `--filter @openshrimp/hub` installs the hub's 117 packages (308 without it: React, Vite,
  Astro). `--production` leaves out devDependencies, the owner-client among them.
  `--ignore-scripts`: no lifecycle script runs. Without it Bun runs a dependency's install
  scripts when the package is in the project's `trustedDependencies` **or on Bun's built-in
  default trusted list**; with it, neither (checked with a trusted local package's
  `postinstall`). None of the hub's 117 packages needs one today (they declare only `prepare`
  scripts, which never run for a registry package).
- It installs the platform's native packages from npm: the speech addon
  (`sherpa-onnx-linux-x64`, 33 MB) and the Claude Code binary. **Bun has no libc filter**, so on
  linux-x64 both the glibc (409 MB) and the musl (394 MB) Claude Code binaries are installed.
- **Measured** (linux-x64, 2026-12-14): the tarball 1.5 MB (4.6 MB unpacked, 227 files);
  `node_modules` 941 MB of files; the install about 30 s with an empty cache (the download), a
  fraction of a second from a warm one (files are hard-linked from Bun's cache, so a second
  release on the same disk costs little).
- The chain of trust: the signed index names the tarball's SHA-256, the tarball holds
  `bun.lock`, and `bun.lock` holds each package's integrity hash.

**The install test**, [`scripts/release/install-test.ts`](../../scripts/release/install-test.ts),
does what a target does, in a temp dir: check the tarball's size and SHA-256 against the
`openshrimp-hub-<version>.json` next to it before reading it (a hub checks the signed index's),
unpack with `Bun.Archive`, install as above with the Bun
that runs it, run the unpacked hub's `openshrimp selfcheck` (see
[hub.md](hub.md#start-it)), then start its `serve` (`--port`, default any free port) and fetch
`/health` (ok, at the release's version), `/` and `/app/`. Every run of the hub gets temp config,
data and state dirs, no brain and no speech model; the temp dir is removed (`--keep` keeps it).
**CI** runs it on every PR and push (`ci.yml`, job `hub-pack`, linux-x64) on a tarball packed
with a stand-in version (`0.0.0-pre.1`); the release workflow packs with the real one.

**The plugin path:** Bun resolves `import.meta.dir` through the `current` link, so a release's
own idea of its root is the versioned folder; `connect claude-code` registers
`<install root>/current` instead ([Installing a release](#installing-a-release)).

## Guardrails

What keeps the workflows from being turned against a release, without a secret or a GitHub
setting (#233). Everything here is a file in the repo; the settings that would make it binding
(rulesets, environments) are the owner's to make and are listed at the end.

**Actions pinned by SHA.** Every `uses:` in `.github/` names its action by the full commit SHA,
with the version as a comment:

```yaml
- uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
```

A tag or a branch can be moved to other code by whoever controls the action's repository; a
commit SHA cannot. `scripts/check-actions.ts` is part of the gate (`bun run lint` runs it first,
its tests run with `bun test`). It parses every YAML file in `.github/` and every `action.yml` in
the repo (composite actions) and checks each `uses` value wherever it sits and however it is
written (block, `{uses: …}`, `"uses":`, `uses :`): it fails on one that is not a full commit SHA
or names a Docker image without its digest; local actions (`./…`) pass. Comments are not in the
parsed tree, so a second pass finds each pinned value in the file's text and fails when a line
that holds it has no `# <version>` after it (or when no single line holds it). To add or move an
action:

```sh
gh api repos/<owner>/<repo>/commits/<tag> --jq .sha    # the SHA the tag points at now
```

and write `<owner>/<repo>@<sha> # <tag>`. Pin the exact release (`v4.4.0`), not the moving major
(`v4`), in the comment, so the comment says what the SHA is.

**Dependabot** (`.github/dependabot.yml`) opens one grouped PR a week that moves the pins and
their comments to each action's newest release. Only GitHub Actions: Bun, Cargo and the Nix
inputs are updated by hand. Read the action's changes before merging such a PR: it is the one
moment new action code enters CI.

**Least permissions.** Every workflow starts with `permissions: {}` (the token can do nothing),
and each job asks for what it needs: `contents: read` to check out; the website's `deploy` job
`pages: write` and `id-token: write`. Only the two jobs that publish a release (`release.yml`
and `stable.yml`, `publish`) ask for `contents: write`, and they hold no key. No workflow uses
`pull_request_target` or `workflow_run`, and no job a pull request runs gets a secret.
`scripts/release/workflow-guard.ts` (in `bun run lint`) checks all of this on every file in
`.github/workflows/`, a new one included ([The gate](#the-gate)).

**`persist-credentials: false`** on every checkout: the token is not left in `.git/config` for a
later step (or a compromised action) to push with. A job that pushes sets it on its own
checkout, and nothing else.

**Only this repository publishes.** A job that deploys, publishes or runs on a schedule carries
`if: github.repository == 'FreshlyBrewedCode/openshrimp'`, so a fork's copy of the workflows
builds and checks but never deploys the site or runs the weekly jobs on its own account. The
checks (`ci.yml`, the firmware build) carry no such guard: a fork's contributor should see them
run.

**Caches.** GitHub scopes a cache by branch, not by workflow: a pull request's run saves into its
own ref's scope (and reads `main`'s), while anything that runs on `main` (any workflow, any job)
can save an entry that a later run on `main` restores, prefix fallbacks included. So nothing a
release is made of comes from a cache: **a release build restores no cache and saves none**,
neither the Nix store nor cargo's registry and `target/` (it starts cold, from the flake and
cache.nixos.org), and a release's publish step will do the same. Ordinary runs keep their
caches for speed; that a cold build gives the same image as a warm one is what the firmware's
`repro` job checks.

**CODEOWNERS** (`.github/CODEOWNERS`) names the owner for the paths that decide what a release
is and how it is built: the workflows; the release scripts and the gate's `check-*` scripts;
the root `package.json` and `bun.lock`; the keys and the verification of a release and its
firmware (`packages/protocol/src/release.ts`, `packages/hub/src/update/`, `ota.rs`); and what
the firmware image is built from (its flake, toolchain, ESP-IDF patches, `.cargo/config.toml`,
`Cargo.toml`, `sdkconfig.defaults`, the component lock, `build.rs`, `image.sh`). On its own it only makes
GitHub request the owner's review on a PR that touches them (not on the owner's own PRs). It
becomes a gate only with a ruleset that requires a code owner's review, and that cannot work
while agents open PRs as the owner (nobody can approve their own PR): the real gate for a release
stays the release environment's branch policy.

**Settings, not files** (the owner's to make; nothing in the repo makes them):

- a tag ruleset for `v*`: no update, no deletion, creation only by the release workflow;
- the `prerelease` and `release` environments, with their branch policies and secrets;
- a ruleset on `main` (required checks; code-owner review once someone other than the author
  can approve).

A workflow that names an environment that does not exist creates it, unprotected: a job that
names one must not run until the owner has made it (gate it on a repository variable).

## Firmware builds

How a release gets its firmware image, and why the image of the same sources is always the same
bytes (#231; ADR 0015 5.4: the hub tells firmware apart by its SHA-256, so an image that did not
change is not installed again).

**The release build** is `.github/workflows/firmware.yml` with the input `release: true`:

- `SHRIMP_RELEASE=1 cargo build --locked --release --no-default-features` (no TEST release key; `build.rs`
  refuses `SHRIMP_RELEASE=1` with it on), clippy the same way, then `SHRIMP_RELEASE=1 ./image.sh`;
- each board has its own build, artifact and digest. The artifacts `firmware-c6-amoled-2.16`
  and `firmware-s3-amoled-2.16` each hold `shrimp-firmware-<board>.bin` and its `.sha256`
  for 14 days. The workflow reports the digests as `sha256_c6` and `sha256_s3`.
- it is **cold**: it restores no cache and saves none, neither the Nix store nor cargo's
  registry and `target/` (see "Caches" in [Guardrails](#guardrails)); it is never cancelled by a
  push.

A release workflow calls it as a job:

```yaml
firmware:
  uses: ./.github/workflows/firmware.yml
  with:
    release: true
  permissions:
    contents: read
```

and downloads both artifacts into separate directories. Assembly checks each image against
the corresponding build output and checks the chip in its header. A missing build or a mismatch
stops the whole release. By hand: Actions → firmware → Run workflow, tick `release`
(`gh workflow run firmware.yml --ref <branch> -f release=true`).

**Reproducible images.** What made two builds of the same commit differ (absolute paths in panic
locations; the checkout's path hashed into every symbol through `shrimp-core`) and how it is
fixed is in [firmware.md](firmware.md#reproducible-images). `image.sh` refuses an image with a path
of the build machine in it.

**The `repro` job** (same workflow) runs on Mondays and by hand (`-f repro=true`, optionally
`-f against=<commit>`). For each board independently it builds the release image of the commit
(`--locked`) and compares the SHA-256 across builds.

- cold: no cargo cache, an empty `target/`, from a second checkout path (a `git worktree` under
  the runner's temp directory);
- in the usual path on the cache `main` saved, and then **warm**: built again in the same
  `target/` after touching a source of the firmware and of `shrimp-core`, an incremental rebuild
  whatever the cache held;
- with `against`: that commit, cold, in a checkout and `target/` of its own. When `crates/` is
  the same in both (for example a commit that changes only hub code), its image must be the
  same; otherwise it is shown, not compared.

It fails when any two of cold, cache and warm differ, or when `against` changes nothing in
`crates/` and still gives another image. It runs only in this repository.

## A release on GitHub

What a published release looks like, so the hub and the release workflow agree. The names live
in one place, `packages/protocol/src/release.ts` (Apache-2.0; the workflow imports them from
there): `RELEASE_REPOSITORY`, `releaseTag`, `hubTarballFile`, `firmwareFiles`,
`latestReleaseUrl`, `releasesUrl`, `releaseFileUrl`, `RELEASE_DOWNLOAD_HOSTS`.

- **The tag** is `v<version>` (`v0.4.0-pre.3`), on the commit the release was built from. A
  pre-release is published as a GitHub **pre-release**, a stable release as a normal one; a
  draft is never read by a hub.
- **Its assets**, flat, these names exactly:
  - `release.json` and `release.json.sig` (the signed index, [above](#the-release-index-and-signing));
  - `openshrimp-hub-<version>.tar.gz` (the hub, [above](#the-hubs-release-tarball));
  - `shrimp-firmware-<board>.bin` and `shrimp-firmware-<board>.manifest` per board
    (`c6-amoled-2.16` and `s3-amoled-2.16`). Earlier C6-only indexes remain valid for
    verification and comparisons. New pre-releases and stable promotions require both
    boards. To promote an older C6-only build, first ship a new pre-release with both.
  - Bun is not an asset: the index names Bun's own download per target. The
    `openshrimp-hub-<version>.json` part is a workflow artifact, not an asset.
- **How a hub finds the newest:** one request without an account (60 calls an hour per address
  are allowed without one, and a 304 for an unchanged answer does not count):
  - **the stable channel:** `GET https://api.github.com/repos/FreshlyBrewedCode/openshrimp/releases/latest`,
    GitHub's latest release, which is never a draft or a pre-release however many pre-releases
    followed it (a 404 means there is none yet). That one is taken as it is, whatever its
    flags: its signed index decides. A latest marked wrongly is refused by its index (a
    pre-release) or ignored by its order (an older release);
  - **the pre-release channel:** `GET https://api.github.com/repos/FreshlyBrewedCode/openshrimp/releases?per_page=30`;
    among the releases that are not drafts, whose tag is a release tag and that carry both
    `release.json` and `release.json.sig`, the newest of all **by the tag's version**.

  Only that one release's index is fetched. So the newest release must never be published
  before its index and signature are uploaded (a draft first, published last), and a stable
  release must be published as GitHub's latest (the default for a normal release).

- **Downloads** go to `https://github.com/<repository>/releases/download/<tag>/<file>`, which
  GitHub redirects to its storage (`objects.githubusercontent.com`,
  `release-assets.githubusercontent.com`); a hub follows https redirects to those hosts only.

## The hub's update check

Code: `packages/hub/src/update/` (`releases.ts` finds and checks, `checks.ts` runs the daily check
and keeps the state, `settings.ts` the files, `fetch-verify.ts` every download, `verified.ts` what
only a verified index can vouch for, `release-keys.ts` the keys, `cli-updates.ts` the commands).
Commands, settings and files: [hub.md](hub.md#updates-openshrimp-update). It **finds and checks**
releases; a release install installs them with the [system update](#the-system-update) (one Yes:
the hub, then every shrimp), and `openshrimp hub install` installs the hub alone ([below](#installing-a-release)).

- **The keys** are compiled in (`release-keys.ts`): `STABLE_RELEASE_KEYS` (the primary and the
  spare) and `PRERELEASE_KEYS` (the pre-release key). With no key for its channel a hub trusts no
  release and **calls nothing**: there is no answer it could trust ("No release key is built
  into this hub yet …"). Nothing else adds a key: not the config, not the environment, not a
  flag of `serve`. Tests give their own keys to the checking code; the one command that takes a
  key (`update check --dev --from … --key …`) runs on its own, in memory.
- **Channels:** a hub on `stable` (the default) accepts only an index signed by a stable key and
  for the stable channel. A hub on `prerelease` accepts those and pre-release indexes signed by
  a pre-release key, which may sign nothing else. The pre-release channel runs what the main
  branch ships, checked only to come from this repository's CI, with nobody approving each
  release: the switch is the owner's, and says so.
- **Verify before downloading:** the listing, then the signature (72 bytes) and the index (at
  most 64 KB, refused by GitHub's listed size before it is fetched, and cut off while it
  streams); `verifyIndex`; the index's version must be its tag's; only then would anything big
  be fetched. Every download (`fetch-verify.ts`) is https to the release hosts only, follows
  redirects by hand to those hosts, enforces a size cap while it streams, and gives up a body
  that stops coming (the time-out covers the whole request) in its own sentence.
- **What a download is checked against comes only from a verified index:** `downloadVerified`
  takes a `VerifiedAsset`, which only `hubAsset`, `runtimeAsset` and `firmwareAsset` make, and
  only from a `VerifiedIndex`, which only `verifyIndex` makes (`verified.ts`). Both are branded
  types, frozen, and checked at run time, so the install (J) and staging firmware (K) cannot
  pass a size or hash from anywhere else by accident. The file is kept only when its size and
  SHA-256 match.
- **Never backwards, never held back by a replay:** the hub keeps the newest verified index it
  has seen per channel (version, order, commit) in its update state. An index with a lower
  order than that is ignored and logged ("an old index served again, or a release taken
  back"); what was seen stays available. **"Update available" means an order above the running
  hub's.** A checkout or a build without a release stamp has order 0, so it is compared by the
  release tag it is based on (its version, `0.4.0-pre.12+3.abc1234-dev`, names it): a release
  newer than that tag is "update available: …, update it your way" (ADR 0015, open point 8);
  with no release tag behind it (`0.0.0-dev`), the hub says that a release exists and that how
  old this checkout is cannot be told. A release install is told that one Yes updates the hub,
  then every shrimp (`openshrimp update install`, or Update in the phone app).
- **The daily check** is on by default (ADR 0015, open point 12) and runs in the hub's scheduler
  (`schedules/hub.updates.json` in the data dir) at `04:00` plus a number of minutes from the
  hub's id (the same every day, different per hub, so hubs do not all call at once), or at the
  time the settings give, in the hub's local time: **once a day, and a missed check is caught up
  once at start** (a hub that was down at that time checks once when it starts, however many
  days it missed). One switch turns it off. **The outbound call:** `GET` to `api.github.com`
  (the latest release, or the list on the pre-release channel) with `If-None-Match` (the last
  answer's ETag for that address), then, when a release is there, two small files from
  `github.com` (the index and its signature, through GitHub's redirect). No account, no cookie;
  the `User-Agent` is `openshrimp-hub/<version>`. **A failed check** (no answer, a refusal, the
  rate limit) says so in one line, in the log and the state, and waits for the next day: no
  retry. "Check now" (CLI, phone) reaches GitHub at most once a minute, whatever the channel.
- **Never in the hub's way:** nothing in the check stops or delays the hub's start. A daily
  check that cannot be scheduled (a read-only `schedules/` folder, a full disk) is one line in
  the log and in `serve`'s banner; the hub runs without it and "Check now" still works. A
  broken `updates.json` the hub cannot set aside is logged once per change of the file.
- **A phone set to not trusted** (`device trust <name> off`) may tighten the update settings
  but not loosen them (ADR 0014): it cannot switch to pre-release or turn automatic updates
  on.
- **Automatic updates** (`automatic`, off): after the daily check, at its time, the
  [system update](#the-system-update) runs without a question. A phone set to not trusted
  cannot turn them on.
- **`openshrimp update verify-dir <dir> --key <public key>`** checks a folder holding a
  release's files as a hub would (the index's signature; the tarball and every image by name,
  size and SHA-256; each firmware manifest signed by the key, for its image, with the index's
  first-shipped version and order) and exits 0 or 1 with a sentence per problem. The release
  workflow's dry run runs it on what it is about to publish, with the dry run's key. A `--key`
  given there is trusted for the channel the index names; without one, the built-in keys.
- **Trying a release before any is published:** `openshrimp update check --dev --from <dir|url>
--key <public key> [--channel stable|prerelease]` (pre-release by default) checks a release in
  a folder (a workflow artifact) or at an address (plain http only on loopback) with a key of
  your own. It reads no setting, keeps no state and reaches no running hub, and refuses
  `--config-dir` and `--data-dir`.

## Installing a release

Code: `packages/hub/src/update/` (`install.ts` the steps, `install-root.ts` the layout, the trial
and launch records and pruning, `zip.ts` Bun's zip, `health.ts` the health mark, `cli-hub.ts` the
command). **One path for every install:** the first one (`openshrimp hub install`, from a
checkout or from any hub) and, later, a release hub's own update take the same steps. The
command, the unit and its output: [hub.md](hub.md#installing-the-hub-from-a-release-openshrimp-hub-install).

**The install root** (`OPENSHRIMP_HOME`, else `~/.local/share/openshrimp-hub`,
`$XDG_DATA_HOME/openshrimp-hub`); it holds code and runtimes only, never the owner's config,
data or state:

```
<install root>/
  launcher                  the launcher (POSIX sh): the first install's, then that of each release
                            once it proved itself and passed its own trial (never one on trial)
  launcher.previous         the launcher before the last one put in place (only that one is kept)
  launcher.from             the release the launcher came from (`<version> <order>`)
  launcher.pid              the launcher that runs (pid and start time: one per install root)
  releases/<version>/       one unpacked release each, with its node_modules (about 930 MB)
  runtimes/bun-<version>/bun  Bun's official binary for this machine, from the release index
  current -> releases/<v>   the release the launcher starts (a relative link)
  previous -> releases/<v>  the release to go back to
  trial                     version=, from=, crashes= while `current` is on trial (key=value: sh reads it;
                            written durably); failed=<why> once it failed with nothing to go back to
  launch.json               the launcher's last outcome: {"v":1,"writtenBy":"launcher","outcome",
                            "version","from","why","at"}; `at` in seconds
  health/<version>.ok       written by the hub once it is healthy; only the hub writes it
  install.lock              one install at a time (the process id and a token; a dead process's lock is
                            taken over only while it still says the same, and is ours only if it says our token)
```

**The steps**, in this order; a failure at any of them leaves the running hub and `current` as
they were, removes what the install made, and names its step (`check`, `lock`, `download`,
`runtime`, `unpack`, `dependencies`, `selfcheck`, `switch`):

1. **A verified index only, one release at a time.** `installRelease` takes a `VerifiedIndex`
   (`verified.ts`) and fetches every file as a `VerifiedAsset` made from it. Under the install
   lock it refuses, before any download: a release that is current already; **any install while
   a release is on trial** (`trial` names `current`: it proves itself or goes back first);
   **any install while `current` has not proved itself** (no health mark: installed, but not run
   under the launcher for 2 minutes yet), except over a release that **failed its trial with
   nothing to go back to** (`failed=` in `trial`: the launcher starts it no more, and an install
   over it is the way out; it is not on trial then, as at a first install); one whose folder
   exists (never installed over: the message names the folder and the case, "went back on …"
   when `launch.json` says so, else "an install was cut short at its switch", and deleting the
   folder allows it again); one not newer (by order) than the current; and one whose
   `minHubOrder` is above the current's order ("install the releases between first"). So
   `previous` is only ever a release that proved itself, and the release that runs is always
   `current`. A trial record for a release that is not current, found under the lock, is what an
   install cut short before its switch left: it is removed.
2. **Download** the tarball (`downloadVerified`: size and SHA-256 against the index before
   anything reads it) and, when `runtimes/bun-<v>/bun` is not there yet, **Bun's official zip**
   for this target (`linux-x64`, `linux-arm64`) from the index, checked the same way. Bun's
   archive support reads no zip, so `zip.ts` reads it (one stored or deflated entry, its CRC-32
   and size checked; multi-part, zip64 and encrypted zips refused): the one `<folder>/bun`
   becomes `runtimes/bun-<v>/bun` (0755) only once its `--version` is the index's.
   `OPENSHRIMP_BUN=<path>` names another Bun of the same version (one from Nix, say) and nothing
   is downloaded; another version is refused, in words.
3. **Unpack** with `Bun.Archive` into a new folder, `releases/.new-<version>-<random>`, never
   over an existing one. Every entry must lie under the one top folder
   `openshrimp-hub-<version>/` (no `..`, no absolute path, no other top folder): one that does
   not refuses the whole tarball. Each file is written by the install itself (create-only),
   so a link in the tarball is never followed; at most 20,000 files and 256 MB. The stamp
   (`RELEASE.json`) must name the index's version, order and Bun.
4. **Install the dependencies** with the release's Bun and exactly the flags the install test
   proves: `bun install --frozen-lockfile --production --ignore-scripts --filter @openshrimp/hub`
   (15 minutes at most), in the hub's environment without any `OPENSHRIMP_*` variable, and with
   `OPENSHRIMP_CONFIG_DIR`, `OPENSHRIMP_DATA_DIR` and `OPENSHRIMP_STATE_DIR` pointed at an empty
   temp folder (removed afterwards): new code never sees this machine's dirs before it is on
   trial.
5. **`selfcheck`** with that Bun, in the same environment: it must pass and say `(release)`. The
   release's launcher must read under `sh -n`.
6. **Switch:** the folder becomes `releases/<version>`; when a release ran before (it proved
   itself, above), `previous` names it and `trial` is written (`version`, `from`, `crashes=0`);
   the first install puts the launcher in place (0755), later ones leave it ([The
   launcher](#the-launcher): a new release's comes once it proved itself); `current` is pointed
   at the new release with a rename of a new link (atomic: `current` is always one release or
   the other). A release hub then exits 75 ("start the new current"); `hub install` says how to
   start it.
7. **Prune:** the newest two releases are kept, plus `current`, `previous` (the release that
   ran) and the newest release that proved itself, with the runtimes they name; older releases,
   unused runtimes, their health marks and any leftover from an interrupted install go. `current`
   has switched by then: a prune that fails is logged, and the install is done all the same (the
   next one prunes again).

A failed or refused install removes only what it made (its downloads, its staging folder, an
empty `downloads/` it created), and only once it holds the lock: one refused because another
install runs leaves that install's files alone.

**Measured** (linux-x64, 2026-12-14, on the NixOS machine): a first install with an empty Bun
cache about 40 s (Bun's 37 MB zip, then the dependencies in about 30 s); the next release a
second or two (Bun is there, the packages are hard-linked from Bun's cache). **Bun's cache grows
by about 1 GB outside the install root** (`~/.bun/install/cache`, or `BUN_INSTALL_CACHE_DIR`):
the packages a release installs are kept there, and hard-linked into each release on the same
disk. Pruning does not touch it; `bun pm cache rm` empties it.

**The plugin path:** `connect claude-code` run through the launcher (`<install root>/launcher
connect claude-code`) registers `<install root>/current`, unresolved: the launcher passes
`OPENSHRIMP_HOME` and `OPENSHRIMP_LAUNCHER=1`, and the hub takes the root from there, not from
`import.meta.dir` (which Bun resolves through the link to `releases/<version>`). So the
registration follows each switch and survives pruning.

**Only the `release` kind installs itself** (ADR 0015): a checkout, a Nix build or an install
the hub cannot place is updated the owner's way. Deciding when a release hub updates itself
(the daily check, automatic updates, "Update now") is the next task of the epic; today
`openshrimp hub install` is the way in, and the way to the next release.

## The launcher

[`packages/hub/launcher/launcher.sh`](../../packages/hub/launcher/launcher.sh), plain POSIX sh
(shellcheck runs on it in the gate, and its tests run it under `sh` and under `dash`): a broken
release or a broken runtime cannot break the way back. The unit runs
`<install root>/launcher serve <the owner's flags>`.

- **It runs `current`** with its runtime as a child, **in the release's own folder**
  (`releases/<version>`; the launcher itself stays in the install root), waits for it, and exits
  with its code. Bun reads `.env` and `bunfig.toml` (a `preload` runs code) from the folder it
  starts in, so a checkout's folder as the unit's `WorkingDirectory=` would hand the release the
  checkout's settings and unsigned code. A release ships neither file: the folder holds what
  the verified tarball held and its dependencies, so no `bunfig.toml` applies but the owner's
  global one (`~/.bunfig.toml`). Every other command runs there too.
- **SIGTERM, SIGINT and SIGHUP all reach the hub as SIGTERM.** sh starts a child in the
  background with SIGINT ignored (until the hub sets its own handler, a few seconds into its
  start), and the hub has no handler for SIGHUP; SIGTERM it always takes as "stop cleanly". The
  unit has `KillMode=mixed`: systemd signals the launcher, the launcher the hub. It reads the version `current` names once per start and
  starts that release by its own folder (`releases/<version>/…`), so a switch between the two
  steps cannot run a release without its trial, or with another release's runtime.
- **The runtime:** `runtimes/bun-<v>/bun` for the Bun the release's `RELEASE.json` names, or
  `OPENSHRIMP_BUN`. A runtime whose `--version` is another one is refused, in words; a missing
  one says what to set (`Environment=OPENSHRIMP_BUN=<path>` in the unit; `hub install` writes
  that line when it used one).
- **Exit 75** from the hub means "start the new current", but only when `current` or the trial
  record changed since that start: a 75 with nothing switched counts as an exit before the mark
  on trial, and outside a trial ends the launcher with 1 (systemd's `RestartSec` is the
  back-off).
- **Never a restart loop:** it waits `OPENSHRIMP_START_GAP` seconds (2; at least 1) before every
  start but the first, whatever the exit code.
- **A stop before a start** (SIGTERM while it checks the runtime, waits between starts or goes
  back) ends the launcher; the hub is not started. One that comes as the hub starts is passed
  to it.
- **One launcher per install root** (`launcher.pid`: its pid and start time, so a pid that is
  another process's by now does not count). A second `launcher serve` (one run by hand beside
  the service) says so and exits 78: two would count the same trial twice, and one could move
  `current` under the other. A launcher killed outright leaves its file, and the next one takes
  it over; so does one whose file names its own pid (after a reboot the same pid, even the same
  start time, can come again: that file is from a launcher before it). Other commands need no
  lock. Left as is: two launchers that start at the very same moment over a stale file can both
  take it over (one checks the file still says the same, the other removes it and writes its
  own, the first then removes that); systemd starts one, so it takes a launcher run by hand at
  that moment.
- **On trial** (`trial` names the release `current` points at): the hub has 5 minutes from each
  start to write `health/<version>.ok` (it takes up to 3 to start serving, then the 2 minutes
  of "healthy" below). The time is counted in the launcher's own one-second
  ticks (a ticker signals it every second), never on the wall clock, so a clock that jumps
  cannot end a trial. A hub that ends just as a tick comes keeps its own exit code; in the rare
  case bash as sh loses it altogether (it reaped the hub but keeps the job as running), the
  launcher says so and takes it as a failure (1), never as the signal's code.
  When the mark is there the trial is over: `trial` goes (only while it still names that
  release: a record an installer wrote since stays), `launch.json` says `updated`. **A lost record does not make a release proven:** a `current` without a mark whose
  `previous` (another release) has one is on trial even when no record names it (one cut short
  by a crash of the machine, a full disk), counting its exits from nothing. The record is written
  durably: a temp file, flushed (`sync`), renamed, the rename flushed.
- **Its own changes take effect one restart later.** An install never replaces the launcher
  (but the first). A release brings its launcher once it proved itself: the hub, when it writes
  its health mark (or at a later start, when the mark is there), puts the release's
  `launcher.sh` in place if it differs and passes its own trial (`launcher-check.ts`: `sh -n`,
  then three runs in throwaway install roots, each from a copy of it inside that root, with a stand-in hub and short times: a release
  that becomes healthy is recorded as updated; one that exits twice, and one that never writes
  its mark, go back to the release before), with a rename (the running launcher keeps the file
  it started from). The launcher it replaced stays as `launcher.previous` (one, not a history).
  Only from a release newer (by order) than the one the launcher in place came from
  (`launcher.from`, written by the first install and each adoption): going back to an older
  release, by the launcher or by hand, never brings its older launcher back. So the one part that
  is never on trial is replaced only by a launcher that came with a good release and was seen to
  go back. What that trial does not cover (a fault that shows only under systemd, or after
  hours) `launcher.previous` is for: copy it back over `launcher`.
- **`mv -T`** (GNU coreutils, busybox) is how it replaces `current` in one step. It checks for
  it when it starts serving and, without it, says so and exits 78 rather than fail half-way
  through a switch.
- **Any other command** (`<install root>/launcher update status`, `… connect claude-code`) runs
  the current release's CLI once, with the same runtime and environment, and no trial logic.
- **What the owner typed is meant from where the launcher was started.** The launcher says that
  folder in `OPENSHRIMP_CALLER_DIR` before it moves to the install root, and makes a relative
  `OPENSHRIMP_BUN` full from there. The hub's CLI, under the launcher, reads from there in one
  place (`update/caller.ts`, before anything else): a relative `OPENSHRIMP_CONFIG_DIR`,
  `_DATA_DIR`, `_STATE_DIR` or `OPENSHRIMP_SECRETS_KEY_FILE`, and the path flags (`--config-dir`,
  `--data-dir`, `--wifi-password-file`, `--from` unless it is an address), also after `--`; every
  command but `serve` then runs in that folder (`launcher update verify-dir ./dist`). So nothing
  is ever made inside a release's folder.
- **Exit 78** when there is nothing it can run (no `current`, a runtime refused outside a
  trial, a failed trial with no release to go back to, another launcher on the root); the unit's `RestartPreventExitStatus=78`
  keeps systemd from starting it again and again.
- `OPENSHRIMP_TRIAL_SECONDS`, `OPENSHRIMP_STOP_SECONDS` (20: how long a hub may take to stop
  before SIGKILL) and `OPENSHRIMP_START_GAP` exist for the tests.

**Healthy** means: `/health` answers on loopback, ok and at the release's version; the data dir
opened; the brains were made (whether or not one is configured); and the hub has been up 2
minutes. The hub checks this itself (`health.ts`, `watchHealth`, only when it runs under the
launcher from a release) and writes the mark; it says so in the log ("release: … is healthy
(health mark written)").

## Going back

The launcher goes back to `previous` when the release on trial:

- **exits twice before its mark** (a crash; an exit 75 or a stop by a signal does not count:
  `systemctl stop` during a trial stops the hub, and the trial goes on at the next start);
- **is not healthy within 5 minutes** of a start (it stops the hub first: SIGTERM, then SIGKILL
  after 20 s);
- **cannot run with its runtime** (a missing or other-version Bun);
- **cannot have its exits counted:** when the trial record cannot be written after an exit (a
  full disk), it goes back at once rather than start a release again whose crashes it cannot
  count.

An exit 75 with nothing switched counts as an exit before the mark. Going back points `current`
at `previous` (a rename), drops `trial` (while it names the release tried), writes `launch.json`
with `outcome: "went-back"` and `why` (`crashed`, `no-health`, `runtime`, `record`) and starts
the release before (which proved itself: an install refuses anything else). When `previous` is
missing or names the release tried, it goes back to the newest release here that proved itself
(a health mark, by order), and says so. **That hub says why:** at start in the log and the banner ("Went back from 0.4.0-pre.3
to 0.4.0-pre.2: it stopped twice before it was healthy."), in `openshrimp update status` ("Last
hub update: …") and on the phone (`updates` topic, `hubUpdate`). A release that went back stays
on disk (until pruned) and is never installed over. When `current` cannot be pointed back (a
read-only or broken root), the launcher runs `previous` from its own folder all the same for as
long as it runs (and says so); the next launcher tries again. With no `previous` the launcher
records `failed`, keeps the trial record marked `failed=<why>` (so the next start does not take
the release for a proven one: it says so and exits 78 again), and exits 78. At each start it
looks again for a release that proved itself (one put back by hand) and goes back to it. **The
way out** is said by the launcher, by `openshrimp update status` and by `openshrimp hub install`
(which exits 1 then, not "already the current release"): find why in the hub's log
(`journalctl --user -u openshrimp-hub`); then remove `<install root>/trial` and restart the
hub to start that release once more (not on trial), or install a newer release. A success says "Updated to … from …; it proved itself healthy." the same
way.

**Data across a going back:** the release before reads what the new one wrote, so a stored file
is readable by the version before its writer ([hub.md](hub.md#the-data-dir), "Older readers").
Going back restores the code, not the data: a snapshot of the config, data and state dirs at
the switch, restored on a going back, is
[#274](https://github.com/FreshlyBrewedCode/openshrimp/issues/274).

### Before a release: stored data

A line of the release checklist, for every release until each store has its own guard: **does
this release write anything the release before cannot read?** Tokens (`tokens.json`), pairings
(`devices.json`), the secret store, the scheduler's files, the apps' manifests, stores and
runtime records, the update settings and state, and the connections are checked by hand
against the release before; only the agents' documents are checked by code today (`format.ts`).
If one does, its reader ships in this release and its writer in the next. Until the snapshot of
[#274](https://github.com/FreshlyBrewedCode/openshrimp/issues/274) exists, this rule is all that
keeps a going back from meeting files it cannot read.

## The system update

Code: `packages/hub/src/update/system.ts` (the run), `stage.ts` (the firmware), `updates.ts`
(each shrimp's update, unchanged, with a hook for the run). Commands:
[hub.md](hub.md#the-system-update). Decisions: ADR 0015, "Built: the system update".

1. **The Yes:** `openshrimp update install [version]`, the phone's `updates-start {version}` (a
   trusted phone; the version it was shown), or automatic updates after the daily check. Only a
   `release` install under its launcher runs it; any other kind refuses in words, and nothing
   runs for its shrimps either.
2. **The index** the check verified (or a check now). **The channel rule** (`channel.ts`): a
   pre-release only while the hub follows the pre-release channel at that moment, checked here,
   in staging and again before the install or the shrimps, and after the install: before the
   restart, before the firmware is put in place and before every offer to a shrimp (a run on a
   pre-release ends once the hub follows stable; its firmware goes to no further shrimp, even
   once it is in place; `device update` by hand and a shrimp's own lifeline request stay); a
   channel switch forgets what was found and a Later. Never backwards: a release older than the running hub is refused. A
   release whose folder is already in the install root is refused here (the installer never
   installs over it).
3. **The firmware, staged** (`<data dir>/firmware/staged/<version>/`): each board's image named
   by the verified index, downloaded as a `VerifiedAsset`; its manifest must be signed by a key
   of the index's channel (a stable index: a stable key; a pre-release: a pre-release key; a
   TEST key never), for exactly that image, board, order and first release, in a protocol this
   hub serves. **A pre-release's manifest is signed again with the hub's firmware key** (no
   shrimp trusts or contains the pre-release key); a stable one goes out as the release key
   signed it. A failure here changes nothing. Putting it in place later moves the image, then
   the manifest (the commit point); a start finishes a move a crash cut short for the release
   it runs, and undoes one for another release.
4. **The hub:** installed beside the running release, `current` switched, the run written
   (`restarting`), exit 75. The launcher starts the new release on trial.
5. **The new hub** finds the run in `updates/state.json`, says it runs on trial, and waits for its
   own health mark (polled every 5 s, for 7 minutes at most: then the run ends in words). Then
   the staged firmware becomes the hub's own
   (`<data dir>/firmware/`) and the shrimps' turn begins. **If the launcher went back**, the
   release before finds the run, reads `launch.json` for why, drops the staged firmware and ends
   the run `went-back`: no shrimp was touched.
6. **The shrimps, one after another** (pairing order, once the hub's firmware key was read),
   each offered its own image with `origin` `owner`. The hub selects by the model in the
   device hello (`shrimp-c6` or `shrimp-s3`) before comparing the image digest and order.
   With multiple images, an unknown model is skipped. A refusal is recorded for that device
   and the next device gets its turn. The hub offers only upgrades (never sideways or
   down; with automatic updates, not a shrimp that does not say its order). Proven: updated.
   Rolled back: **the run stops** there, and says how to update the rest (firmware only). Away,
   below the power rule, busy: it waits at the back (offered again when it signs in, and while
   connected after 15, 30, 60 minutes, then hourly); the run is `waiting` when only those are
   left, for as long as it takes.
7. **Remembered:** a release that went back, did not prove itself, was refused or failed its
   install here, or that a shrimp went back from, is held back (not asked about, not installed
   automatically) until a newer release; by hand it may be tried once more. Not a fault of this
   machine (`ENOSPC`, `EIO`, `EROFS`, `EACCES`, …: said as such), and not a release whose health
   mark came after the 7 minutes (dropped from the memory once the hub runs it, proven).

**Stored data:** the run is the `system` field of `updates/state.json`, with its own `v` (1),
read field by field (a run that does not read is no run, logged once); the release before keeps
the field when it writes the file (it keeps unknown fields). A `system` in another format (a
newer release wrote it) is no run and is left as it is until an update is started (by the
owner or by automatic updates) or held, which writes over it.

**Tests:** `system-e2e.test.ts` (the launcher with fake hubs on a temp install root, the fake
GitHub, the fake receiver's shrimps: one Yes from N to N+1 then two shrimps; a shrimp that goes
back stops the rest; a hub that goes back touches no shrimp; automatic at its time),
`system.test.ts` (waiting shrimps and the back-off, one run at a time, a restart at every step,
the stored field, Later, Cancel, the install kinds, the channel rule, only up, the memory of
failed releases, the way on after a stop, the bounded proof), `stage.test.ts` (the keys, the
re-signing, the channel rule).

## On NixOS (the trial, 2026-12-14)

What a release install does on the NixOS development machine, tried with a packed pre-release
(signed with a throwaway key), a temp install root and temp config, data and state dirs, in
scratch systemd user units:

- **The official Bun binary runs**, from a shell and under a systemd user unit, through nix-ld
  (`/lib64/ld-linux-x86-64.so.2` is nix-ld's; the user manager has `NIX_LD` and
  `NIX_LD_LIBRARY_PATH`). It also ran with both unset (nix-ld's default library set). Its
  `--version` is the flake's 1.4.2 and its zip's SHA-256 the flake's pin.
- **The speech addon loads** under a user unit (`sherpa-onnx.node`, `libsherpa-onnx-c-api.so` and
  `libonnxruntime.so` mapped), with nix-ld's variables and without them.
- **The hub from the release** under `launcher serve --port 7975` answered `/health`, `/` and
  `/app/` (and the bundles' files), no brain, no speech model; it wrote its health mark 2
  minutes after start.
- **An update** (`hub install` of the next release while the first ran): the running hub went on
  untouched; `systemctl --user restart` started the new one on trial, which proved itself
  ("updated"). **A going back:** a third release made to crash at start exited twice; the
  launcher went back within a second, and the hub it went back to said why in its log and in
  `update status`. A stop through systemd passed SIGTERM through and the hub stopped cleanly.
- A machine **without nix-ld** cannot run the official binary: `OPENSHRIMP_BUN` names a Bun 1.4.2
  from Nix (the launcher and the install check its version), and the speech addon would need
  its libraries the same way.

## The release workflow

`.github/workflows/release.yml` (#234) runs on every push to `main`, by hand (`gh workflow run
release.yml --ref <branch>`), and on pull requests that touch it, `firmware.yml` or
`scripts/release/`. Pull requests and manual runs stop after the dry runs. A push to
`main` that changes what ships also publishes a signed pre-release when the gate is enabled.
Wait for that run before merging again. Publication requires the commit still to be the tip
of `main`. Each build leaves the artifact `release-<version>` for one day.

| Job              | Does                                                                                                                                                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan`           | A full clone with tags. The newest release tag (`assemble.ts tags`); with one, its `release.json` and `.sig` from GitHub, checked with the keys the hub compiles in, give the previous order (`assemble.ts order`; none yet: `none`). Then `version.ts`: the version, or `skip`.                    |
| `firmware`       | `firmware.yml` with `release: true` ([Firmware builds](#firmware-builds)): cold, no cache, no TEST release key; one artifact for each of the C6 and S3.                                                                                                                                             |
| `hub`            | The lab and the phone app built, the hub packed with the real version and order (`pack-hub.ts`), the install test; the artifact `hub-<version>` (3 days).                                                                                                                                           |
| `assemble`       | Bun's zips downloaded for their sizes; `assemble.ts prepare`, then a throwaway key, `sign --dry-run`, `assemble.ts verify` and, last, `openshrimp update verify-dir`; `publishable` tried; the artifact `release-<version>`.                                                                        |
| `stable-dry-run` | `promote.yml` on that artifact: the stable release `stable.yml` would make from it, signed by a second throwaway key, checked as a hub on the stable channel checks it; the artifact `stable-<version>` ([A stable release](#a-stable-release)).                                                    |
| `sign`           | **Gated.** After both dry runs, in the environment `prerelease`, read-only: checks the artifact is this run's and that it comes next, signs it again with the pre-release key (`--for prerelease`), checks it with the hub's keys, and hands on **only the signatures** (a job output).             |
| `publish`        | **Gated.** No key, `contents: write`, in the group `release-publish`: puts the signatures onto the same artifact, checks it with the hub's keys (`verify --trusted`, then `verify-dir`), checks once more that it comes next, publishes a GitHub pre-release; the tag is made when it is published. |

**What a merge cost with the C6 alone** (measured on #234's runs, 2026-12-14): a merge that changes nothing that
ships ends after `plan` (about 1.5 minutes). One that ships runs a cold firmware build (6 to 8
minutes) and the hub (1.5) in parallel, then `assemble` (1.5): about 9 to 11 minutes from push
to artifact, and about 11 minutes of runner time.

**Concurrency:** pushes to `main` share one group, `release`, never cancelled. GitHub keeps one
waiting run per group and cancels the older waiting one when a newer one comes; for pushes that
loses nothing (the newer run releases everything since the last tag). Every other run (a pull
request, a run by hand, on `main` too) has a group of its own, so a dry run never waits for a
release nor gets a waiting push run cancelled; `firmware.yml`'s release builds are grouped per
run for the same reason.

**`scripts/release/assemble.ts`** holds every decision; the workflow only moves files
(`assemble.test.ts` covers it with fixtures). It takes a release's names (`release.json`,
`release.json.sig`, `releaseTag`, `hubTarballFile`, `firmwareFiles`) from
`packages/protocol/src/release.ts`, as the hub does ([A release on GitHub](#a-release-on-github)).

- `prepare` joins the hub's index part (`openshrimp-hub-<version>.json`) with the sizes of Bun's
  zips (each checked against the SHA-256 `flake.nix` pins), `minHubOrder` (0: any hub may
  update to it) and the firmware, and writes the release's folder **unsigned**: draft manifests
  (zeros for the key id and signature), no `release.json.sig`. It refuses a hub packed from
  another commit than the run's, an image that is not its `.sha256`'s or is named for another
  board, and a previous release that does not verify, is not the release its tag names, or is
  not older.
- **Firmware that did not change keeps its manifest.** The image's SHA-256 is compared with the
  previous release **of the same channel** (the newest pre-release, downloaded with its index and
  manifests, its index checked with the hub's keys): the same image keeps that manifest's fields
  (the release it first shipped in, and its order), and `release.json` names them
  (`firstShipped`, `order`); it is signed again, which with the same key gives the same bytes
  (Ed25519 is deterministic). A changed image, no previous release, or a previous release on the
  other channel gives a new manifest with this release's version and order. With no release yet
  only the second path runs in CI; the first is covered by the tests.
- `sign <dir> --for stable|prerelease` signs every manifest's fields and then the index with one key (the seed from
  `OPENSHRIMP_SIGNING_SEED` or `--seed-stdin`, as `sign.ts`: read once, deleted from the
  environment, never printed or written). It refuses a manifest that disagrees with the index or
  its image. Signing a signed folder signs it again: that is how `sign` turns the dry run's
  folder into the release. `--dry-run` writes `DRY-RUN.txt` into it; without it, the note is
  removed. **`--for`** names the channel of the key the job holds: a folder of the other channel
  is refused, and so is a key the hub lists for the other channel (a pre-release key never signs
  a stable release, a stable key never a pre-release), before anything is written.
- `verify <dir>` checks the folder as a hub would (the signature first, `verifyRelease`, test keys
  never; every file's size and SHA-256; each manifest signed by the index's key, for its image
  and board, with the index's `firstShipped` and `order`) and adds what the hub's
  `openshrimp update verify-dir` does not: **no file the index does not name** (a dry run's
  folder, with `DRY-RUN.txt`, passes only with `--dry-run`) and the tarball's `RELEASE.json`
  against the index. The workflow runs both, `verify-dir` last. `--key <hex>` is a pre-release
  key's public half, `--stable-key <hex>` a stable key's (the dry runs' throwaway keys);
  `--trusted` takes the keys the hub compiles in (`release-keys.ts`), **both lists, each for its
  own channel**: `STABLE_RELEASE_KEYS` (the primary and the spare) for stable indexes,
  `PRERELEASE_KEYS` for pre-releases.
- `publishable <dir>`: **in order, or not at all.** A run's artifact lives a day, and a run can
  be re-run within it: run A fails at `publish`, run B publishes a newer release, someone re-runs A. So
  `sign` before it signs, and `publish` again inside its group, list **every** release tag of
  the remote (merged into this commit or not), read the newest release's signed index (verified
  with the hub's keys), and refuse unless this release's tag is new, its version is above the
  newest's, its order is exactly the newest's plus one (1 when there is none) and this run's
  commit is **main's tip now**. `assemble` tries the same check on every run, without main's tip.
- **Tag names are matched exactly.** `git ls-remote origin 'refs/tags/v*'` matches a pattern
  against the **end** of a ref's name, so a tag `x/refs/tags/v9.9.9` passes it and, cut after
  `refs/tags/`, reads as `v9.9.9`. The workflows list every ref (`git ls-remote --tags --refs
origin`) and `assemble.ts` (`remoteTagNames`) keeps only `refs/tags/v…` with no further slash;
  main's tip is the line whose name is exactly `refs/heads/main`.
- **The order cap:** an order more than `RELEASE_ORDER_STEP_MAX` (10 000) above the order
  counted from is refused: by the hub, **its own installed order only** (`knownOrder`), and by
  the tools, the release before. Releases count up one by one; 10 000 is 27 years of a release a
  day, and a key that leaked can push the order by at most that much per release a hub
  **installs**, not to the end of the counter. Not from the orders a hub has **seen**: a release
  is remembered when it is found, before anything is installed, so counting from there would let
  releases step the cap up check by check (some 43 steps to the counter's end); `seen` keeps its
  own job (an older index is not offered). **A hub that runs no release** (a checkout, a Nix
  build, an install it cannot place) counts from 0: it takes nothing above order 10 000. Such a
  hub is not updated by releases (it is told to update its own way), and `openshrimp hub
install` from a checkout is how a first install is made, so once the releases pass order
  10 000 (in decades, at today's pace) that first install has to name the release's order or
  the step has to grow; until then it changes nothing. ([Rotating a stable key](#rotating-a-stable-key) says what it still can.)
- `same <a> <b>`, `signatures <dir>`, `apply-signatures <dir> --signatures <text>`: the hand-over
  from a signing job to a publishing one. `same` refuses two folders that differ in any byte but
  who signed (the index byte for byte, every file, each manifest's fields); `signatures` prints
  the index's signature and the manifests as one base64 text; `apply-signatures` puts exactly
  those onto a folder, each manifest only over one with the same fields, and `verify --trusted`
  decides next whether they are good.
- `promote <pre-release dir> --tag <tag> …`: a stable release's folder from a pre-release's
  ([A stable release](#a-stable-release)).
- `files <dir>` lists what a release attaches; `tags` (`newest=`, `prerelease=`, `stable=`) and
  `order` are `plan`'s.

**The dry run's key** is made inside `assemble` with `keygen.ts`, in the runner's temp dir
(outside the checkout), given to `sign` once on stdin, then deleted; it is never uploaded and is
gone with the runner. Its key id and public half are in the job's log and summary, so the
artifact can be checked by hand (`openshrimp update verify-dir <dir> --key <public>`, or
`assemble.ts verify <dir> --key <public> --dry-run`). No hub trusts it, and `DRY-RUN.txt` in the
artifact says so: a dry run's artifact cannot be taken for a release. The protocol's test-vector
keys are never used (the tools refuse them). `sign` checks with the same public half (a job
output of `assemble`) that the artifact it downloaded is the folder `assemble` verified in this
run, and that the tag is `v<version>`, before anything is signed.

A release's files and how a hub finds them: [A release on GitHub](#a-release-on-github). A dry
run's artifact holds the same files plus `DRY-RUN.txt`, which is never attached to a release.

**How a fork's pull request is kept away from a secret and from publishing:** the workflow runs
on `pull_request`, never `pull_request_target`, so a fork's run gets a read-only token and no
secret (and a first-time contributor's run waits for approval). `sign` and `publish` run only
for a push to `main` of this repository; a pull request that edits the workflow to drop the gate still runs
as a pull request, with that token. The key is to live only in the `prerelease` environment,
whose deployment branches are `main` only, so not even a branch of this repository reaches it.

### The gate

`sign` and `publish` carry `if: github.repository == '…' && github.event_name == 'push' &&
github.ref == 'refs/heads/main' && vars.OPENSHRIMP_PUBLISH == 'prerelease' && …`. A job whose
`if` is false is skipped before it gets a runner, so `sign`'s `environment: prerelease` is never
used, and the environment is never created (checked: #234's runs left the repository's
environments as they were). `stable.yml`'s `sign` and `publish` are gated the same way, on their
own variable: `vars.OPENSHRIMP_PUBLISH_STABLE == 'stable'`, a run started by hand on `main`, and
for `sign` the environment `release`.

**The key and the write token are never in one job.** Each flow signs in one job and publishes in
another:

| Workflow, job                                                          | Secret                                            | Token             | Group             |
| ---------------------------------------------------------------------- | ------------------------------------------------- | ----------------- | ----------------- |
| `release.yml` `plan`, `hub`, `assemble`, `firmware.yml`                | none (the dry run's key is made and dropped)      | `contents: read`  |                   |
| `release.yml` `stable-dry-run`, `stable.yml` `promote` (`promote.yml`) | none (a throwaway key, as above)                  | `contents: read`  |                   |
| `release.yml` `sign` (environment `prerelease`)                        | `PRERELEASE_SIGNING_KEY`, in the `sign` step only | `contents: read`  | none              |
| `stable.yml` `sign` (environment `release`)                            | `STABLE_SIGNING_KEY`, in the `sign` step only     | `contents: read`  | none              |
| `release.yml` `publish`, `stable.yml` `publish`                        | none                                              | `contents: write` | `release-publish` |

In both signing jobs the seed is in the environment of one step, `assemble.ts sign` (as
`OPENSHRIMP_SIGNING_SEED`, deleted from its environment once read, never printed or written).
**What is true and what is not:** pinned actions (checkout, the Nix installer, the artifact
download) run in the same job **before** that step; **nothing but this repository's scripts
runs from it to the end of the job**, no artifact is uploaded from the job, and it builds
nothing. That keeps the seed from any action's code after it was read; it does not make the job
a sealed room. GitHub gives a job's secrets to its runner when the job starts, so a compromised
pinned action earlier in the job could read them from the runner (or the signing step's
environment) all the same; pinning by SHA and Dependabot's reviewed bumps are what guard
against that. What leaves the job is the signatures (a job output, never printed: 72 bytes for
the index and 256 for each manifest). A publishing job cannot sign anything: it puts those
signatures onto the artifact and publishes only what then verifies with the keys the hub
compiles in.

**The signatures reach `publish` late and in one step.** They are not in the job's `env` (which
GitHub prints in every step's log); the one step that applies them names them in its own `env`,
and runs only after the job has checked, inside the group, that the release still comes next
and that no release or draft holds its tag. That step applies, verifies and publishes in one
go. **Said plainly, the exposure left:** that step's log shows the signatures (GitHub prints a
step's `env`), and the release's files are in the run's artifact for a day (readable by any
signed-in GitHub user, as public repositories' artifacts and logs are). So when that step fails
after applying them (a `gh` error, a cancelled run), a complete, validly signed, unpublished
release can be put together from the log and the artifact, for the artifact's day (the signed
files can also be rebuilt reproducibly later). It is a release that was about to be published
anyway, and it does nothing on its own: hubs read only this repository's published releases,
and publishing here is what the gate, the rulesets and `publishable` control (its order and tag
are taken by the next release that publishes, after which it is "older").

**A draft left behind.** `scripts/release/publish.ts` makes a draft, puts every file on it, then
publishes it by its id. The id comes from the call that made the draft and is kept before
anything else can fail; the draft is never looked up in the list of releases, which lags (the
first publish, on 2026-12-16, found no draft a second after making it and failed). A failed or
cancelled job deletes its own draft (by that id), or says that it could not. Once a call that
publishes went out it deletes nothing, unless GitHub refused every such call (then it is surely
still a draft): with the answer lost the release may be public, so the script reads it again, asks
again for about four minutes, and otherwise says which release to look at. A runner that dies
between the two leaves a draft; the next run refuses while any release or draft holds the tag
("delete a draft left behind by hand"), so the tag is never doubled. **No workflow names the stable key outside `release`, nor the
pre-release key outside `prerelease`.**

**`scripts/release/workflow-guard.ts` pins this**, in `bun run lint` and tested by
`workflows.test.ts` on the files and on 50 mutations of them (the two security reviews' cases
included), each of which must fail. On every file in `.github/workflows/`, a new one included:
`permissions: {}` at the top; no `pull_request_target`, no `workflow_run`; no job hands on
secrets (`secrets:`, `secrets: inherit`) and no called workflow takes any; `secrets` in an
expression (any form, `toJSON(secrets)` and `secrets.GITHUB_TOKEN` too) only in the two signing
steps, each exactly its seed; `github.token` only in the jobs that read releases with `gh` or
publish, never in a signing step; an environment only where listed (`prerelease`, `release` on
the two signing jobs; `github-pages` on the website's `deploy`); a `write` permission only where
listed; the signing and publishing jobs' `if`, exactly; `on:` of `release.yml`, `stable.yml` and
`promote.yml`, exactly (descriptions aside); every checkout without persisted credentials; no
`inputs.` or `github.event.` expression in a `run:` line; **a called workflow only from this
repository** (`./.github/workflows/…`: one from elsewhere is out of the check's reach and could
name our environments); **no key given twice** in a mapping (a parser keeps the last, so the
check would see only that one); in the three release workflows **only the keys they use**, at
the top, per job and, in the signing and publishing jobs, per step (no `container:`,
`services:`, `strategy:`, `defaults:`, `continue-on-error:`, `shell:`; `runs-on:
ubuntu-latest`; a step's `if` only the clean-up's `failure() || cancelled()`); the real
signatures in one step's `env` of each publishing job, nowhere else.

**Waiting for an approval, and the shared group.** Every publishing job, pre-release and stable,
is in the concurrency group `release-publish`: each checks the tag and the order just before it
publishes, and two at once could both pass. GitHub's documentation does not say whether a job
that waits for an environment's approval already holds its concurrency group (checked
2026-12-14: "Using concurrency", "Deployments and environments", "Reviewing deployments"). Were
the approval and the group in one job, a stable release waiting days for the owner could hold
every pre-release back, or (since a group keeps one pending job and cancels an older pending
one) get pre-release publishes cancelled. So **the approval is `sign`'s, and `sign` is in no
group; the group is `publish`'s, which waits for no approval.** A publishing job enters the
group only once its signatures exist, and runs in a few minutes. It is still race-free:
whatever was published while a `sign` waited, `publish` reads the remote's tags and the newest
release's signed index again inside the group and refuses a tag that exists or an order that is
not the newest's plus one. A stable release signed for order 8 while a pre-release took 8 is
refused, not published beside it; the stable flow is run again.

**What the gate is not: a lock.** It is a repository setting, and today agents act with the
owner's GitHub account, which administers the repository; until the owner makes the rulesets of
[Key setup with the owner](#key-setup-with-the-owner), step 1, `main` has none, and CODEOWNERS
enforces nothing without one. So **anyone acting with that account** can set the variable,
create the environment or loosen its branch policy, **approve the `release` environment's
deployments** (the required reviewer is that same account: the approval guards against
accidents, not against whoever acts with it; ADR 0015, "The keys and who holds them"), or merge
a change that runs inside `sign` (a script it calls, the workflow itself). The one thing they cannot supply is the
seed: it is in no file, and GitHub never shows a secret again once it is saved. And **whatever
reaches `main` runs with the pre-release key** once publishing is on: a hub on the pre-release
channel runs what `main` ships, checked only to come from this repository's CI. That is why no
shrimp trusts the pre-release key (a hub checks a pre-release and signs its firmware again with
its own key), and why only an owner who chose the pre-release channel gets one (ADR 0015, open
point 5).

### Switching publishing on

**Deferred (ADR 0015, open point 6, 2026-12-14):** agents getting a GitHub token of their own
without the Administration, Secrets, Variables, Environments and Workflows permissions. The keys
are made this iteration all the same, on the owner's development machine with the owner present,
and the owner keeps offline backups of the seeds. So the settings below guard against mistakes,
not against anyone acting with the owner's account. None of them is made by the repository or by
an agent: the steps are in [Key setup with the owner](#key-setup-with-the-owner).

## A stable release

`.github/workflows/stable.yml` (#277; ADR 0015's amendment, "Stable releases"), started by hand on
`main`: Actions → stable → Run workflow, or `gh workflow run stable.yml --ref main [-f
prerelease=v0.4.0-pre.3] [-f allow-older=true]`. **A stable release is a chosen pre-release, made
stable:** the same files, checked against the pre-release's signed index, signed again by the
stable key for the stable channel, and published as GitHub's latest release, which is what a hub
on the stable channel reads.

| Job       | Does                                                                                                                                                                                                                                                                                                                                    |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `promote` | `promote.yml`: the pre-release (`prerelease`, or the newest) downloaded from GitHub, never a draft; `assemble.ts promote` checks it with the hub's pre-release keys and makes the stable folder; signed with a throwaway key, checked twice; the artifact `stable-<version>`, and its files in the job's summary for the owner to read. |
| `sign`    | **Gated, never run yet**, in the environment `release` (the owner approves each run), read-only. Takes nothing on `promote`'s word: see below. Then signs with `STABLE_SIGNING_KEY` (`--for stable`), checks with the hub's keys and hands on only the signatures.                                                                      |
| `publish` | **Gated, never run yet**, no key, `contents: write`, the group `release-publish`: the signatures onto the artifact, checked with the hub's keys, checked once more that it comes next, published as the latest release; the tag is made then.                                                                                           |

**`sign` is self-sufficient.** The job that holds the stable key trusts nothing a job without it
handed on, except as the thing to compare with: with main's checkout (the gate needs a run from
`main`), after the approval, it downloads the pre-release again from GitHub (a published one,
never a draft), the newest release's and the last stable release's signed indexes, and the
remote's tags (exact names); it runs `assemble.ts promote` again, which checks the pre-release
against the pre-release keys **main's** hub compiles in, that its tag names its commit and the
commit is on `main`, and that the order is the newest's plus one; promotion is reproducible, so
`assemble.ts same` must find the folder it made **byte for byte the artifact `promote`
uploaded** (the one whose summary the owner read; who signed aside), and refuses on any
difference. Only then, last, the one step with the seed signs the folder it made itself.

**Nothing is built: the bytes that were tested as a pre-release are the bytes that ship.**

- **The firmware images** are the pre-release's, byte for byte. **Their manifests are made at
  promotion and signed there by the stable key**, as ADR 0015 asks of a release's firmware: a
  `fw-v1` manifest carries one signature, a shrimp never trusts the pre-release key, so the
  pre-release's manifest cannot ship as it is. A manifest is 256 bytes about the image (its
  release, its order, its SHA-256), not the image. It names the stable release and its order, or,
  when the image is the one the last stable release carried, keeps that manifest's fields (as a
  pre-release keeps the one before it); the pre-release manifest's lowest order and floor carry
  over.
- **The hub's tarball holds the same files, byte for byte and mode for mode**, under the stable
  version's folder, with a new `RELEASE.json` (version, order, channel; the commit, the protocol
  and Bun stay). `pack-hub.ts`'s `restamp` reads the pre-release's tarball back, refuses it unless
  it packs to the same bytes again (so it is one `pack-hub.ts` made and nothing is lost), changes
  the stamp, packs it the same reproducible way and checks the result as `pack` checks its own.
  The stamp has to change: an install refuses a tarball whose stamp is not its index's version
  and order, and the hub reads its version from it.
- **Why not a stable build signed at build time:** a second build of the same commit should give
  the same bytes, but what hubs on the pre-release channel ran is the pre-release's bytes; that
  two builds agree is what the weekly `repro` job checks, not something each release can lean on.
  A build at release time would also put the stable key into a job beside the compilers, npm and
  the firmware's toolchain. Promotion keeps it in a job that runs only this repository's scripts
  and `gh`.

**What `promote` refuses** (`promotion` in `assemble.ts`, table-tested in `promote.test.ts`):

- a pre-release whose files are not its index's, or whose index no pre-release key the hub
  compiles in signed (a stable index, or one signed by a stable key, is not a pre-release);
- one that is not published (a draft, or no tag on the remote), whose tag names another commit
  than its index, or whose commit is not on `main`;
- a stable version whose tag exists: **a run again after publishing** stops here, and `sign` and
  `publish` check it once more after the approval;
- a stable version not above every release (the last stable release among them): the stable
  release is the newest of all, its order the newest's plus one, so `plan` and the hubs keep
  counting up;
- a pre-release older than the newest one: hubs on the pre-release channel would take the
  stable release (`0.4.0` sorts above `0.4.0-pre.5`) and so go back to the older pre-release's
  code. **`allow-older` (opt in) allows exactly one step back:** the pre-release just before the
  newest (the newest turned out bad, the one before is good), never an older one, because data
  stays readable only by the release just before (ADR 0016), so a hub that ran the newest can
  go back one release and no further;
- a newest release whose order is more than the order cap above the pre-release's (the order
  would be built on a release that jumped).

**After it is published:** a hub on the stable channel finds it (`/releases/latest`); a hub on
the pre-release channel takes it too, as the newest release. The next merge that ships makes
`0.4.1-pre.1` while the base still says `0.4.0` (raise the base for a bigger step). A pre-release
that was planned before the stable release and publishes after it is refused (`publishable`: its
version is not above the stable one); the next merge releases its changes.

**Stable releases while publishing is off** (the variable not set): `stable.yml` runs `promote`
and stops, a dry run of a real pre-release that publishes nothing. On every pull request on the
release workflows, `release.yml`'s `stable-dry-run` runs `promote.yml` on that run's own
pre-release artifact, with a second throwaway key; and `sign` waits for it, so no pre-release is
signed that the stable flow could not take.

## Key setup with the owner

The checklist for the one session with the owner (epic #227; #238 and #277). **Each step needs
the owner's yes**, given right before it; a key's seed never passes through an agent's context, a
chat, a repository, a clipboard or a command line. **Who runs the steps is the owner's choice.**
On 2026-12-15 the owner chose that an agent, in a session with them, runs them: it made the keys
with `keygen.ts` into files it never read (in a folder held in memory only, as the machine had no
removable drive; it saw only the key ids and public halves), the owner copied the files to
their own offline backups, the agent put the two seeds into the environments' secrets from the
files (`gh secret set … < file`) and checked only that the secrets exist, and it deleted the
files at the end. The owner keeps the only copies.

1. **This repository first (required, before any key exists):**
   - the stable flow merged (#277);
   - **immutable releases** switched on (Settings → General → Releases): a published release's
     assets and its tag can no longer be changed or deleted;
   - **a ruleset on `v*` tags**: no update, no deletion (creation stays open: publishing a
     release makes its tag);
   - **a ruleset on `main`**: no force push, no deletion, a pull request and the `check` job
     required.

   **Why required:** without them anyone with write access (an agent with the owner's token, a
   leaked token, a compromised action with `contents: write`) can replace a release's files or
   move its tag after it was published and checked. A hub would refuse files that do not match
   the signed index, but a tag moved to another commit, or the newest release taken away, changes
   what `plan`, `promote` and the hubs count from; the signatures protect each release, the
   rulesets protect the history they form.

2. **In one sitting, with the seeds on removable media.** Steps 3 to 6 happen together, without
   a break. The seed files are written to a removable drive (never inside a repository or a
   synced folder: no cloud drive, no dotfiles repository, no backup that syncs), read from there
   into GitHub, and deleted from the machine at the end (step 10).
3. **Three keys, on the owner's machine, on that drive** (`keygen.ts` refuses a work tree and an
   existing file):
   - `nix develop -c bun scripts/release/keygen.ts --kind prerelease <drive>/prerelease.seed`
   - `… --kind stable-primary <drive>/stable-primary.seed`
   - `… --kind stable-spare <offline place>/stable-spare.seed`
     The owner makes an offline backup of each; the spare lives offline only and goes into no
     secret.
4. **A PR with the public halves**: `PRERELEASE_KEYS_HEX`, `STABLE_PRIMARY_KEY` and
   `STABLE_SPARE_KEY` in `packages/hub/src/update/release-keys.ts`; the two stable keys as
   `const …: [u8; 32]` in `crates/shrimp-firmware/src/ota.rs`, in both `RELEASE_KEYS` lists (the
   TEST key stays in the development one only); the key ids in this guide. The gate checks the
   lists (no test key, no key twice, no pre-release key among the stable ones) and that the
   firmware and the hub list the same stable keys. Merged before step 7.
5. **The environment `prerelease`** (Settings → Environments; if it exists already, something
   made it: check it): deployment branches and tags **"Selected branches and tags" with one rule,
   the branch `main`, and no tag rule**; no reviewers. Its secret, read from the file, never
   typed or pasted:
   `gh secret set PRERELEASE_SIGNING_KEY --env prerelease < <drive>/prerelease.seed`
6. **The environment `release`**: the same branch rule (**`main` only, no tag rule**), **a
   required reviewer** (the owner), and "Prevent self-review" left off (there is one reviewer).
   `gh secret set STABLE_SIGNING_KEY --env release < <drive>/stable-primary.seed`
   No repository-level secret, and neither seed in the other environment. **Said plainly:** the
   reviewer is the owner's account, the same account agents act with today (ADR 0015, "The keys
   and who holds them"), so the approval guards against accidents (a run started by mistake, the
   wrong pre-release), not against whoever acts with that account.
7. **Pre-releases on:** the variable `OPENSHRIMP_PUBLISH` = `prerelease` (Settings → Variables).
   The next merge that ships publishes `v0.4.0-pre.1`; a run that had already started when the
   variable was set does not publish (GitHub reads variables when a run starts). Check: the GitHub pre-release exists, and
   `openshrimp update check --channel prerelease` on a test hub (temp config, data and state
   dirs) verifies it.
8. **The first stable release, when wanted:** the variable `OPENSHRIMP_PUBLISH_STABLE` = `stable`;
   run `stable` on `main` (no input: the newest pre-release); read the `promote` job's summary
   (the version, the pre-release, the files); approve the `release` deployment **within a day** (the
   artifact `stable-<version>` lives a day; later, run `stable` again). Check:
   `/releases/latest` is it, and a test hub on the stable channel verifies it. Unset the
   variable afterwards if a stray run should stop after `promote`.
9. **Shrimps and the stable key:** a shrimp trusts the stable keys once it runs firmware that
   compiles them in (the first release after step 4). Until then a hub offers a release's
   firmware signed again with its own key, as for a pre-release (the system update, #237).
10. **At the end of the sitting:** the seed files are deleted from the machine (and from the
    drive, once the offline backups are checked); the backups and the spare stay offline. Unset
    `OPENSHRIMP_PUBLISH` (or `…_STABLE`) to stop publishing; the dry runs go on.

### The keys made

Made on 2026-12-15 with the owner (`keygen.ts`, run by an agent at the owner's choice, the seeds
written straight to files that no one read, backed up offline by the owner, put into the
secrets from the files, then deleted from the machine on 2026-12-16):

| Key            | Key id             | Public half in                                      | Seed                                               |
| -------------- | ------------------ | --------------------------------------------------- | -------------------------------------------------- |
| pre-release    | `28d601128a191949` | `PRERELEASE_KEYS_HEX`                               | `PRERELEASE_SIGNING_KEY`, environment `prerelease` |
| stable primary | `dbe1f727cdf35d68` | `STABLE_PRIMARY_KEY`, the firmware's `RELEASE_KEYS` | `STABLE_SIGNING_KEY`, environment `release`        |
| stable spare   | `691c5b440f21e035` | `STABLE_SPARE_KEY`, the firmware's `RELEASE_KEYS`   | no secret: offline only                            |

### Rotating the pre-release key

Without stalling releases: make the new key (`--kind prerelease`); a PR adds its public half to
`PRERELEASE_KEYS_HEX` **beside the old one** and is merged; put the new seed into the
environment's secret. The next release is signed by the new key, and `plan`, `sign` and `publish`
still read the release before it (signed by the old key) because the old key is still in the list.
Only once a release signed by the new key exists does a PR take the old key out (hubs then trust
only the new one). A key taken out before that would leave `plan` unable to read the newest
release, and the releases would stop.

### Rotating a stable key

**To the spare, when the primary is retired** (lost, or after years):

1. The owner puts the spare's seed into `STABLE_SIGNING_KEY` of the environment `release`. Every
   hub already trusts the spare, so the next stable release, signed by it, is taken as any other.
2. A new spare: `keygen.ts --kind stable-spare`, offline.
3. Once a stable release signed by the former spare is published, a PR: the former spare becomes
   `STABLE_PRIMARY_KEY`, the new spare `STABLE_SPARE_KEY`, in the hub and in `ota.rs`; the old
   primary leaves both lists. Before that release exists the old key must stay listed: `plan` and
   `promote` read the newest release with the hub's keys, and could not read one it signed.

**When the primary leaked:** stop stable publishing (unset `OPENSHRIMP_PUBLISH_STABLE`), replace
`STABLE_SIGNING_KEY` with the spare's seed, publish a stable release signed by the spare at once,
then the PR of step 3 with the old primary's key id added to the firmware's `REVOKED` (ADR 0015,
section 2) and a new spare. **Said plainly**, what a leaked stable key can still do until the
release that revokes it reaches a hub or a shrimp:

- **Hubs and shrimps trust it**: whoever holds it can sign a release (and firmware) they take
  as any other. A hub's newest-seen order keeps an old index from holding it back, not a new
  one from being offered.
- **On a hub, the order cap** bounds how far one such release can push the order: at most
  10 000 above the order the hub has installed (releases found but not installed do not move
  it). A release far above every real one would
  otherwise make every honest release look older for ever; with the cap, the spare's release
  can still come after it (it needs an order above the leaked one's, which is at most 10 000
  further, well inside the counter).
- **On a shrimp there is no cap yet**
  ([#281](https://github.com/FreshlyBrewedCode/openshrimp/issues/281)): a firmware manifest
  signed by the leaked key with an order and a floor near the counter's end raises the shrimp's
  floor there, and the shrimp then takes no update over the air again until it is flashed by
  cable. The revoked list cannot undo a floor already raised.
- **The release tools** read published releases only with the keys a hub trusts, so a key
  removed before a release signed by its successor exists stops `plan` and `promote` (they
  refuse; nothing is published). A list of retired keys the tools may read history with, never
  trusted by a hub, would close that:
  [#282](https://github.com/FreshlyBrewedCode/openshrimp/issues/282).
