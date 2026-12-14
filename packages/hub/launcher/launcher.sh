#!/bin/sh
# The OpenShrimp hub's launcher (docs/agents/releases.md, "The launcher"; epic #227, #236).
#
#   <install root>/launcher serve [the owner's flags]
#   <install root>/launcher <any other command>     the current release's CLI (update status, …)
#
# Runs the release `current` points at, with its runtime, as a child started in the release's
# own folder (never the folder the launcher was started in: a checkout's `.env` or `bunfig.toml`
# there would be read by Bun); asks it to stop with SIGTERM when the launcher gets SIGTERM,
# SIGINT or SIGHUP, and exits with its exit code. Plain POSIX sh on purpose: a broken release or
# a broken runtime cannot break the way back. One launcher per install root (`launcher.pid`).
#
# - Exit code 75 from the hub means "start the new current": the hub installed a release and
#   switched `current` to it (or wrote a new trial record). A 75 with nothing switched is not
#   taken for one: on trial it counts as an exit before the mark, otherwise it is a failure.
# - While `trial` names the release `current` points at, that release is on trial: it has
#   OPENSHRIMP_TRIAL_SECONDS (300, counted by the launcher's own one-second ticks, not by the
#   wall clock) after each start to write its health mark, `health/<version>.ok` (only the hub
#   writes it, 2 minutes after it serves). A `current` without a mark whose `previous` has one
#   is on trial too when no record names it (a record lost to a crash or a full disk). The launcher goes back to `previous` when the new hub exits before the mark twice,
#   or when the time passes without it (the hub is stopped then), or when its runtime does not
#   run, or when the trial record cannot be written. It records why in `launch.json`, which the
#   hub it went back to reads and says (log, `openshrimp update status`, the phone).
# - The runtime: `runtimes/bun-<version>/bun`, the version the release's RELEASE.json names, or
#   OPENSHRIMP_BUN (a Bun of that same version, for example one from Nix). A runtime whose
#   `--version` differs is refused, in words.
# - It never starts the hub more often than once every OPENSHRIMP_START_GAP seconds (2, at
#   least 1), whatever the exit code; a stop that arrives before a start ends the launcher.
#
# Exit codes of its own: 78 when there is nothing it can run (no release, a runtime refused
# outside a trial, no release to go back to, no `mv -T`, another launcher on the root); the
# unit's RestartPreventExitStatus=78
# keeps systemd from starting it again and again. 1 for a 75 with nothing switched. The hub's
# own code otherwise.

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

TRIAL_SECONDS=${OPENSHRIMP_TRIAL_SECONDS:-300}
STOP_SECONDS=${OPENSHRIMP_STOP_SECONDS:-20}
START_GAP=${OPENSHRIMP_START_GAP:-2}
whole_number "$TRIAL_SECONDS" && [ "$TRIAL_SECONDS" -gt 0 ] || TRIAL_SECONDS=300
whole_number "$STOP_SECONDS" && [ "$STOP_SECONDS" -gt 0 ] || STOP_SECONDS=20
whole_number "$START_GAP" && [ "$START_GAP" -ge 1 ] || START_GAP=2

# The hub learns where it was started from (the unresolved path of `current`, for the Claude
# Code plugin) and that a launcher runs it (it may then update itself and exit 75).
OPENSHRIMP_HOME=$ROOT
OPENSHRIMP_LAUNCHER=1
export OPENSHRIMP_HOME OPENSHRIMP_LAUNCHER

# Where it was started: what the owner typed is meant from there (`launcher update verify-dir
# ./dist`, a relative OPENSHRIMP_DATA_DIR; the hub's CLI reads them so, update/caller.ts).
OPENSHRIMP_CALLER_DIR=$(pwd -P 2>/dev/null) || OPENSHRIMP_CALLER_DIR=
export OPENSHRIMP_CALLER_DIR
case ${OPENSHRIMP_BUN:-} in
'' | /*) ;;
*)
  OPENSHRIMP_BUN="$OPENSHRIMP_CALLER_DIR/$OPENSHRIMP_BUN"
  export OPENSHRIMP_BUN
  ;;
esac

# The launcher itself stays in the install root: the folder it was started in may be a checkout,
# or gone.
cd "$ROOT" || exit "$EXIT_CANNOT"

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

# Whether this system's mv replaces a link atomically (`mv -T`: GNU coreutils, busybox). Checked
# once, before anything needs it, so a switch never fails half-way. A root it cannot write in
# is not this check's to judge.
mv_replaces_links() {
  probe="$ROOT/.mvprobe.$$"
  rm -f "$probe" "$probe.to"
  ln -s releases "$probe" 2>/dev/null || return 0
  if mv -fT "$probe" "$probe.to" 2>/dev/null; then
    rm -f "$probe.to"
    return 0
  fi
  rm -f "$probe" "$probe.to"
  return 1
}

# The trial record (written by the installer when it switches; key=value lines).
# `failed=<why>`: the release failed its trial with nothing to go back to; it is not started
# again (the next install replaces it).
t_version=
t_from=
t_crashes=0
t_failed=
read_trial() {
  t_version=
  t_from=
  t_crashes=0
  t_failed=
  [ -f "$ROOT/trial" ] || return 1
  while IFS='=' read -r key value; do
    case $key in
    version) t_version=$value ;;
    from) t_from=$value ;;
    crashes) t_crashes=$value ;;
    failed) t_failed=$value ;;
    esac
  done <"$ROOT/trial"
  is_version "$t_version" || return 1
  is_version "$t_from" || t_from=
  whole_number "$t_crashes" || t_crashes=0
  case $t_failed in
  '' | *[!a-z-]*) t_failed= ;;
  esac
  return 0
}

# The trial record's text, for telling whether it changed (nothing when there is none).
trial_text() {
  cat "$ROOT/trial" 2>/dev/null || :
}

# Flushes a file (or a folder, after a rename in it) to the disk, where `sync` can name one
# (GNU coreutils); else everything. A record that must outlive a crash of the machine.
flush() {
  sync "$1" 2>/dev/null || sync 2>/dev/null || :
}

# Writes the trial record durably: a temp file, flushed, renamed over the old one, the rename
# flushed. 1 when it could not be written.
write_trial() {
  if [ -n "$t_failed" ]; then
    failed_line="failed=$t_failed
"
  else
    failed_line=
  fi
  printf 'version=%s\nfrom=%s\ncrashes=%s\n%s' "$t_version" "$t_from" "$t_crashes" "$failed_line" \
    >"$ROOT/.trial.$$" && flush "$ROOT/.trial.$$" && mv -f "$ROOT/.trial.$$" "$ROOT/trial" && {
    flush "$ROOT"
    return 0
  }
  rm -f "$ROOT/.trial.$$"
  return 1
}

# Removes the trial record only while it still names the release that was tried: one an
# installer wrote since (for another release) stays.
drop_trial() { # version
  dt_version=
  if [ -f "$ROOT/trial" ]; then
    dt_version=$(sed -n 's/^version=//p' "$ROOT/trial" 2>/dev/null | head -n 1)
  fi
  [ "$dt_version" = "$1" ] && rm -f "$ROOT/trial"
  return 0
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
    mv -f "$ROOT/.launch.json.$$" "$ROOT/launch.json" && return 0
  rm -f "$ROOT/.launch.json.$$"
  say "launch.json could not be written ($1 $2)"
  return 0
}

# The newest release (by its RELEASE.json's order) that proved itself, but $1; or nothing.
newest_proven() { # except
  np_best=
  np_order=-1
  for np_dir in "$ROOT"/releases/*/; do
    np_v=${np_dir%/}
    np_v=${np_v##*/}
    is_version "$np_v" || continue
    [ "$np_v" = "$1" ] && continue
    [ -f "$ROOT/health/$np_v.ok" ] || continue
    np_o=$(sed -n 's/^[[:space:]]*"order"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' \
      "$ROOT/releases/$np_v/RELEASE.json" 2>/dev/null | head -n 1)
    whole_number "$np_o" || continue
    if [ "$np_o" -gt "$np_order" ]; then
      np_order=$np_o
      np_best=$np_v
    fi
  done
  [ -n "$np_best" ] && printf '%s\n' "$np_best"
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
    if [ -n "${OPENSHRIMP_BUN:-}" ]; then
      say "the runtime for $1 is missing: OPENSHRIMP_BUN names $bun, which is not there (it must name a Bun $want)"
    else
      say "the runtime for $1 is missing: $bun (Bun $want). Install it again (openshrimp hub install), or set OPENSHRIMP_BUN to a Bun $want (for a service: Environment=OPENSHRIMP_BUN=<path> in its unit)"
    fi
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

# Every stop signal reaches the hub as SIGTERM: sh starts a child in the background with SIGINT
# ignored (until the hub sets its own handler), and the hub has no handler for SIGHUP. SIGTERM
# it always takes as "stop cleanly".
child=
stopping=0
code=0
forward() {
  stopping=1
  [ -n "$child" ] && kill -TERM "$child" 2>/dev/null
}
trap 'forward' TERM
trap 'forward' INT
trap 'forward' HUP
# The ticker's signal: wakes `wait` up during a trial, and counts the trial's seconds.
ticks=0
trap 'ticks=$((ticks + 1))' USR1

# A stop that came while no child ran (during the runtime's check, a pause, going back): the
# launcher ends instead of starting the hub.
stopped_before_start() {
  say "stopped before $1 was started"
  exit 0
}

starts=0
# Waits START_GAP seconds before every start but the first (a signal ends the wait early).
pause_before_start() {
  [ "$starts" -gt 0 ] || return 0
  sleep "$START_GAP" &
  pauser=$!
  wait "$pauser" 2>/dev/null
  kill "$pauser" 2>/dev/null
  wait "$pauser" 2>/dev/null
  return 0
}

# Starts release $1 by its own folder (not through `current`, which may be switched meanwhile),
# in that folder: Bun reads `.env` and `bunfig.toml` from where it starts, and a release has
# neither (it is what the verified tarball held, and its dependencies).
start_child() { # version args…
  sc_version=$1
  shift
  [ "$stopping" = 1 ] && stopped_before_start "$sc_version"
  sc_dir="$ROOT/releases/$sc_version"
  (cd "$sc_dir" && exec "$bun" "$sc_dir/packages/hub/src/cli.ts" "$@") &
  child=$!
  starts=$((starts + 1))
  # A signal that came between the check and `child=`: the child gets it now.
  [ "$stopping" = 1 ] && kill -TERM "$child" 2>/dev/null
  return 0
}

# Waits for the child; `code` is its exit code. A trapped signal ends `wait` early (status
# above 128) while the child still runs, or is a zombie the next `wait` reaps: wait again then.
# When the child ended just as the signal came (bash as sh may have reaped it already), the
# status above 128 is the signal's, not the child's: one more `wait` gives the child's (127 when
# the first `wait` gave it already). Rarely bash loses it altogether (it reaped the child, but
# its job stays "Running": 127 again): when the status is then the ticker's own signal (USR1,
# which nothing sends the hub), it is not the hub's, and taken as a failure (1), said.
# `$1`, when given, runs whenever `wait` was woken up; when it returns 1 the waiting stops early
# and `code` is empty.
wait_child() {
  while :; do
    wait "$child"
    code=$?
    if [ "$code" -gt 128 ]; then
      if kill -0 "$child" 2>/dev/null; then
        if [ "$#" -gt 0 ] && ! "$1"; then
          code=
          return 0
        fi
        continue
      fi
      wait "$child" 2>/dev/null
      again=$?
      if [ "$again" != 127 ]; then
        code=$again
      elif [ "$(kill -l "$((code - 128))" 2>/dev/null)" = USR1 ]; then
        say "the hub's exit status was lost (it ended as the launcher's tick came; the shell kept none): taken as a failure"
        code=1
      fi
    fi
    child=
    return 0
  done
}

# Stops the child: SIGTERM, then SIGKILL after STOP_SECONDS.
stop_child() {
  [ -n "$child" ] || return 0
  kill -TERM "$child" 2>/dev/null
  # The timer's own sleep goes with it (no stray process left for systemd to kill).
  (
    trap 'kill "$timer_sleep" 2>/dev/null; exit 0' TERM
    sleep "$STOP_SECONDS" &
    timer_sleep=$!
    wait "$timer_sleep"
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
    tick_sleep=
    trap 'kill "$tick_sleep" 2>/dev/null; exit 0' TERM
    while :; do
      sleep 1 &
      tick_sleep=$!
      wait "$tick_sleep" || exit 0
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

# While on trial: has the mark come, or the time run out? (Called from wait_child.) The time is
# the ticker's ticks since the start: a jump of the wall clock does not end a trial.
trial_state=
trial_tick() {
  if [ -f "$ROOT/health/$t_version.ok" ]; then
    trial_state=healthy
    return 1
  fi
  [ "$stopping" = 1 ] && return 0
  if [ "$ticks" -ge "$TRIAL_SECONDS" ]; then
    trial_state=no-health
    return 1
  fi
  return 0
}

# What a start saw: `current` and the trial record. A 75 is "start the new current" only when
# one of them changed since.
seen_current=
seen_trial=
remember_start() {
  seen_current=$(release_of current) || seen_current=
  seen_trial=$(trial_text)
}
switched_since_start() {
  now_current=$(release_of current) || now_current=
  [ "$now_current" != "$seen_current" ] && return 0
  [ "$(trial_text)" != "$seen_trial" ] && return 0
  return 1
}

# When `current` could not be pointed back: the release that failed, and the one run instead.
stuck_on=
run_instead=

# Goes back from the release on trial to `previous` (or, when that is missing or the same
# release, the newest release here that proved itself), and says why. 0: gone back; 1: cannot.
go_back() { # why
  back=$(release_of previous) || back=
  if [ -z "$back" ] || [ "$back" = "$t_version" ]; then
    back=$(newest_proven "$t_version") || back=
    [ -n "$back" ] && say "previous does not name a release to go back to: going back to $back, the newest release here that proved itself"
  fi
  if [ -z "$back" ]; then
    say "$t_version failed its trial ($1) and there is no release to go back to: it is not started again until another release is installed (openshrimp hub install)"
    record failed "$t_version" "$t_from" "$1"
    # The record stays, marked: without it the next start would take the release for a proven one.
    t_failed=$1
    write_trial || say "the trial record could not be marked as failed"
    return 1
  fi
  if ! point_current "$back"; then
    # Not a reason to run nothing: `previous` proved itself. It runs from its own folder while
    # this launcher runs; the next launcher tries the trial (and the way back) again.
    say "$t_version failed its trial ($1), and current could not be pointed back at $back: running $back all the same (current still names $t_version)"
    stuck_on=$t_version
    run_instead=$back
  fi
  record went-back "$t_version" "${t_from:-$back}" "$1"
  drop_trial "$t_version"
  case $1 in
  crashed) say "went back from $t_version to $back: it exited twice before it was healthy" ;;
  no-health) say "went back from $t_version to $back: it was not healthy within $TRIAL_SECONDS s" ;;
  runtime) say "went back from $t_version to $back: its runtime does not run" ;;
  record) say "went back from $t_version to $back: its trial record could not be written (a full disk?), so its exits could not be counted" ;;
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
  cd "$ROOT/releases/$v" || exit "$EXIT_CANNOT"
  exec "$bun" "$ROOT/releases/$v/packages/hub/src/cli.ts" "$@"
fi

# ---- serve: one start of `current` per turn ----

if ! mv_replaces_links; then
  say "this system's mv cannot replace a link in one step (mv -T, from GNU coreutils or busybox); the launcher needs it to switch releases safely, so it starts nothing"
  exit "$EXIT_CANNOT"
fi

# One launcher per install root: two would count the same trial twice, and one could move
# `current` under the other. `launcher.pid` names the one that runs, with its start time (a pid
# alone may be another process's by now); one left by a launcher that is gone is taken over.
LOCK="$ROOT/launcher.pid"
start_time_of() { # pid: its start time (clock ticks since boot), or nothing without /proc
  stat_line=$(cat "/proc/$1/stat" 2>/dev/null) || return 0
  stat_line=${stat_line##*) }
  # shellcheck disable=SC2086 # the fields, split on purpose
  set -- $stat_line
  [ "$#" -ge 20 ] || return 0
  shift 19
  printf '%s' "$1"
}
lock_alive() { # "pid start": whether that process runs still (another than this one)
  la_pid=${1%% *}
  la_start=${1#"$la_pid"}
  la_start=${la_start# }
  whole_number "$la_pid" || return 1
  # Its own pid (after a reboot the same pid, even the same start time, can come again): a
  # launcher that ran before, never one that runs.
  [ "$la_pid" = "$$" ] && return 1
  kill -0 "$la_pid" 2>/dev/null || return 1
  [ -z "$la_start" ] && return 0
  [ "$(start_time_of "$la_pid")" = "$la_start" ]
}
me="$$ $(start_time_of "$$")"
lock_held=0
release_lock() {
  [ "$lock_held" = 1 ] && [ "$(cat "$LOCK" 2>/dev/null)" = "$me" ] && rm -f "$LOCK"
  return 0
}
take_lock() {
  for attempt in 1 2; do
    if (set -C && printf '%s\n' "$me" >"$LOCK") 2>/dev/null; then
      # Created; still ours (not removed by another launcher that took it for a stale one)?
      [ "$(cat "$LOCK" 2>/dev/null)" = "$me" ] && lock_held=1 && return 0
      say "another launcher took $LOCK at the same time: this one starts nothing"
      return 1
    fi
    other=$(cat "$LOCK" 2>/dev/null) || other=
    if lock_alive "$other"; then
      say "another launcher runs this install root already (process ${other%% *}, $LOCK): this one starts nothing"
      return 1
    fi
    # Left by a launcher that is gone: removed only while it still says the same.
    [ "$(cat "$LOCK" 2>/dev/null)" = "$other" ] && rm -f "$LOCK"
    : "$attempt"
  done
  say "$LOCK could not be taken: this launcher starts nothing"
  return 1
}
take_lock || exit "$EXIT_CANNOT"
trap release_lock EXIT

while :; do
  v=$(release_of current) || {
    say "no release to run: $ROOT/current does not point at a release under $ROOT/releases"
    exit "$EXIT_CANNOT"
  }
  # Went back, but `current` could not be pointed back: the release gone back to, by its folder.
  [ -n "$stuck_on" ] && [ "$v" = "$stuck_on" ] && v=$run_instead
  trying=0
  if read_trial && [ "$t_version" = "$v" ]; then
    # (A trial record for another release is an installer's that has not switched yet, or was
    # cut short; the next install clears it: not this start's, and left as it is.)
    trying=1
    if [ -n "$t_failed" ]; then
      # A release that proved itself may be here by now (or a way back that was broken works).
      if newest_proven "$v" >/dev/null; then
        go_back "$t_failed" && continue
      fi
      say "$v failed its trial ($t_failed) and there was no release to go back to: it is not started again. Find why in the log; then remove $ROOT/trial and restart to start it once more, or install another release (openshrimp hub install)"
      exit "$EXIT_CANNOT"
    fi
  elif [ ! -f "$ROOT/health/$v.ok" ]; then
    # No record names it, yet it never proved itself while `previous`, another release, did:
    # its record was lost (a crash, a full disk). On trial all the same, counting from nothing.
    lost_from=$(release_of previous) || lost_from=
    if [ -n "$lost_from" ] && [ "$lost_from" != "$v" ] && [ -f "$ROOT/health/$lost_from.ok" ]; then
      say "$v has no health mark and no trial record, but $lost_from (previous) has a mark: $v is on trial"
      t_version=$v
      t_from=$lost_from
      t_crashes=0
      t_failed=
      trying=1
    fi
  fi

  pause_before_start
  [ "$stopping" = 1 ] && stopped_before_start "$v"
  if ! runtime_for "$v"; then
    if [ "$trying" = 1 ]; then
      go_back runtime && continue
    fi
    exit "$EXIT_CANNOT"
  fi

  if [ "$trying" = 0 ]; then
    say "starting $v"
    remember_start "$v"
    start_child "$v" "$@"
    wait_child
    [ "$stopping" = 1 ] && exit "$code"
    if [ "$code" = "$EXIT_RESTART" ]; then
      if switched_since_start; then
        say "$v asked for a restart into the new current"
        continue
      fi
      say "$v exited 75 (start the new current), but neither current nor the trial record changed: taken for a failure"
      exit 1
    fi
    exit "$code"
  fi

  # On trial.
  say "starting $v on trial (from ${t_from:-nothing}; ${TRIAL_SECONDS} s to become healthy, $t_crashes exit(s) before so far)"
  trial_state=
  remember_start "$v"
  start_child "$v" "$@"
  ticks=0
  start_ticker
  wait_child trial_tick
  stop_ticker
  if [ "$trial_state" = healthy ]; then
    record updated "$v" "$t_from" ""
    drop_trial "$v"
    seen_trial=$(trial_text)
    say "$v is healthy: updated from ${t_from:-nothing}"
    if [ -n "$child" ]; then
      wait_child
    fi
    [ "$stopping" = 1 ] && exit "$code"
    if [ "$code" = "$EXIT_RESTART" ]; then
      if switched_since_start; then
        say "$v asked for a restart into the new current"
        continue
      fi
      say "$v exited 75 (start the new current), but neither current nor the trial record changed: taken for a failure"
      exit 1
    fi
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
    drop_trial "$v"
    seen_trial=$(trial_text)
    if [ "$code" = "$EXIT_RESTART" ] && switched_since_start; then
      continue
    fi
    [ "$code" = "$EXIT_RESTART" ] && exit 1
    exit "$code"
  fi
  if [ "$code" = "$EXIT_RESTART" ] && switched_since_start; then
    # It switched to yet another release (the trial record now names that one).
    continue
  fi
  t_crashes=$((t_crashes + 1))
  if [ "$t_crashes" -ge 2 ]; then
    go_back crashed && continue
    exit "$EXIT_CANNOT"
  fi
  if ! write_trial; then
    # Not counted where the next launcher would see it: start it again and a crashing release
    # could be started for ever. Go back now instead.
    say "$v exited (code $code) before it was healthy, and its trial record could not be written"
    go_back record && continue
    exit "$EXIT_CANNOT"
  fi
  say "$v exited (code $code) before it was healthy; starting it once more"
done
