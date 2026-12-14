#!/usr/bin/env bash
# The release build's app image, as a shrimp writes it into its update slot (ADR 0015): the .bin
# `openshrimp device update` and `openshrimp firmware sign` take. Inside `nix develop`, from this
# directory, after `cargo build --release`:
#   ./image.sh <out.bin>
#   SHRIMP_RELEASE=1 ./image.sh <out.bin>     # a release's: also no TEST release key
# Checks what the image must and must not carry, then prints its size and SHA-256 (what a
# manifest binds; the short hash is how a shrimp shows it):
# - the app description names the project (`shrimp-firmware`) and has no version, time or date;
# - no build-time value: the commit it is built from is not in it, nor today's date;
# - no build-time Wi-Fi or hub values (setup.rs's marker says `empty`; `with-env.sh` builds
#   say `baked` and never become update images);
# - it fits a 7 MB slot;
# - with SHRIMP_RELEASE=1: no TEST release key (key id 5bb8534e5eeee865, ota.rs) in it.
# - no path of the build machine: not the checkout, $HOME, cargo's home, the Nix store or a CI
#   runner's directories (crates/Cargo.toml's trim-paths keeps them out; docs/agents/firmware.md,
#   "Reproducible images").
set -euo pipefail
out=${1:?usage: ./image.sh <out.bin>}
elf=target/riscv32imac-esp-espidf/release/shrimp-firmware
espflash save-image --chip esp32c6 --flash-size 16mb --partition-table partitions.csv "$elf" "$out" >/dev/null
python3 - "$out" "$(git rev-parse --short=7 HEAD 2>/dev/null || true)" "${SHRIMP_RELEASE:-}" \
  "$(git rev-parse --show-toplevel 2>/dev/null || true)" "${HOME:-}" "${CARGO_HOME:-}" <<'PY'
import datetime, hashlib, struct, sys
path, commit, release = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
# The build machine's own directories, and the usual places of homes, stores and CI runners.
PATHS = [p for p in sys.argv[4:7] if len(p) > 1] + ["/home/", "/Users/", "/root/", "/nix/store/", "/runner/", "/github/", "/tmp/"]
# Test keys that must never reach a release: key id -> public key.
TEST_KEYS = {"5bb8534e5eeee865": "3435780a4bf3e5a94a13fcca2a30e9af77807e8af2f408c305b10c113a1cc061"}
b = open(path, "rb").read()
d = b[32:32 + 256]
fail = []
def text(f): return f.rstrip(b"\0")
if struct.unpack("<I", d[:4])[0] != 0xABCD5432: fail.append("no app description")
if text(d[48:80]) != b"shrimp-firmware": fail.append(f"project {text(d[48:80])!r}")
for name, f in (("version", d[16:48]), ("time", d[80:96]), ("date", d[96:112])):
    if text(f): fail.append(f"the app description has a {name}: {text(f)!r}")
if commit and commit.encode() in b: fail.append(f"the commit {commit} is in the image")
today = datetime.date.today()
for t in (today.strftime("%b %d %Y"), today.strftime("%b %e %Y"), today.isoformat()):
    if t.encode() in b: fail.append(f"today's date ({t}) is in the image")
for p in PATHS:
    if p.encode() in b: fail.append(f"a path of the build machine is in the image: {p}")
if len(b) > 0x700000: fail.append(f"{len(b)} bytes: larger than a 7 MB slot")
if b"shrimp-build-setup:baked" in b:
    fail.append("built with Wi-Fi or hub values (with-env.sh): such an image never leaves the machine")
elif b"shrimp-build-setup:empty" not in b:
    fail.append("no build-setup marker (setup.rs): cannot tell whether build-time values are in it")
for kid, pub in TEST_KEYS.items():
    assert hashlib.sha256(bytes.fromhex(pub)).hexdigest()[:16] == kid
    if release and bytes.fromhex(pub) in b:
        fail.append(f"SHRIMP_RELEASE=1: the TEST release key {kid} is in the image (build with --no-default-features)")
if fail:
    sys.exit("image.sh: " + "; ".join(fail))
sha = hashlib.sha256(b).hexdigest()
print(f"{path}: {len(b)} bytes ({len(b) * 100 / 0x700000:.1f} % of a slot), sha256 {sha} (firmware {sha[:7]})")
PY
