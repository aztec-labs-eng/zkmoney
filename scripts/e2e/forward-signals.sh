#!/usr/bin/env bash
# Run a command as its own process group and forward TERM/INT to the whole group.
#
# GitHub's runner signals only a step's entry process. Cancelling a background step, a step timeout
# or a job cancellation therefore never reaches a grandchild such as node under pnpm and tsx, which
# keeps running after the job. A step that `exec`s this script makes the wrapper the entry process,
# so the signal reaches every process the command started. Linux only (setsid).
set -u
setsid "$@" &
child=$!
forward() {
  kill -TERM -- "-$child" 2>/dev/null
  # run.mts reaps its own detached consumers within about five seconds; whatever is left gets killed.
  for _ in $(seq 1 20); do
    kill -0 -- "-$child" 2>/dev/null || return 0
    sleep 0.5
  done
  kill -KILL -- "-$child" 2>/dev/null
}
trap forward TERM INT
wait "$child"
status=$?
while kill -0 "$child" 2>/dev/null; do
  wait "$child"
  status=$?
done
exit "$status"
