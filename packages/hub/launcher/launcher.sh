#!/bin/sh
# The OpenShrimp hub's launcher (docs/agents/releases.md, "The launcher"; epic #227, #236).
#
#   <install root>/launcher serve [the owner's flags]
#   <install root>/launcher <any other command>     the current release's CLI (update status, …)
#
# Runs the release `current` points at, with its runtime, as a child; passes SIGTERM, SIGINT and
# SIGHUP through to it, and exits with its exit code. Plain POSIX sh on purpose: a broken release
# or a broken runtime cannot break the way back.
#
# - Exit code 75 from the hub means "start the new current": the hub installed a release and
#   switched `current` to it. The launcher starts it at once.
# - While `trial` names the release `current` points at, that release is on trial: it has
#   OPENSHRIMP_TRIAL_SECONDS (180) after each start to write its health mark,
#   `health/<version>.ok` (only the hub writes it). The launcher goes back to `previous` when the
#   new hub exits before the mark twice, or when the time passes without it (the hub is stopped
#   then), or when its runtime does not run. It records why in `launch.json`, which the hub it
#   went back to reads and says (log, `openshrimp update status`, the phone).
# - The runtime: `runtimes/bun-<version>/bun`, the version the release's RELEASE.json names, or
#   OPENSHRIMP_BUN (a Bun of that same version, for example one from Nix). A runtime whose
#   `--version` differs is refused, in words.
#
# Exit codes of its own: 78 when there is nothing it can run (no release, a runtime refused
# outside a trial, no release to go back to); the unit's RestartPreventExitStatus=78 keeps systemd
# from starting it again and again. The hub's own code otherwise.

set -u

EXIT_RESTART=75
EXIT_CANNOT=78

say() {
  printf 'openshrimp-launcher: %s\n' "$*" >&2
}

# The install root: OPENSHRIMP_HOME, else the folder this script is in.
ROOT=${OPENSHRIMP_HOME:-}
if [ -z "$ROOT" ]; then
  case $0 in
  */*) ROOT=${0%/*} ;;
  *) ROOT=. ;;
  esac
fi
ROOT=$(cd "$ROOT" 2>/dev/null && pwd -P) || {
  say "the install root ${OPENSHRIMP_HOME:-} does not exist"
  exit "$EXIT_CANNOT"
}

whole_number() {
  case $1 in
  '' | *[!0-9]*) return 1 ;;
  *) return 0 ;;
  esac
}

TRIAL_SECONDS=${OPENSHRIMP_TRIAL_SECONDS:-180}
STOP_SECONDS=${OPENSHRIMP_STOP_SECONDS:-20}
whole_number "$TRIAL_SECONDS" && [ "$TRIAL_SECONDS" -gt 0 ] || TRIAL_SECONDS=180
whole_number "$STOP_SECONDS" && [ "$STOP_SECONDS" -gt 0 ] || STOP_SECONDS=20

# The hub learns where it was started from (the unresolved path of `current`, for the Claude
# Code plugin) and that a launcher runs it (it may then update itself and exit 75).
OPENSHRIMP_HOME=$ROOT
OPENSHRIMP_LAUNCHER=1
export OPENSHRIMP_HOME OPENSHRIMP_LAUNCHER

# A version as a release names it (and as a folder under releases/): digits, dots, `-pre.`.
is_version() {
  case $1 in
  '' | *[!0-9a-z.-]* | .* | *..*) return 1 ;;
  *) [ "${#1}" -le 32 ] ;;
  esac
}

# The release a link (current, previous) points at: its version, or nothing.
release_of() {
  target=$(readlink "$ROOT/$1" 2>/dev/null) || return 1
  case $target in
  releases/*) rv=${target#releases/} ;;
  *) return 1 ;;
  esac
  is_version "$rv" && [ -d "$ROOT/releases/$rv" ] && printf '%s\n' "$rv"
}

# Points `current` at releases/<version>, atomically (a new link renamed over the old one).
point_current() {
  tmp="$ROOT/.current.$$"
  rm -f "$tmp"
  ln -s "releases/$1" "$tmp" && mv -fT "$tmp" "$ROOT/current"
}

# The trial record (written by the hub when it switches; key=value lines).
t_version=
t_from=
t_crashes=0
read_trial() {
  t_version=
  t_from=
  t_crashes=0
  [ -f "$ROOT/trial" ] || return 1
  while IFS='=' read -r key value; do
    case $key in
    version) t_version=$value ;;
    from) t_from=$value ;;
    crashes) t_crashes=$value ;;
    esac
  done <"$ROOT/trial"
  is_version "$t_version" || return 1
  is_version "$t_from" || t_from=
  whole_number "$t_crashes" || t_crashes=0
  return 0
}

write_trial() {
  printf 'version=%s\nfrom=%s\ncrashes=%s\n' "$t_version" "$t_from" "$t_crashes" >"$ROOT/.trial.$$" &&
    mv -f "$ROOT/.trial.$$" "$ROOT/trial"
}

# launch.json: what became of the last trial, for the hub to say. Every value is a version, a
# word or a number checked above, so nothing needs escaping.
record() { # outcome version from why
  now=$(date +%s)
  if [ -n "$4" ]; then
    why=",\"why\":\"$4\""
  else
    why=
  fi
  printf '{"v":1,"writtenBy":"launcher","outcome":"%s","version":"%s","from":"%s"%s,"at":%s}\n' \
    "$1" "$2" "$3" "$why" "$now" >"$ROOT/.launch.json.$$" &&
    mv -f "$ROOT/.launch.json.$$" "$ROOT/launch.json"
}

# The Bun version a release is made for (its RELEASE.json, `"bun": "x.y.z"`).
bun_of() {
  sed -n 's/^[[:space:]]*"bun"[[:space:]]*:[[:space:]]*"\([0-9][0-9.]*\)".*/\1/p' \
    "$ROOT/releases/$1/RELEASE.json" 2>/dev/null | head -n 1
}

# Sets `bun` to the runtime for release $1, or says why there is none and returns 1.
runtime_for() {
  want=$(bun_of "$1")
  if [ -z "$want" ]; then
    say "$1 names no Bun version in its RELEASE.json"
    return 1
  fi
  bun=${OPENSHRIMP_BUN:-$ROOT/runtimes/bun-$want/bun}
  if [ ! -x "$bun" ]; then
    say "the runtime for $1 is missing: $bun (Bun $want)"
    return 1
  fi
  have=$("$bun" --version 2>/dev/null) || have=
  if [ "$have" != "$want" ]; then
    if [ -z "$have" ]; then
      say "the runtime $bun does not run here; $1 is made for Bun $want (on NixOS without nix-ld, set OPENSHRIMP_BUN to a Bun $want from Nix)"
    else
      say "the runtime $bun is Bun $have, but $1 is made for Bun $want: refused (OPENSHRIMP_BUN must name a Bun $want)"
    fi
    return 1
  fi
  return 0
}

# ---- the child, and the signals it is given ----

child=
stopping=0
forward() {
  stopping=1
  [ -n "$child" ] && kill "-$1" "$child" 2>/dev/null
}
trap 'forward TERM' TERM
trap 'forward INT' INT
trap 'forward HUP' HUP
# The ticker's signal: only to wake `wait` up during a trial.
trap ':' USR1

start_child() { # args…
  "$bun" "$ROOT/current/packages/hub/src/cli.ts" "$@" &
  child=$!
}

# Waits for the child; `code` is its exit code. A trapped signal ends `wait` early (status
# above 128) while the child still runs, or is a zombie the next `wait` reaps: wait again then.
# `$1`, when given, runs whenever `wait` was woken up; when it returns 1 the waiting stops early
# and `code` is empty.
wait_child() {
  while :; do
    wait "$child"
    code=$?
    if [ "$code" -gt 128 ] && kill -0 "$child" 2>/dev/null; then
      if [ "$#" -gt 0 ] && ! "$1"; then
        code=
        return 0
      fi
      continue
    fi
    child=
    return 0
  done
}

# Stops the child: SIGTERM, then SIGKILL after STOP_SECONDS.
stop_child() {
  [ -n "$child" ] || return 0
  kill -TERM "$child" 2>/dev/null
  (
    sleep "$STOP_SECONDS"
    kill -KILL "$child" 2>/dev/null
  ) &
  killer=$!
  wait_child
  kill "$killer" 2>/dev/null
  wait "$killer" 2>/dev/null
}

ticker=
start_ticker() {
  (
    while sleep 1; do
      kill -USR1 "$$" 2>/dev/null || exit 0
    done
  ) &
  ticker=$!
}
stop_ticker() {
  [ -n "$ticker" ] || return 0
  kill "$ticker" 2>/dev/null
  wait "$ticker" 2>/dev/null
  ticker=
}

# While on trial: has the mark come, or the time run out? (Called from wait_child.)
trial_started=0
trial_state=
trial_tick() {
  if [ -f "$ROOT/health/$t_version.ok" ]; then
    trial_state=healthy
    return 1
  fi
  [ "$stopping" = 1 ] && return 0
  now=$(date +%s)
  if [ $((now - trial_started)) -ge "$TRIAL_SECONDS" ]; then
    trial_state=no-health
    return 1
  fi
  return 0
}

# Goes back from the release on trial to `previous`, and says why. 0: gone back; 1: cannot.
go_back() { # why
  back=$(release_of previous) || back=
  if [ -z "$back" ] || [ "$back" = "$t_version" ]; then
    say "$t_version failed its trial ($1) and there is no release to go back to"
    record failed "$t_version" "$t_from" "$1"
    rm -f "$ROOT/trial"
    return 1
  fi
  if ! point_current "$back"; then
    say "$t_version failed its trial ($1), but current could not be pointed back at $back"
    return 1
  fi
  record went-back "$t_version" "${t_from:-$back}" "$1"
  rm -f "$ROOT/trial"
  case $1 in
  crashed) say "went back from $t_version to $back: it exited twice before it was healthy" ;;
  no-health) say "went back from $t_version to $back: it was not healthy within $TRIAL_SECONDS s" ;;
  runtime) say "went back from $t_version to $back: its runtime does not run" ;;
  *) say "went back from $t_version to $back: $1" ;;
  esac
  return 0
}

# ---- any other command: the current release's CLI, once, no trial ----

if [ "${1:-}" != serve ]; then
  v=$(release_of current) || {
    say "no release to run: $ROOT/current does not point at a release under $ROOT/releases"
    exit "$EXIT_CANNOT"
  }
  runtime_for "$v" || exit "$EXIT_CANNOT"
  exec "$bun" "$ROOT/current/packages/hub/src/cli.ts" "$@"
fi

# ---- serve: one start of `current` per turn ----

while :; do
  v=$(release_of current) || {
    say "no release to run: $ROOT/current does not point at a release under $ROOT/releases"
    exit "$EXIT_CANNOT"
  }
  trying=0
  if read_trial; then
    if [ "$t_version" = "$v" ]; then
      trying=1
    else
      # A trial record for another release (an install cut short): not this start's.
      rm -f "$ROOT/trial"
    fi
  fi

  if ! runtime_for "$v"; then
    if [ "$trying" = 1 ]; then
      go_back runtime && continue
    fi
    exit "$EXIT_CANNOT"
  fi

  if [ "$trying" = 0 ]; then
    say "starting $v"
    start_child "$@"
    wait_child
    [ "$stopping" = 1 ] && exit "$code"
    if [ "$code" = "$EXIT_RESTART" ]; then
      say "$v asked for a restart into the new current"
      continue
    fi
    exit "$code"
  fi

  # On trial.
  say "starting $v on trial (from ${t_from:-nothing}; ${TRIAL_SECONDS} s to become healthy, $t_crashes exit(s) before so far)"
  trial_state=
  trial_started=$(date +%s)
  start_child "$@"
  start_ticker
  wait_child trial_tick
  stop_ticker
  if [ "$trial_state" = healthy ]; then
    record updated "$v" "$t_from" ""
    rm -f "$ROOT/trial"
    say "$v is healthy: updated from ${t_from:-nothing}"
    if [ -n "$child" ]; then
      wait_child
    fi
    [ "$stopping" = 1 ] && exit "$code"
    [ "$code" = "$EXIT_RESTART" ] && continue
    exit "$code"
  fi
  if [ "$trial_state" = no-health ]; then
    say "$v wrote no health mark within $TRIAL_SECONDS s: stopping it"
    stop_child
    go_back no-health && continue
    exit "$EXIT_CANNOT"
  fi
  # The child ended before its mark.
  [ "$stopping" = 1 ] && exit "$code"
  if [ -f "$ROOT/health/$v.ok" ]; then
    # Healthy just before it ended: the trial passed; its exit is an ordinary one.
    record updated "$v" "$t_from" ""
    rm -f "$ROOT/trial"
    [ "$code" = "$EXIT_RESTART" ] && continue
    exit "$code"
  fi
  if [ "$code" = "$EXIT_RESTART" ]; then
    # It switched to yet another release (the trial record now names that one).
    continue
  fi
  t_crashes=$((t_crashes + 1))
  if [ "$t_crashes" -ge 2 ]; then
    go_back crashed && continue
    exit "$EXIT_CANNOT"
  fi
  say "$v exited (code $code) before it was healthy; starting it once more"
  write_trial
done
