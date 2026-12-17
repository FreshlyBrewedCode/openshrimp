#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node=""
if [[ -n ${SDK_MJS:-} ]]; then node=$(readlink -f "$(command -v node)"); fi
cli=$(readlink -f "$(command -v claude)")
python=$(readlink -f "$(command -v python3)")
pythonpath=$(python3 -c 'import pyte,wcwidth,pathlib; print(":".join(str(pathlib.Path(m.__file__).parent.parent) for m in (pyte,wcwidth)))')
# Fail closed. Private mounts, processes and network. No parent shell environment.
exec env -i PATH=/run/current-system/sw/bin:/usr/bin:/bin PYTHONPATH="$pythonpath" \
  unshare --user --map-root-user --net --pid --fork --mount-proc bash -eu -c '
    ip link set lo up
    mount -t tmpfs none /tmp
    touch /tmp/claude
    mount --bind "$1" /tmp/claude
    mount -o remount,bind,ro /tmp/claude
    cp probe.py host.mjs /tmp/
    if test -n "$3"; then cp "$3" /tmp/sdk.mjs; fi
    cd /tmp
    mount -t tmpfs none /home
    mount -t tmpfs none /root
    mount -t tmpfs none /run/user
    test ! -e /etc/claude-code
    test ! -e /.git
    test ! -e /.claude
    python=$2
    export NODE=$4
    shift 4
    exec "$python" -B probe.py "$@"
  ' bash "$cli" "$python" "${SDK_MJS:-}" "$node" "$@"
