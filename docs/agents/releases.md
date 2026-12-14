# Releases

How OpenShrimp is released through GitHub (epic #227; ADR 0015, sections 5 and 6): one version
for the hub, its firmware and the phone app, a pre-release on every merge to main that changes
what ships, signed in CI, found and checked by the hub. This guide grows with the epic: each part
has its own section. Nothing is published yet, and no release key exists.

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

| Kind       | When                                    | Version                                                                                                            | Order         |
| ---------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------- |
| `release`  | the install's root holds `RELEASE.json` | the release's (`0.4.0-pre.12`)                                                                                     | the release's |
| `checkout` | a git checkout (`.git` at the root)     | `0.4.0-pre.12+3.abc1234-dev` (3 commits after the newest release tag, by version); `0.0.0-dev` with no release tag | 0             |
| `nix`      | run from `/nix/store/…`                 | its `RELEASE.json`'s, else `0.0.0-dev`                                                                             | the same      |
| `unknown`  | anything else                           | `0.0.0-dev`                                                                                                        | 0             |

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
