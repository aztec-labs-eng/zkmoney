#!/usr/bin/env bash
# Runs commands as parallel tracks, their output tagged with the track's name. The first track
# to fail stops the rest with SIGINT, which Terraform takes as Ctrl-C: it finishes the changes under
# way, saves state and releases its lock. A must-finish track is never stopped that way: it may be
# mid-transaction, so the run waits for it and its recovery state. stop_tracks all stops every
# track, for a cancel.
#
# Usage: source bash/lib/run_tracks.sh   (after deploy_common.sh)

(( BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 501 )) ||
  die "parallel tracks need bash 5.1 or later, not ${BASH_VERSION} (macOS: brew install bash)"

declare -A track_names=() must_finish=()

# Tags stdin's lines with a track's name. A mask command passes untagged: the Actions runner reads a
# workflow command only at the start of a line, so a tagged one would print its secret.
tag_lines() { # <name>
  local line
  while IFS= read -r line || [ -n "${line}" ]; do
    if [[ ${line} =~ ^[[:space:]]*::add-mask:: ]]; then
      printf '%s\n' "${line}"
    else
      printf '[%s] %s\n' "$1" "${line}"
    fi
  done
}

# Starts a track in a process group of its own, so stopping it stops everything it started. The
# tagger ignores SIGINT, so a stopping track's last lines still print.
track() { # [--must-finish] <name> <command>...
  local finish=""
  [ "$1" != --must-finish ] || { finish=1; shift; }
  local name="$1"
  shift
  set -m
  ( set +m; "$@" 2>&1 | { trap '' INT; tag_lines "${name}"; } ) &
  set +m
  track_names[$!]="${name}"
  [ -z "${finish}" ] || must_finish[$!]=1
}

# SIGINTs the stoppable tracks, or every track for "all", then waits for each to end.
stop_tracks() {
  local pid
  for pid in "${!track_names[@]}"; do
    [ "$1" = all ] || [ -z "${must_finish[${pid}]:-}" ] || continue
    kill -INT -- "-${pid}" 2>/dev/null || true
  done
  for pid in "${!track_names[@]}"; do wait "${pid}" 2>/dev/null || true; done
  track_names=() must_finish=()
}

# Forgets a finished track. A failed one ends the run once the stoppable tracks have stopped and
# the must-finish ones have finished.
reap_track() {
  local name="${track_names[$1]}"
  unset "track_names[$1]" "must_finish[$1]"
  [ "$2" = 0 ] && return
  stop_tracks stoppable
  die "failed: ${name}"
}

# Between foreground steps: ends the run if a track has already failed.
check_tracks() {
  local pid status
  for pid in "${!track_names[@]}"; do
    ! kill -0 "${pid}" 2>/dev/null || continue
    status=0
    wait "${pid}" || status=$?
    reap_track "${pid}" "${status}"
  done
}

join_tracks() {
  local pid status
  while [ ${#track_names[@]} -gt 0 ]; do
    status=0
    wait -n -p pid "${!track_names[@]}" || status=$?
    reap_track "${pid}" "${status}"
  done
}
