#!/usr/bin/env bash
# Runs a command with the build-time Wi-Fi and hub URL from a KEY=value file in the main
# checkout's .local/ (git-ignored): OPENSHRIMP_WIFI_SSID, OPENSHRIMP_WIFI_PASS, OPENSHRIMP_WS_URL.
# Only for the migration build (docs/agents/firmware.md, "Setup over USB"): such a firmware writes
# them into the board's NVS on the first boot that finds none there, and NVS wins from then on.
# Every other build needs none (the board is set up with `openshrimp device setup`).
# Each line is split on the first '=' (values may hold spaces or shell characters); the file is
# never sourced and nothing is echoed. Usage: ./with-env.sh cargo build --release
#   OPENSHRIMP_ENV=/path/to/file ./with-env.sh …   (default: <main checkout>/.local/wifi.env)
set -euo pipefail
main_checkout=$(cd "$(git rev-parse --git-common-dir)/.." && pwd)
file=${OPENSHRIMP_ENV:-$main_checkout/.local/wifi.env}
[ -r "$file" ] || { echo "with-env: $file not readable" >&2; exit 1; }
exec python3 -c '
import os, sys
env = dict(os.environ)
for line in open(sys.argv[1], encoding="utf-8"):
    line = line.rstrip("\n")
    if not line or line.startswith("#") or "=" not in line:
        continue
    k, v = line.split("=", 1)
    env[k.strip()] = v
os.execvpe(sys.argv[2], sys.argv[2:], env)
' "$file" "$@"
