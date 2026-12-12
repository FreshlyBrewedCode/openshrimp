#!/usr/bin/env bash
# The release build's app image, as a shrimp writes it into its update slot (ADR 0015): the .bin
# `openshrimp device update` and `openshrimp firmware sign` take. Inside `nix develop`, from this
# directory, after `cargo build --release`:
#   ./image.sh <out.bin>
# Checks what the image must and must not carry, then prints its size and SHA-256 (what a
# manifest binds; the short hash is how a shrimp shows it):
# - the app description names the project (`shrimp-firmware`) and has no version, time or date;
# - no build-time value: the commit it is built from is not in it, nor today's date;
# - it fits a 7 MB slot.
# Absolute source paths (panic locations) are still in it: see docs/agents/firmware.md.
set -euo pipefail
out=${1:?usage: ./image.sh <out.bin>}
elf=target/riscv32imac-esp-espidf/release/shrimp-firmware
espflash save-image --chip esp32c6 --flash-size 16mb --partition-table partitions.csv "$elf" "$out" >/dev/null
python3 - "$out" "$(git rev-parse --short=7 HEAD 2>/dev/null || true)" <<'PY'
import datetime, hashlib, struct, sys
path, commit = sys.argv[1], sys.argv[2]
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
if len(b) > 0x700000: fail.append(f"{len(b)} bytes: larger than a 7 MB slot")
if fail:
    sys.exit("image.sh: " + "; ".join(fail))
sha = hashlib.sha256(b).hexdigest()
print(f"{path}: {len(b)} bytes ({len(b) * 100 / 0x700000:.1f} % of a slot), sha256 {sha} (firmware {sha[:7]})")
PY
